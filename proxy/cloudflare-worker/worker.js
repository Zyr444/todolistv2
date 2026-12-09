/**
 * FlowDo Discord Webhook Proxy (Cloudflare Worker)
 *
 * Safely forwards FlowDo accountability alerts from GitHub Pages without exposing the webhook URL.
 * Store DISCORD_WEBHOOK_URL strictly as a Cloudflare Worker secret (never in client code or VITE_*).
 */

const DISCORD_WEBHOOK_PATTERN =
  /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+(?:\?.*)?$/;

const MAX_BODY_BYTES = 32 * 1024;

function isValidDiscordWebhookUrl(url) {
  return typeof url === 'string' && DISCORD_WEBHOOK_PATTERN.test(url.trim());
}

function evaluateOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const extra = (env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const allowedSet = new Set(['https://zyr444.github.io', ...extra]);

  if (!origin) {
    return {
      allowed: true,
      corsHeaders: {
        'Access-Control-Allow-Origin': 'https://zyr444.github.io',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      },
    };
  }

  const isAllowed =
    allowedSet.has(origin) ||
    /^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin) ||
    /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);

  return {
    allowed: isAllowed,
    corsHeaders: {
      'Access-Control-Allow-Origin': isAllowed ? origin : 'https://zyr444.github.io',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  };
}

function jsonResponse(body, status, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function sanitizeText(value, fallback, maxLength) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

function buildDiscordPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'JSON object payload is required' };
  }

  const taskTitle = sanitizeText(body.taskTitle, '', 200);
  if (!taskTitle) {
    return { error: 'taskTitle is required' };
  }

  const userEmail = sanitizeText(body.userEmail, 'user@flowdo.app', 150);
  const category = sanitizeText(body.category, 'General', 80);
  const missedDate = sanitizeText(
    body.missedDate,
    new Date().toISOString().split('T')[0],
    40
  );

  return {
    payload: {
      username: 'FlowDo Accountability Sentinel',
      avatar_url: 'https://cdn-icons-png.flaticon.com/512/564/564619.png',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: '🚨 FLOWDO ACCOUNTABILITY ALERT: MISSED TASK DETECTED',
          description:
            `**Discipline Failure Notice for:** \`${userEmail}\`\n\n` +
            `A scheduled commitment was **NOT** completed yesterday as planned.\n\n` +
            `📋 **Task:** ${taskTitle}\n` +
            `🏷️ **Category:** ${category}\n` +
            `📅 **Missed Date:** ${missedDate}\n\n` +
            `⚠️ **Strict Accountability Warning:**\n` +
            `> *"Small disciplines repeated with consistency every day lead to great achievements gained slowly over time."*\n` +
            `You missed yesterday's milestone. Procrastination is the thief of potential. Reset, refocus, and crush today's objectives!`,
          color: 15548997, // Discord Red #ED4245
          fields: [
            {
              name: 'Status',
              value: '❌ FAILED / INCOMPLETE',
              inline: true,
            },
            {
              name: 'Action Required',
              value: "Execute today's tasks immediately",
              inline: true,
            },
          ],
          footer: {
            text: 'FlowDo • Azhryyy@all rights reserved',
          },
          timestamp: new Date().toISOString(),
        },
      ],
    },
  };
}

async function verifySupabaseAuthIfRequired(request, env) {
  if (env.REQUIRE_SUPABASE_AUTH !== 'true') {
    return { ok: true };
  }

  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    return { ok: false, status: 500, error: 'Worker auth configuration incomplete' };
  }

  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing bearer token' };
  }

  const authResponse = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    method: 'GET',
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: authHeader,
    },
  });

  if (!authResponse.ok) {
    return { ok: false, status: 401, error: 'Invalid or expired session token' };
  }

  return { ok: true };
}

export default {
  async fetch(request, env) {
    const { allowed, corsHeaders } = evaluateOrigin(request, env);
    const { method } = request;

    // 1. Handle CORS Preflight
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders,
      });
    }

    // 2. Health check endpoint (GET)
    if (method === 'GET') {
      const webhookConfigured = isValidDiscordWebhookUrl(env.DISCORD_WEBHOOK_URL);
      return jsonResponse(
        {
          status: 'ok',
          service: 'FlowDo Discord Proxy (Cloudflare Worker)',
          allowedOrigin: 'https://zyr444.github.io',
          webhookConfigured,
          message: webhookConfigured
            ? 'Proxy is operational and ready to relay Discord alerts.'
            : 'DISCORD_WEBHOOK_URL secret is missing or invalid in Cloudflare Worker settings.',
        },
        200,
        corsHeaders
      );
    }

    // 3. Enforce allowed origins on mutating requests
    if (!allowed) {
      return jsonResponse({ error: 'Origin not allowed' }, 403, corsHeaders);
    }

    // 4. Only accept POST requests
    if (method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed. Use POST.' }, 405, corsHeaders);
    }

    // 5. Optional Supabase JWT verification
    try {
      const authCheck = await verifySupabaseAuthIfRequired(request, env);
      if (!authCheck.ok) {
        return jsonResponse({ error: authCheck.error }, authCheck.status, corsHeaders);
      }
    } catch {
      return jsonResponse({ error: 'Failed to verify authentication token' }, 502, corsHeaders);
    }

    // 6. Validate DISCORD_WEBHOOK_URL secret
    const webhookUrl = (env.DISCORD_WEBHOOK_URL || '').trim();
    if (!isValidDiscordWebhookUrl(webhookUrl)) {
      return jsonResponse(
        {
          error: 'Configuration Error',
          message: 'DISCORD_WEBHOOK_URL secret is not configured as a valid Discord webhook.',
        },
        500,
        corsHeaders
      );
    }

    // 7. Parse and validate structured alert payload
    let body;
    try {
      const bodyText = await request.text();
      if (!bodyText || bodyText.length > MAX_BODY_BYTES) {
        return jsonResponse({ error: 'Invalid or oversized payload' }, 400, corsHeaders);
      }
      body = JSON.parse(bodyText);
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload' }, 400, corsHeaders);
    }

    const built = buildDiscordPayload(body);
    if (built.error) {
      return jsonResponse({ error: built.error }, 400, corsHeaders);
    }

    // 8. Forward to Discord without exposing webhookUrl
    try {
      const discordResponse = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(built.payload),
      });

      if (!discordResponse.ok) {
        return jsonResponse(
          {
            success: false,
            error: 'Discord webhook rejected the alert',
            upstreamStatus: discordResponse.status,
          },
          discordResponse.status >= 500 ? 502 : discordResponse.status,
          corsHeaders
        );
      }

      return jsonResponse(
        {
          success: true,
          status: discordResponse.status,
        },
        200,
        corsHeaders
      );
    } catch {
      return jsonResponse(
        {
          success: false,
          error: 'Failed to relay webhook to Discord',
        },
        502,
        corsHeaders
      );
    }
  },
};
