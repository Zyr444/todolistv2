import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import discordWebhookHandler from './api/discord-webhook.js';

function discordDevProxyPlugin(mode) {
  const attachMiddleware = (server) => {
    // Load server-only env vars (such as DISCORD_WEBHOOK_URL) strictly inside Node.js;
    // never inject non-VITE_ variables into the client bundle.
    const env = loadEnv(mode, process.cwd(), '');
    if (env.DISCORD_WEBHOOK_URL && !process.env.DISCORD_WEBHOOK_URL) {
      process.env.DISCORD_WEBHOOK_URL = env.DISCORD_WEBHOOK_URL;
    }

    server.middlewares.use(async (req, res, next) => {
      const reqPath = (req.url || '').split('?')[0];
      if (reqPath !== '/api/discord-webhook' && reqPath !== '/todolistv2/api/discord-webhook') {
        return next();
      }

      res.status = (code) => {
        res.statusCode = code;
        return res;
      };
      res.json = (data) => {
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json');
        }
        res.end(JSON.stringify(data));
      };
      res.send = (data) => {
        res.end(typeof data === 'string' ? data : JSON.stringify(data));
      };

      return discordWebhookHandler(req, res);
    });
  };

  return {
    name: 'flowdo-discord-dev-proxy',
    configureServer: attachMiddleware,
    configurePreviewServer: attachMiddleware,
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), discordDevProxyPlugin(mode)],
  // GitHub Pages repository subpath matches repo name 'todolistv2'
  base: '/todolistv2/',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
  },
}));
