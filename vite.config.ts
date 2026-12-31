import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import {createRequire} from 'module';
import path from 'path';
import {defineConfig} from 'vite';

const require = createRequire(import.meta.url);
const cjsCache = new Map<string, {mtimeMs: number; exports: any}>();

function loadCjsHandler(relPath: string) {
  const full = path.resolve(__dirname, relPath);
  const stat = fs.statSync(full);
  const hit = cjsCache.get(full);
  if (hit && hit.mtimeMs === stat.mtimeMs) {
    return hit.exports;
  }
  const src = fs.readFileSync(full, 'utf8');
  const mod = {exports: {} as any};
  const nativeRequire = createRequire(full);
  const scopedRequire = (id: string) => {
    if (id.startsWith('./') || id.startsWith('../')) {
      const target = path.resolve(path.dirname(full), id);
      const rel = path.relative(__dirname, target);
      return loadCjsHandler(rel);
    }
    return nativeRequire(id);
  };
  const fn = new Function(
    'module',
    'exports',
    'require',
    '__filename',
    '__dirname',
    src,
  );
  fn(mod, mod.exports, scopedRequire, full, path.dirname(full));
  cjsCache.set(full, {mtimeMs: stat.mtimeMs, exports: mod.exports});
  return mod.exports;
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'arcade-api-middleware',
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const urlObj = new URL(req.url || '/', 'http://localhost');
            if (urlObj.pathname !== '/api/profile' && urlObj.pathname !== '/api/arcade-live' && urlObj.pathname !== '/api/arcade-stream') {
              return next();
            }
            const query = Object.fromEntries(urlObj.searchParams.entries());
            const shimReq = Object.assign(req, {query});
            try {
              if (urlObj.pathname === '/api/arcade-stream') {
                const streamHandler = loadCjsHandler('./api/arcade-stream.js');
                await streamHandler(shimReq, res);
                return;
              }
              const shimRes = {
                status(code: number) {
                  res.statusCode = code;
                  return this;
                },
                json(data: unknown) {
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.setHeader('Cache-Control', 'no-store');
                  res.end(JSON.stringify(data));
                },
              };
              if (urlObj.pathname === '/api/profile') {
                const profileHandler = loadCjsHandler('./api/profile.js');
                await profileHandler(shimReq, shimRes);
              } else {
                const liveHandler = loadCjsHandler('./api/arcade-live.js');
                await liveHandler(shimReq, shimRes);
              }
            } catch (err) {
              if (!res.headersSent) {
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({error: 'Internal endpoint error'}));
              }
            }
          });
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
