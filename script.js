/**
 * FlowDo Discord Notification Client (Backend Proxy Client)
 *
 * IMPORTANT: Never hardcode or pass a raw Discord Webhook URL on the client!
 * Raw Discord webhook URLs are automatically scanned and revoked by GitHub bots.
 * Instead, this helper sends structured alert metadata to the backend proxy (/api/discord-webhook
 * or VITE_DISCORD_PROXY_URL), which holds DISCORD_WEBHOOK_URL strictly on the server.
 */

const DIRECT_DISCORD_WEBHOOK_PATTERN =
  /^https?:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\//i;

const PLACEHOLDER_PROXY_HOSTS = [
  'your-discord-proxy.workers.dev',
  'flowdo-discord-proxy.workers.dev',
  'your-subdomain.workers.dev',
];

export const DISCORD_PROXY_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_DISCORD_PROXY_URL) ||
  (typeof process !== 'undefined' && process.env?.VITE_DISCORD_PROXY_URL) ||
  (typeof window !== 'undefined' && window.__DISCORD_PROXY_URL__) ||
  '/api/discord-webhook';

/**
 * Sends an accountability alert to Discord via the FlowDo backend proxy.
 *
 * @param {Object} options
 * @param {string} [options.userEmail="user@flowdo.app"] - User email
 * @param {string} [options.taskTitle="Scheduled Task"] - Task title
 * @param {string} [options.category="General"] - Task category
 * @param {string} [options.missedDate] - Missed date (YYYY-MM-DD)
 * @param {string} [options.proxyUrl] - Optional backend proxy endpoint override
 */
export async function sendDiscordAccountabilityAlert({
  userEmail = 'user@flowdo.app',
  taskTitle = 'Scheduled Task',
  category = 'General',
  missedDate = new Date().toISOString().split('T')[0],
  proxyUrl = DISCORD_PROXY_URL,
} = {}) {
  const targetUrl = (proxyUrl || '').trim();

  if (!targetUrl || PLACEHOLDER_PROXY_HOSTS.some((host) => targetUrl.includes(host))) {
    console.warn(
      '[FlowDo] Alert skipped: Please configure VITE_DISCORD_PROXY_URL or use the backend /api/discord-webhook proxy.'
    );
    return { success: false, error: 'Discord proxy URL not configured' };
  }

  if (DIRECT_DISCORD_WEBHOOK_PATTERN.test(targetUrl)) {
    console.error(
      '[FlowDo] Security block: Raw Discord webhook URLs cannot be called from client code.'
    );
    return { success: false, error: 'Direct Discord webhook URL blocked on client' };
  }

  const payload = {
    type: 'accountability_alert',
    userEmail,
    taskTitle,
    category,
    missedDate,
  };

  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`[FlowDo] Proxy responded with HTTP ${res.status}: ${errText}`);
      return { success: false, status: res.status, error: errText };
    }

    console.log(`[FlowDo] Discord alert dispatched through backend proxy for: "${taskTitle}"`);
    return { success: true, status: res.status };
  } catch (err) {
    console.error('[FlowDo] Network error reaching backend proxy:', err);
    return { success: false, error: err.message };
  }
}
