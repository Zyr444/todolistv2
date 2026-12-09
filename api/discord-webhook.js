/**
 * FlowDo Discord Webhook Proxy (Vercel Serverless Function & Local Dev Handler)
 *
 * Safely forwards FlowDo accountability alerts to Discord without exposing the webhook URL.
 * Store DISCORD_WEBHOOK_URL strictly as a server-side environment variable (never VITE_*).
 */

const DISCORD_WEBHOOK_PATTERN =
  /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+(?:\?.*)?$/;

const MAX_BODY_BYTES = 32 * 1024;

function isValidDiscordWebhookUrl(url) {
  return typeof url === 'string' && DISCORD_WEBHOOK_PATTERN.test(url.trim());
}

function getAllowedOrigins() {
  const extra = (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return new Set(['https://zyr444.github.io', ...extra]);
}

function evaluateOrigin(origin) {
  if (!origin) {
    return { allowed: true, headerOrigin: 'https://zyr444.github.io' };
  }

  const allowedSet = getAllowedOrigins();
  const isAllowed =
    allowedSet.has(origin) ||
    /^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin) ||
    /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);

  return {
    allowed: isAllowed,
    headerOrigin: isAllowed ? origin : 'https://zyr444.github.io',
  };
}

function setCorsHeaders(res, headerOrigin) {
  res.setHeader('Access-Control-Allow-Origin', headerOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
}

function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      return Promise.resolve(JSON.parse(req.body));
    }
    if (typeof req.body === 'object') {
      return Promise.resolve(req.body);
    }
    return Promise.reject(new Error('Unsupported request body type'));
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          reject(new Error('Empty request body'));
          return;
        }
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });

    req.on('error', () => {
      reject(new Error('Failed to read request body'));
    });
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
      content: `@everyone 🚨 **Missed Task Alert:** ${taskTitle}`,
      allowed_mentions: { parse: ['everyone'] },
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

async function verifySupabaseAuthIfRequired(req) {
  if (process.env.REQUIRE_SUPABASE_AUTH !== 'true') {
    return { ok: true };
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return { ok: false, status: 500, error: 'Server auth configuration incomplete' };
  }

  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing bearer token' };
  }

  const authResponse = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
    method: 'GET',
    headers: {
      apikey: supabaseAnonKey,
      Authorization: authHeader,
    },
  });

  if (!authResponse.ok) {
    return { ok: false, status: 401, error: 'Invalid or expired session token' };
  }

  return { ok: true };
}

export default async function handler(req, res) {
  const origin = req.headers?.origin || req.headers?.Origin || '';
  const { allowed, headerOrigin } = evaluateOrigin(origin);
  setCorsHeaders(res, headerOrigin);

  // 1. Handle CORS Preflight
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  // 2. Health check endpoint (GET)
  if (req.method === 'GET') {
    const webhookConfigured = isValidDiscordWebhookUrl(process.env.DISCORD_WEBHOOK_URL);
    return res.status(200).json({
      status: 'ok',
      service: 'FlowDo Discord Proxy',
      webhookConfigured,
      message: webhookConfigured
        ? 'Proxy is ready to forward Discord alerts.'
        : 'DISCORD_WEBHOOK_URL is missing or invalid in server environment variables.',
    });
  }

  // 3. Enforce allowed origins on mutating requests
  if (!allowed) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  // 4. Only accept POST requests
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  // 5. Optional Supabase JWT verification
  try {
    const authCheck = await verifySupabaseAuthIfRequired(req);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }
  } catch {
    return res.status(502).json({ error: 'Failed to verify authentication token' });
  }

  // 6. Validate server-side Webhook URL
  const webhookUrl = (process.env.DISCORD_WEBHOOK_URL || '').trim();
  if (!isValidDiscordWebhookUrl(webhookUrl)) {
    return res.status(500).json({
      error: 'Missing or invalid configuration',
      message: 'DISCORD_WEBHOOK_URL is not configured as a valid Discord webhook on the server.',
    });
  }

  // 7. Parse and validate structured alert payload
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid JSON payload' });
  }

  const built = buildDiscordPayload(body);
  if (built.error) {
    return res.status(400).json({ error: built.error });
  }

  // 8. Forward request to Discord without exposing webhookUrl
  try {
    const discordResponse = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(built.payload),
    });

    if (!discordResponse.ok) {
      return res.status(discordResponse.status >= 500 ? 502 : discordResponse.status).json({
        success: false,
        error: 'Discord webhook rejected the alert',
        upstreamStatus: discordResponse.status,
      });
    }

    return res.status(200).json({
      success: true,
      status: discordResponse.status,
    });
  } catch {
    return res.status(502).json({
      success: false,
      error: 'Failed to dispatch webhook to Discord',
    });
  }
}