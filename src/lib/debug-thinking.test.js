/* global process, Response */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import handler from '../../api/debug-thinking.js';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.GROQ_API_KEY;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) {
    delete process.env.GROQ_API_KEY;
  } else {
    process.env.GROQ_API_KEY = originalApiKey;
  }
});

process.env.SUPABASE_URL = 'https://mock.invalid';
process.env.SUPABASE_ANON_KEY = 'public-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-test';
let student = 0;

function invokeHandler(body) {
  const response = {
    headers: {},
    statusCode: 200,
    payload: undefined,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };

  const providerFetch = globalThis.fetch;
  const id = String(++student);
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id });
    if (url.includes('/user_tiers')) return Response.json([]);
    if (url.includes('/rpc/')) return Response.json(true);
    return providerFetch(url, options);
  };
  return handler({
    method: 'POST',
    body,
    headers: { authorization: 'Bearer test-session' },
  }, response).then(() => response);
}

const validQuestion = {
  question: 'Bir öğrenci benzer bir durumda neyi hesaplamalı?',
  options: ['A', 'B', 'C', 'D', 'E'],
  correctIndex: 2,
  explanation: 'Doğru seçim ilgili kuralı uygular.',
  socraticHint: 'Önce verilenleri ayır.',
};

function detectorBody(studentAnswer = 'Değişim oranıdır.') {
  return {
    mode: 'detector_eval',
    topicId: 'ayt-mat-turev',
    topicName: 'Türev',
    subject: 'Matematik',
    level: 'AYT',
    questionContext: 'Türevin geometrik anlamı nedir?',
    studentAnswer,
    expectedAnswer: 'Teğet doğrusunun eğimi',
    explanation: 'Türev eğimi ve anlık değişim hızını verir.',
  };
}

test('detector request uses a static system prompt and bounded low-temperature Groq call', async () => {
  process.env.GROQ_API_KEY = 'test-only-key';
  const requests = [];
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    const sent = JSON.parse(options.body);
    requests.push(sent);
    return Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            score: 55,
            status: 'neutral',
            isCorrect: false,
            misconception: 'Eğim ile fonksiyon değerini karıştırıyor.',
            similarQuestion: validQuestion,
          }),
        },
      }],
    });
  };

  const response = await invokeHandler(detectorBody());
  const second = await invokeHandler({ ...detectorBody(), topicName: 'Limit' });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(Object.keys(response.payload), [
    'score', 'status', 'isCorrect', 'misconception', 'similarQuestion',
  ]);
  assert.deepEqual(response.payload, {
    score: 55,
    status: 'neutral',
    isCorrect: false,
    misconception: 'Eğim ile fonksiyon değerini karıştırıyor.',
    similarQuestion: validQuestion,
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].messages[0].content, requests[1].messages[0].content);
  assert.match(requests[0].messages[0].content, /geçerli JSON nesnesi/);
  const context = JSON.parse(requests[0].messages[1].content);
  assert.equal(context.topicName, 'Türev');
  assert.equal(context.questionContext, 'Türevin geometrik anlamı nedir?');
  assert.equal(context.studentAnswer, 'Değişim oranıdır.');
  assert.equal(context.expectedAnswer, 'Teğet doğrusunun eğimi');
  assert.equal(requests[0].temperature, 0.1);
  assert.equal(requests[0].max_tokens, 350);
  assert.equal(second.statusCode, 200);
});

test('detector score boundaries derive status and remove remedial questions for correct answers', async () => {
  process.env.GROQ_API_KEY = 'test-only-key';
  const cases = [
    { score: 39, status: 'missing', isCorrect: false },
    { score: 40, status: 'neutral', isCorrect: false },
    { score: 69, status: 'neutral', isCorrect: false },
    { score: 70, status: 'correct', isCorrect: true },
  ];

  for (const expected of cases) {
    globalThis.fetch = async () => Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            ...expected,
            misconception: null,
            similarQuestion: expected.score >= 70 ? validQuestion : null,
          }),
        },
      }],
    });
    const response = await invokeHandler(detectorBody(`Yanıt ${expected.score}`));
    assert.equal(response.statusCode, 200);
    assert.equal(response.payload.score, expected.score);
    assert.equal(response.payload.status, expected.status);
    assert.equal(response.payload.isCorrect, expected.isCorrect);
    assert.equal(response.payload.similarQuestion, null);
  }
});

test('detector rejects invalid JSON rather than returning an unvalidated fallback', async () => {
  process.env.GROQ_API_KEY = 'test-only-key';
  globalThis.fetch = async () => Response.json({
    choices: [{ message: { content: '```json\n{"score": 20}\n```' } }],
  });

  const response = await invokeHandler(detectorBody());

  assert.equal(response.statusCode, 502);
  assert.equal(response.payload.code, 'DETECTOR_INVALID_RESPONSE');
});
