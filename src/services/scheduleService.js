import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';

const PLACEHOLDER_PROXY_HOSTS = [
  'your-discord-proxy.workers.dev',
  'flowdo-discord-proxy.workers.dev',
  'your-subdomain.workers.dev',
];

const DIRECT_DISCORD_WEBHOOK_PATTERN =
  /^https?:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\//i;

/**
 * Resolves the backend proxy URL for sending Discord accountability alerts.
 * Never allows direct client-to-Discord webhook calls or VITE_DISCORD_WEBHOOK_URL exposure.
 */
export const resolveDiscordProxyUrl = () => {
  const configured = (import.meta.env.VITE_DISCORD_PROXY_URL || '').trim();

  if (configured) {
    if (DIRECT_DISCORD_WEBHOOK_PATTERN.test(configured)) {
      console.error(
        '[FlowDo] Security block: Raw Discord webhook URLs must never be placed in VITE_DISCORD_PROXY_URL. Configure a backend proxy URL instead.'
      );
      return { url: null, error: 'Direct Discord webhook URL is blocked on client' };
    }

    if (PLACEHOLDER_PROXY_HOSTS.some((host) => configured.includes(host))) {
      console.warn(
        '[FlowDo] Discord alert skipped: Replace placeholder VITE_DISCORD_PROXY_URL with your deployed proxy URL.'
      );
      return { url: null, error: 'Placeholder proxy URL configured' };
    }

    return { url: configured, error: null };
  }

  // Local Vite dev server routes /todolistv2/api/discord-webhook -> api/discord-webhook.js
  if (import.meta.env.DEV) {
    const base = import.meta.env.BASE_URL || '/';
    return { url: `${base.replace(/\/?$/, '/')}api/discord-webhook`, error: null };
  }

  // Static GitHub Pages cannot execute serverless functions without VITE_DISCORD_PROXY_URL
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    console.warn(
      '[FlowDo] Discord alert skipped: Configure VITE_DISCORD_PROXY_URL in GitHub Actions secrets pointing to your Cloudflare Worker or Vercel proxy.'
    );
    return { url: null, error: 'VITE_DISCORD_PROXY_URL is not configured for GitHub Pages' };
  }

  // Same-origin serverless hosting (e.g., Vercel or local preview)
  return { url: '/api/discord-webhook', error: null };
};

/**
 * Format Date to YYYY-MM-DD in local time
 */
export const formatDateKey = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Sends a strict accountability alert via the FlowDo backend/proxy endpoint.
 * The raw Discord webhook URL remains strictly on the server.
 */
export const sendDiscordAccountabilityAlert = async ({
  userEmail,
  taskTitle,
  category,
  missedDate,
}) => {
  const { url: proxyUrl, error: urlError } = resolveDiscordProxyUrl();
  if (!proxyUrl) {
    return { success: false, error: urlError || 'Discord proxy URL not configured' };
  }

  const headers = {
    'Content-Type': 'application/json',
  };

  if (isSupabaseConfigured) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        headers.Authorization = `Bearer ${data.session.access_token}`;
      }
    } catch {
      // Proceed without auth header if session lookup fails
    }
  }

  const alertPayload = {
    type: 'accountability_alert',
    userEmail: userEmail || 'user@flowdo.app',
    taskTitle: taskTitle || 'Scheduled Task',
    category: category || 'General',
    missedDate: missedDate || formatDateKey(new Date()),
  };

  try {
    const res = await fetch(proxyUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(alertPayload),
    });

    let responseData = null;
    try {
      responseData = await res.json();
    } catch {
      responseData = null;
    }

    if (!res.ok) {
      const errMsg = responseData?.error || responseData?.message || `HTTP ${res.status}`;
      console.warn(`[FlowDo] Alert proxy responded with status ${res.status}: ${errMsg}`);
      return { success: false, status: res.status, error: errMsg };
    }

    console.log(`[FlowDo] Discord accountability alert dispatched via proxy for: "${alertPayload.taskTitle}"`);
    return { success: true, status: res.status };
  } catch (err) {
    console.error('[FlowDo] Error sending accountability alert through proxy:', err);
    return { success: false, error: err.message || 'Network error reaching proxy' };
  }
};

/**
 * Client-Side Check on App Mount:
 * 1. Checks today's day of week & auto-injects scheduled tasks into `tasks` table if not already present.
 * 2. Checks yesterday's day of week & detects uncompleted tasks, firing Discord webhook alerts via proxy.
 */
export const runScheduleAutoInjectionAndMissedCheck = async (user) => {
  if (!user || !user.id || !isSupabaseConfigured) {
    return { injected: 0, missedCount: 0 };
  }

  try {
    const now = new Date();
    const todayIndex = now.getDay(); // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
    const todayStr = formatDateKey(now);

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const yesterdayIndex = yesterday.getDay();
    const yesterdayStr = formatDateKey(yesterday);

    // 1. Fetch user's active schedules
    const { data: schedules, error: schedError } = await supabase
      .from('schedules')
      .select('*')
      .eq('user_id', user.id);

    if (schedError) {
      console.error('[FlowDo] Failed to fetch schedules:', schedError);
      return { injected: 0, missedCount: 0 };
    }

    if (!schedules || schedules.length === 0) {
      return { injected: 0, missedCount: 0 };
    }

    // 2. Fetch recent tasks (today & yesterday) to verify existing or completed tasks
    const { data: existingTasks, error: taskError } = await supabase
      .from('tasks')
      .select('*')
      .eq('user_id', user.id)
      .gte('created_at', `${yesterdayStr}T00:00:00.000Z`);

    if (taskError) {
      console.error('[FlowDo] Failed to fetch recent tasks:', taskError);
      return { injected: 0, missedCount: 0 };
    }

    let injectedCount = 0;

    // A. AUTO-INJECTION for TODAY
    for (const schedule of schedules) {
      const days = schedule.days_of_week || [];
      if (days.includes(todayIndex)) {
        // Check if task already injected or exists today with matching title
        const alreadyExistsToday = existingTasks?.some(t => {
          const taskDate = formatDateKey(new Date(t.created_at));
          return taskDate === todayStr && t.title.toLowerCase().trim() === schedule.task_title.toLowerCase().trim();
        });

        if (!alreadyExistsToday) {
          const { error: insertErr } = await supabase
            .from('tasks')
            .insert([
              {
                user_id: user.id,
                title: schedule.task_title,
                category: schedule.category || 'General',
                status: 'pending',
                created_at: new Date().toISOString()
              }
            ]);

          if (!insertErr) {
            injectedCount++;
            console.log(`[FlowDo] Auto-injected scheduled task for today: "${schedule.task_title}"`);
          }
        }
      }
    }

    // B. MISSED TASK DETECTION for YESTERDAY
    let missedCount = 0;
    for (const schedule of schedules) {
      const days = schedule.days_of_week || [];
      if (days.includes(yesterdayIndex)) {
        // Look for completed task yesterday
        const wasCompletedYesterday = existingTasks?.some(t => {
          const taskDate = formatDateKey(new Date(t.created_at));
          const completedDate = t.completed_date;
          const matchTitle = t.title.toLowerCase().trim() === schedule.task_title.toLowerCase().trim();
          return matchTitle && (completedDate === yesterdayStr || (taskDate === yesterdayStr && t.status === 'completed'));
        });

        if (!wasCompletedYesterday) {
          missedCount++;
          // Check if an alert was already dispatched today for this missed task to avoid spamming on reload
          const alertKey = `flowdo_alert_sent_${user.id}_${yesterdayStr}_${schedule.id}`;
          const alreadyAlerted = localStorage.getItem(alertKey);

          if (!alreadyAlerted) {
            const alertResult = await sendDiscordAccountabilityAlert({
              userEmail: user.email,
              taskTitle: schedule.task_title,
              category: schedule.category || 'General',
              missedDate: yesterdayStr
            });
            if (alertResult?.success) {
              localStorage.setItem(alertKey, 'true');
            }
          }
        }
      }
    }

    return { injected: injectedCount, missedCount };
  } catch (error) {
    console.error('[FlowDo] Error in schedule check:', error);
    return { injected: 0, missedCount: 0 };
  }
};
