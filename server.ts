import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {getDb} from './server/db/database.ts';
import {adminRouter} from './server/routes/adminRoutes.ts';
import {publicRouter} from './server/routes/publicRoutes.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  // Initialize SQLite schema & provider registry before serving traffic
  getDb();

  const app = express();
  app.set('trust proxy', 1);

  // Security headers (avoiding X-Frame-Options so iframe preview works properly)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Mount API routes
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1', publicRouter);

  // Explicit JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({
      ok: false,
      code: 'NOT_FOUND',
      message: 'API 端点不存在。',
    });
  });

  // Handle malformed JSON payloads cleanly
  app.use(
    (
      err: Error & {status?: number; type?: string},
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
        res.status(err.type === 'entity.too.large' ? 413 : 400).json({
          ok: false,
          code: 'INVALID_REQUEST',
          message:
            err.type === 'entity.too.large'
              ? '请求体超过安全体积上限。'
              : 'JSON 请求体格式无法解析。',
        });
        return;
      }
      next(err);
    }
  );

  if (!isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true, hmr: false, ws: false},
      appType: 'spa',
    });

    // Prevent Vite's dev client from opening a failing HMR WebSocket behind proxies
    // while keeping CSS style injection and module exports fully functional.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, {index: false}));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(503).send('Application build not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[CashBack] Server listening on http://0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('[CashBack] Fatal startup error:', err);
  process.exit(1);
});
