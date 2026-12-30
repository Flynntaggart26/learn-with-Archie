import { renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
// Dev'de index.html'deki ?v=BUILDTIME canli zaman damgasiyla cevrilir;
// tarayici eski script.js/styles.css ozbellegini asla yeniden kullanmaz.
// (Prod ayni damgayi scripts/vercel-static-build.cjs icerisinde alir.)
const cacheBustPlugIn = (): Plugin => ({
  name: 'cache-bust-builddtime',
  apply: 'serve',
  transformIndexHtml(html) {
    const stamp = `v=dev${Date.now().toString(36)}`;
    return html.split('?v=BUILDTIME').join(`?${stamp}`);
  },
});

// Dev'de /api/debug-thinking'i api/debug-thinking.js handler'iyla ayni kaynakdan
// servis eder (prod'da Vercel serverless function olarak calisir).
const debugThinkingApiPlugin = (mode: string): Plugin => ({
  name: 'debug-thinking-dev-api',
  apply: 'serve',
  configureServer(server) {
    const fileEnv = loadEnv(mode, process.cwd(), '');
    const serverEnv: Record<string, string | undefined> = {
      GROQ_API_KEY: fileEnv.GROQ_API_KEY,
      GROQ_BASE_URL: fileEnv.GROQ_BASE_URL,
      GEMINI_API_KEY: fileEnv.GEMINI_API_KEY,
      GEMINI_BASE_URL: fileEnv.GEMINI_BASE_URL,
      GEMINI_MODEL: fileEnv.GEMINI_MODEL,
      SUPABASE_URL: fileEnv.SUPABASE_URL || fileEnv.VITE_SUPABASE_URL,
      SUPABASE_ANON_KEY: fileEnv.SUPABASE_ANON_KEY || fileEnv.VITE_SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: fileEnv.SUPABASE_SERVICE_ROLE_KEY,
      AI_MONTHLY_BUDGET_USD: fileEnv.AI_MONTHLY_BUDGET_USD,
    };
    for (const [name, value] of Object.entries(serverEnv)) {
      if (!process.env[name] && value) process.env[name] = value;
    }

    // Local calls deliberately use only Gemini, so its errors cannot silently
    // fall through to a different configured provider.
    process.env.AI_PROVIDER_ORDER = 'gemini';
    console.info('[debug-thinking-dev-api] Local API enabled; provider pinned to Gemini.');

    server.middlewares.use('/api/debug-thinking', (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', async () => {
        const json = (status: number, payload: unknown) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(payload));
        };
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {
          json(400, { error: 'Gecersiz JSON govdesi.', code: 'INVALID_BODY' });
          return;
        }
        const modeName = typeof body.mode === 'string' ? body.mode : 'debrief';
        const missing = [
          !process.env.GEMINI_API_KEY && 'GEMINI_API_KEY',
          !process.env.SUPABASE_URL && 'SUPABASE_URL',
          !process.env.SUPABASE_SERVICE_ROLE_KEY && 'SUPABASE_SERVICE_ROLE_KEY',
        ].filter(Boolean);
        if (missing.length > 0) {
          const code = missing.includes('GEMINI_API_KEY') ? 'NO_API_KEY' : 'BUDGET_GUARD_UNAVAILABLE';
          const error = missing.includes('GEMINI_API_KEY')
            ? 'GEMINI_API_KEY is missing from the local server environment.'
            : 'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY locally to enable the AI budget guard.';
          console.error(`[debug-thinking-dev-api] mode=${modeName} code=${code}; missing ${missing.join(', ')}`);
          json(503, { error, code });
          return;
        }
        // @ts-ignore — plain ESM serverless modulu, tip dosyasi yok
        const { handleAiRequest, checkDebriefRateLimit, extractClientIp } = await import('./api/debug-thinking.js');
        if (req.method !== 'POST') {
          json(405, { error: 'Sadece POST istekleri kabul edilir.', code: 'METHOD_NOT_ALLOWED' });
          return;
        }
        try {
          const { resolveAiAccess } = await import('./api/ai-guard.js');
          const authorization = typeof req.headers.authorization === 'string'
            ? req.headers.authorization
            : undefined;
          const access = await resolveAiAccess(authorization);
          const clientIp = typeof extractClientIp === 'function' ? extractClientIp(req) : '127.0.0.1';
          if (
            typeof checkDebriefRateLimit === 'function' &&
            !checkDebriefRateLimit(Date.now(), clientIp, access.tier, access.userId)
          ) {
            json(429, { error: 'Çok fazla istek gönderildi. Lütfen bir dakika sonra tekrar dene.', code: 'RATE_LIMITED' });
            return;
          }
          const result = await handleAiRequest(body, undefined, {
            ...access,
            bypassCache: true,
            devMode: true,
          });
          console.info(`[debug-thinking-dev-api] mode=${modeName} provider=gemini status=200`);
          json(200, result);
        } catch (err) {
          const code = (err as { code?: string })?.code || 'UNKNOWN';
          const status =
            code === 'INVALID_BODY'
              ? 400
              : code === 'NO_API_KEY'
                ? 503
                : code === 'RATE_LIMITED'
                  ? 429
                  : code === 'AI_BUDGET_EXCEEDED'
                    ? 429
                    : code === 'BUDGET_GUARD_UNAVAILABLE' || code === 'BUDGET_SETTLEMENT_FAILED'
                      ? 503
                      : code === 'PROVIDER_TIMEOUT'
                        ? 504
                        : 502;
          const error = err instanceof Error ? err.message : 'AI request failed.';
          console.error(`[debug-thinking-dev-api] mode=${modeName} code=${code}: ${error}`);
          json(status, {
            error,
            code,
          });
        }
      });
    });
  },
});

// Emit the React entry as dist/index.html (deployable) instead of
// dist/index.react.html. Vite names the output HTML after the source entry
// filename; we keep the source as index.react.html so the frozen vanilla
// index.html at the repo root is never touched, then rename on disk here.
const renameReactEntry = (): Plugin => ({
  name: 'rename-react-entry',
  apply: 'build',
  writeBundle(options, bundle) {
    const hasEntry = Object.keys(bundle).some((f) => f.endsWith('index.react.html'));
    if (!hasEntry) return;
    const outDir = options.dir ?? dirname(fileURLToPath(import.meta.url));
    const src = join(outDir, 'index.react.html');
    const dest = join(outDir, 'index.html');
    // Guard: never clobber if a stale dist/index.html somehow exists here.
    if (renameSync && src !== dest) {
      try {
        renameSync(src, dest);
        this.info?.('Renamed dist/index.react.html → dist/index.html');
      } catch {
        // best-effort; build output already valid under index.react.html
      }
    }
  },
});

// Performance budget: fail the production build if any single emitted JS chunk
// exceeds the limit. Implemented as a plugin rather than the documented
// `onwarn` + `BUNDLE_SIZE_TOO_LARGE` snippet, because that warning code is not
// a real Rollup code and would never fire. This inspects the actual bundle.
const MAX_CHUNK_KB = 1000; // 1 MB per chunk
const bundleSizeBudget = (): Plugin => ({
  name: 'bundle-size-budget',
  apply: 'build',
  generateBundle(_options, bundle) {
    for (const [fileName, output] of Object.entries(bundle)) {
      if (output.type !== 'chunk') continue;
      const sizeKb = output.code.length / 1024;
      if (sizeKb > MAX_CHUNK_KB) {
        this.error(
          `Bundle budget exceeded: ${fileName} is ${sizeKb.toFixed(1)} KB ` +
            `(limit ${MAX_CHUNK_KB} KB). Split it or raise MAX_CHUNK_KB in vite.config.ts.`,
        );
      }
    }
  },
});

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build';
  const isProd = mode === 'production';

  return {
    plugins: [
      react(),
      // Dev-only cache busting and local API middleware.
      cacheBustPlugIn(),
      debugThinkingApiPlugin(mode),
      // Fail prod build if any JS chunk blows the size budget.
      bundleSizeBudget(),
      // Emit dist/index.html (not index.react.html) so the artifact is deployable.
      renameReactEntry(),
      // Opt-in bundle report: `npm run analyze`. Never runs on a normal build.
      ...(process.env.ANALYZE ? [visualizer({
        filename: 'dist/bundle-report.html',
        template: 'treemap',
        gzipSize: true,
        brotliSize: true,
        open: false,
      })] : []),
    ],
    server: {
      port: 5173,
      strictPort: true,
      open: true,
    },
    build: {
      outDir: 'dist',
      // Build the React-only entry (index.react.html), NOT the shared root
      // index.html. The root file carries the frozen vanilla chart.umd.min.js
      // non-module <script>, which makes `vite build` abort. Dev still serves
      // the root index.html via the `server` config above.
      ...(isBuild ? { rollupOptions: {
        // Object key `index` makes Rollup emit the HTML as dist/index.html
        // (deployable) even though the source entry is index.react.html — which
        // stays separate so we never touch the frozen vanilla index.html.
        input: { index: fileURLToPath(new URL('./index.react.html', import.meta.url)) },
        output: {
          // Split stable vendor code and the large curriculum dataset out of the app chunk for long-term caching.
          manualChunks: {
            vendor: ['react', 'react-dom'],
            supabase: ['@supabase/supabase-js'],
            charts: ['chart.js'],
            curriculum: [fileURLToPath(new URL('./src/data/curriculum.ts', import.meta.url))],
          },
        },
      } } : {}),
      // No source maps in production (smaller, no source exposure); keep them
      // for dev/preview builds to ease debugging.
      sourcemap: !isProd,
      // esbuild is Vite's default minifier: fast and reliable. (terser yields
      // marginally smaller output but has a source-map dependency bug in some
      // environments and is ~10x slower — not worth a flaky production build.)
      minify: 'esbuild',
      chunkSizeWarningLimit: 1000,
    },
  };
});
