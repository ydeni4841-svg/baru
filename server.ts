import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApiApp } from './server/app';
import { assertAuthConfiguration } from './server/security';
import { LeadHunterStore } from './server/store';

async function startServer() {
  assertAuthConfiguration();
  const isProduction = process.env.NODE_ENV === 'production';
  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
  const allowDemoInProd = process.env.ALLOW_DEMO_IN_PRODUCTION?.trim().toLowerCase() === 'true';

  if (isProduction && !hasDatabaseUrl && !allowDemoInProd) {
    throw new Error(
      'KONFIGURASI DATABASE DIPERLUKAN: DATABASE_URL Neon PostgreSQL wajib diisi pada mode production (aplikasi tidak diizinkan diam-diam jatuh ke mode demo_memory).'
    );
  }

  const store = new LeadHunterStore(process.env.DATABASE_URL);
  await store.init();

  const app = createApiApp(store);
  const port = Number(process.env.PORT || 3000);
  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndex = path.join(distDir, 'index.html');

  // Pastikan endpoint /api/* yang tidak terdaftar selalu mengembalikan JSON 404,
  // tidak pernah diambil alih oleh route fallback SPA (index.html).
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  const serveBuiltDist = () => {
    app.use(express.static(distDir, { fallthrough: true }));
    app.use('/assets', (_req, res) => {
      res.status(404).type('text/plain').send('Asset not found');
    });
    app.get('*', (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(distIndex);
    });
  };

  const serveDistMode = process.env.SERVE_DIST?.trim().toLowerCase() === 'true';

  if (isProduction || serveDistMode) {
    if (!fs.existsSync(distIndex)) {
      throw new Error(
        'Folder dist/ atau dist/index.html tidak ditemukan pada mode production/SERVE_DIST. Jalankan "npm run build" atau "npm run build:wasm" terlebih dahulu.'
      );
    }
    serveBuiltDist();
  } else {
    try {
      // Dynamic import hanya pada mode development biasa agar SERVE_DIST=true / production tidak pernah memuat Vite
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use((req, res, next) => {
        if (req.path === '/api' || req.path.startsWith('/api/')) {
          next();
          return;
        }
        vite.middlewares(req, res, next);
      });
    } catch (err) {
      if (fs.existsSync(distIndex)) {
        console.warn(
          '[Server] Vite dev middleware gagal dimuat. Beralih menyajikan folder dist/ hasil build:',
          err instanceof Error ? err.message : err
        );
        serveBuiltDist();
      } else {
        throw err;
      }
    }
  }

  app.listen(port, '0.0.0.0', () => {
    const targetSuffix = store.storageTarget ? ` · target=${store.storageTarget}` : '';
    console.log(
      `AI Social Media Lead Hunter running on http://0.0.0.0:${port} (storage=${store.storageMode}${targetSuffix})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : 'Startup error');
  process.exit(1);
});
