import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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
const debugThinkingApiPlugin = (): Plugin => ({
  name: 'debug-thinking-dev-api',
  apply: 'serve',
  configureServer(server) {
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
        // .env dosyasindaki DEEPSEEK_API_KEY'i dev ortamina yukle (Vite sadece
        // VITE_ on ekli degiskenleri expose eder; serverless modul ham process.env okur).
        if (!process.env.DEEPSEEK_API_KEY) {
          const fileEnv = loadEnv(process.env.NODE_ENV || 'development', process.cwd(), '');
          if (fileEnv.DEEPSEEK_API_KEY) process.env.DEEPSEEK_API_KEY = fileEnv.DEEPSEEK_API_KEY;
        }
        // @ts-ignore — plain ESM serverless modulu, tip dosyasi yok
        const { getDebriefHint, checkDebriefRateLimit } = await import('./api/debug-thinking.js');
        if (req.method !== 'POST') {
          json(405, { error: 'Sadece POST istekleri kabul edilir.', code: 'METHOD_NOT_ALLOWED' });
          return;
        }
        try {
          const { questionText, userAnswer, correctAnswer } = body as { questionText?: unknown; userAnswer?: unknown; correctAnswer?: unknown };
          if (typeof questionText !== 'string' || !questionText.trim()
            || typeof userAnswer !== 'string' || !userAnswer.trim()
            || typeof correctAnswer !== 'string' || !correctAnswer.trim()) {
            json(400, { error: 'questionText, userAnswer ve correctAnswer zorunludur.', code: 'INVALID_BODY' });
            return;
          }
          if (typeof checkDebriefRateLimit === 'function' && !checkDebriefRateLimit()) {
            json(429, { error: 'Çok fazla istek gönderildi. Lütfen bir dakika sonra tekrar dene.', code: 'RATE_LIMITED' });
            return;
          }
          const hint = await getDebriefHint(body as { questionText: string; userAnswer: string; correctAnswer: string });
          json(200, { hint });
        } catch (err) {
          const code = (err as { code?: string })?.code || 'UNKNOWN';
          const status = code === 'NO_API_KEY' ? 500 : code === 'RATE_LIMITED' ? 429 : code === 'DEEPSEEK_TIMEOUT' ? 504 : 502;
          json(status, {
            error: code === 'NO_API_KEY' || code === 'RATE_LIMITED'
              ? (err as Error).message
              : 'Archie’ye şu anda ulaşılamıyor. Lütfen daha sonra tekrar dene.',
            code,
          });
        }
      });
    });
  },
});

export default defineConfig({
  plugins: [react(), cacheBustPlugIn(), debugThinkingApiPlugin()],
  server: {
    port: 5173,
    strictPort: true,
    open: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
