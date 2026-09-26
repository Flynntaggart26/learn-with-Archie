// "Düşünceni Hata Ayıkla" — Sokratik AI debrief (Vercel serverless function).
// POST /api/debug-thinking  { questionText, userAnswer, correctAnswer }
// DeepSeek'e tek kısa istek atar (max_tokens: 150, temperature: 0.5).

const SYSTEM_PROMPT = "Sen 'Learn with Archie' uygulamasının Sokratik AI koçusun. Öğrenci bu soruya çok güvendi fakat yanlış yanıt verdi. Doğrudan doğru cevabı veya çözümü SÖYLEME. Öğrencinin seçtiği yanlış şık ile doğru şık arasındaki mantık farkını veya düştüğü kavramsal tuzağı fark etmesini sağlayacak, maksimum 2 cümlelik yönlendirici bir Sokratik soru/ipucu sor. Türkçe yanıt ver.";

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const FETCH_TIMEOUT_MS = 15000;

// Gentle per-instance rate limit: normal classroom use (~1 req per student
// per minute) never hits it; only burst/abuse loops get a 429 with the same
// JSON shape, so the UI keeps showing a friendly Turkish message.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 30;
let rateWindowStart = 0;
let rateWindowCount = 0;

export function checkDebriefRateLimit(now = Date.now()) {
  if (now - rateWindowStart >= RATE_WINDOW_MS) {
    rateWindowStart = now;
    rateWindowCount = 0;
  }
  rateWindowCount += 1;
  return rateWindowCount <= RATE_MAX_REQUESTS;
}

export async function getDebriefHint({ questionText, userAnswer, correctAnswer }) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    const err = new Error('Archie koçluğu bu ortamda etkin değil (DEEPSEEK_API_KEY eksik).');
    err.code = 'NO_API_KEY';
    throw err;
  }

  // Defense in depth: truncate here as well so direct callers (dev plugin,
  // tests) can't send unbounded prompts. Handler already slices too.
  const q = String(questionText ?? '').slice(0, 1200);
  const u = String(userAnswer ?? '').slice(0, 300);
  const c = String(correctAnswer ?? '').slice(0, 300);

  const userPrompt = [
    `Soru: ${q}`,
    `Öğrencinin seçtiği (yanlış) cevap: ${u}`,
    `Doğru cevap: ${c}`,
  ].join('\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(DEEPSEEK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        max_tokens: 150,
        temperature: 0.5,
        stream: false,
      }),
      signal: controller.signal,
    });
  } catch (fetchErr) {
    const err = new Error('Archie’ye şu anda ulaşılamıyor. Lütfen daha sonra tekrar dene.');
    err.code = fetchErr?.name === 'AbortError' ? 'DEEPSEEK_TIMEOUT' : 'DEEPSEEK_ERROR';
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    const err = new Error(`DeepSeek isteği başarısız (HTTP ${res.status}).`);
    err.code = 'DEEPSEEK_ERROR';
    throw err;
  }

  const data = await res.json();
  const hint = data?.choices?.[0]?.message?.content?.trim();
  if (!hint) {
    const err = new Error('Archie bir ipucu üretemedi.');
    err.code = 'EMPTY_HINT';
    throw err;
  }
  return hint;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Sadece POST istekleri kabul edilir.', code: 'METHOD_NOT_ALLOWED' });
    return;
  }

  const { questionText, userAnswer, correctAnswer } = req.body || {};
  if (typeof questionText !== 'string' || !questionText.trim()
    || typeof userAnswer !== 'string' || !userAnswer.trim()
    || typeof correctAnswer !== 'string' || !correctAnswer.trim()) {
    res.status(400).json({ error: 'questionText, userAnswer ve correctAnswer zorunludur.', code: 'INVALID_BODY' });
    return;
  }

  if (!checkDebriefRateLimit()) {
    res.status(429).json({ error: 'Çok fazla istek gönderildi. Lütfen bir dakika sonra tekrar dene.', code: 'RATE_LIMITED' });
    return;
  }

  try {
    const hint = await getDebriefHint({
      questionText: questionText.slice(0, 1200),
      userAnswer: userAnswer.slice(0, 300),
      correctAnswer: correctAnswer.slice(0, 300),
    });
    res.status(200).json({ hint });
  } catch (err) {
    const code = err?.code || 'UNKNOWN';
    if (code === 'NO_API_KEY') {
      res.status(500).json({ error: err.message, code });
    } else if (code === 'DEEPSEEK_TIMEOUT') {
      res.status(504).json({ error: 'Archie’ye şu anda ulaşılamıyor. Lütfen daha sonra tekrar dene.', code });
    } else {
      res.status(502).json({ error: 'Archie’ye şu anda ulaşılamıyor. Lütfen daha sonra tekrar dene.', code });
    }
  }
}
