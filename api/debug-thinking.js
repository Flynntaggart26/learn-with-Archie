// "Düşünceni Hata Ayıkla" — Sokratik AI debrief (Vercel serverless function).
// POST /api/debug-thinking  { questionText, userAnswer, correctAnswer }
// DeepSeek'e tek kısa istek atar (max_tokens: 150, temperature: 0.5).

const SYSTEM_PROMPT = "Sen 'Learn with Archie' uygulamasının Sokratik AI koçusun. Öğrenci bu soruya çok güvendi fakat yanlış yanıt verdi. Doğrudan doğru cevabı veya çözümü SÖYLEME. Öğrencinin seçtiği yanlış şık ile doğru şık arasındaki mantık farkını veya düştüğü kavramsal tuzağı fark etmesini sağlayacak, maksimum 2 cümlelik yönlendirici bir Sokratik soru/ipucu sor. Türkçe yanıt ver.";

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';

export async function getDebriefHint({ questionText, userAnswer, correctAnswer }) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    const err = new Error('Archie koçluğu bu ortamda etkin değil (DEEPSEEK_API_KEY eksik).');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const userPrompt = [
    `Soru: ${questionText}`,
    `Öğrencinin seçtiği (yanlış) cevap: ${userAnswer}`,
    `Doğru cevap: ${correctAnswer}`,
  ].join('\n');

  const res = await fetch(DEEPSEEK_URL, {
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
  });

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
    } else {
      res.status(502).json({ error: 'Archie’ye şu anda ulaşılamıyor. Lütfen daha sonra tekrar dene.', code });
    }
  }
}
