/* global Buffer, console, process, Response */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import handler, {
  handleAiRequest,
  validateImageDataUrl,
  parseChatDrawingReply,
  parseLessonOverview,
} from '../../api/debug-thinking.js';
import { providerTimeoutMs } from '../../api/provider-router.js';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.GROQ_API_KEY;
const originalProviderOrder = process.env.AI_PROVIDER_ORDER;
const originalGeminiApiKey = process.env.GEMINI_API_KEY;
const originalGeminiBaseUrl = process.env.GEMINI_BASE_URL;
const originalGeminiModel = process.env.GEMINI_MODEL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) {
    delete process.env.GROQ_API_KEY;
  } else {
    process.env.GROQ_API_KEY = originalApiKey;
  }
  if (originalProviderOrder === undefined) {
    delete process.env.AI_PROVIDER_ORDER;
  } else {
    process.env.AI_PROVIDER_ORDER = originalProviderOrder;
  }
  if (originalGeminiApiKey === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = originalGeminiApiKey;
  }
  if (originalGeminiBaseUrl === undefined) {
    delete process.env.GEMINI_BASE_URL;
  } else {
    process.env.GEMINI_BASE_URL = originalGeminiBaseUrl;
  }
  if (originalGeminiModel === undefined) {
    delete process.env.GEMINI_MODEL;
  } else {
    process.env.GEMINI_MODEL = originalGeminiModel;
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

test('development cache bypass sends identical detector requests to Groq each time', async () => {
  process.env.GROQ_API_KEY = 'test-only-key';
  process.env.AI_PROVIDER_ORDER = 'groq';
  let groqCalls = 0;
  globalThis.fetch = async (url) => {
    if (url.includes('/rpc/')) return Response.json(true);
    if (url.includes('/chat/completions')) {
      groqCalls += 1;
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              score: 45,
              status: 'neutral',
              isCorrect: false,
              misconception: null,
              similarQuestion: null,
            }),
          },
        }],
      });
    }
    return Response.json(true);
  };

  await handleAiRequest(detectorBody(), undefined, { bypassCache: true, devMode: true });
  await handleAiRequest(detectorBody(), undefined, { bypassCache: true, devMode: true });

  assert.equal(groqCalls, 2);
});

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
  assert.match(requests[0].messages[0].content, /misconception alanını her zaman doğal Türkçe yaz/);
  const context = JSON.parse(requests[0].messages[1].content);
  assert.equal(context.topicName, 'Türev');
  assert.equal(context.questionContext, 'Türevin geometrik anlamı nedir?');
  assert.equal(context.studentAnswer, 'Değişim oranıdır.');
  assert.equal(context.expectedAnswer, 'Teğet doğrusunun eğimi');
  assert.equal(requests[0].temperature, 0.1);
  assert.equal(requests[0].max_completion_tokens, 350);
  assert.equal(requests[0].max_tokens, undefined);
  assert.equal(requests[0].reasoning_effort, 'low');
  assert.equal(requests[0].include_reasoning, false);
  assert.equal(second.statusCode, 200);
});

test('Gemini provider uses the official endpoint and default model', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  delete process.env.GEMINI_BASE_URL;
  delete process.env.GEMINI_MODEL;
  let request;
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    request = { url, body: JSON.parse(options.body), headers: options.headers };
    return Response.json({
      choices: [{
        message: {
          content: '```json\n' + JSON.stringify({
            score: 70,
            status: 'correct',
            isCorrect: true,
            misconception: null,
            similarQuestion: null,
          }) + '\n```',
        },
      }],
      usage: { prompt_tokens: 25, completion_tokens: 12 },
    });
  };

  const response = await invokeHandler(detectorBody());

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.score, 70);
  assert.equal(response.payload.status, 'correct');
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(request.body.model, 'gemini-3.5-flash-lite');
  assert.equal(request.body.max_tokens, 350);
  assert.equal(request.headers.Authorization, 'Bearer test-gemini-key');
});

test('Gemini provider honors custom base URL and model overrides', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.GEMINI_BASE_URL = 'https://gemini.test/v1/';
  process.env.GEMINI_MODEL = 'gemini-custom-model';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  let request;
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    request = { url, body: JSON.parse(options.body) };
    return Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            score: 55,
            status: 'neutral',
            isCorrect: false,
            misconception: 'Eğim ile fonksiyon değerini karıştırıyor.',
            similarQuestion: null,
          }),
        },
      }],
    });
  };

  const response = await invokeHandler(detectorBody());

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.score, 55);
  assert.equal(request.url, 'https://gemini.test/v1/chat/completions');
  assert.equal(request.body.model, 'gemini-custom-model');
});

test('Gemini 404 logs the target URL model and sanitized API detail', async () => {
  process.env.GEMINI_API_KEY = 'AQ.TestGeminiSecret';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  delete process.env.GEMINI_BASE_URL;
  process.env.GEMINI_MODEL = 'gemini-missing-model';
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  globalThis.fetch = async (url) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    return new Response(JSON.stringify({
      error: {
        code: 404,
        message: 'Model unavailable',
        keyHint: 'AQ.TestGeminiSecret',
      },
    }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const response = await invokeHandler(detectorBody());
    assert.equal(response.statusCode, 502);
    assert.equal(response.payload.code, 'PROVIDER_ERROR');
  } finally {
    console.error = originalError;
  }

  const logText = logs.join('\n');
  assert.match(logText, /https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions/);
  assert.match(logText, /gemini-missing-model/);
  assert.match(logText, /Model unavailable/);
  assert.doesNotMatch(logText, /AQ\.TestGeminiSecret/);
});

test('Archie prompt is direct and contains no theatrical phrase', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  let systemPrompt = '';
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    systemPrompt = JSON.parse(options.body).messages[0].content;
    return Response.json({
      choices: [{ message: { content: 'Temel tanımı hatırlayalım: önce sorudaki değişkeni bul. Sonra ne yaparsın?' } }],
    });
  };

  const response = await invokeHandler({
    mode: 'socratic_tutor',
    message: 'Türev nedir?',
    telemetry: {},
    history: [],
  });

  assert.equal(response.statusCode, 200);
  assert.match(systemPrompt, /Doğal, samimi ve net Türkçe konuş/);
  assert.doesNotMatch(systemPrompt, /harikalar yaratacağımız yer/i);
  assert.doesNotMatch(systemPrompt, /dikkatimiz tahtaya kaydı/i);
});

test('drawing prompt supports smart templates and immediate drawing', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  let systemPrompt = '';
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    systemPrompt = JSON.parse(options.body).messages[0].content;
    return Response.json({
      choices: [{ message: { content: 'Bir sayfa çizebilirim. [[WHITEBOARD_DRAW: [{"type":"clear"},{"type":"unit_circle","radius":110,"showAxes":true,"angleDeg":45,"label":"r = 1"},{"type":"formula_box","lines":["x² + y² = 1","r = 1"],"position":"right"}]]]'} }],
    });
  };

  const response = await invokeHandler({
    mode: 'feynman_student',
    message: 'Birim çemberi büyütüp çiz.',
    telemetry: {},
    history: [],
  });

  assert.equal(response.statusCode, 200);
  assert.match(systemPrompt, /önce soru sorma/);
  assert.match(systemPrompt, /unit_circle/);
  assert.match(systemPrompt, /coordinate_plane/);
  assert.match(systemPrompt, /formula_box/);
  assert.deepEqual(
    response.payload.drawingCommands.map((command) => command.type),
    ['clear', 'unit_circle', 'formula_box'],
  );
});

test('Lemmy prompt explicitly enables whiteboard drawing and forbids refusal', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  let systemPrompt = '';
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    systemPrompt = JSON.parse(options.body).messages[0].content;
    return Response.json({
      choices: [{
        message: {
          content: 'Tahtaya fonksiyon kuralını yazıyorum. [[WHITEBOARD_DRAW: [{"type":"text","x":80,"y":120,"text":"f(x) = x²","color":"#1e293b","size":28}]]]',
        },
      }],
    });
  };

  const response = await invokeHandler({
    mode: 'feynman_student',
    message: 'Tahtaya bir fonksiyon kuralı yaz.',
    telemetry: {},
    history: [],
  });

  assert.equal(response.statusCode, 200);
  assert.match(systemPrompt, /Lemmy'nin İnteraktif Tahtaya yazma, çizme ve silme yeteneği VARDIR/);
  assert.match(systemPrompt, /ASLA "tahtayı kullanamıyorum"/);
  assert.match(systemPrompt, /WHITEBOARD_DRAW/);
  assert.deepEqual(response.payload.drawingCommands, [{
    type: 'text',
    x: 80,
    y: 120,
    text: 'f(x) = x²',
    color: '#1e293b',
    size: 28,
  }]);
});

test('Gemini provider handles Archie and Lemmy chat modes', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  delete process.env.GEMINI_BASE_URL;
  delete process.env.GEMINI_MODEL;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    requests.push(JSON.parse(options.body));
    return Response.json({
      choices: [{ message: { content: 'Kısa bir meraklı öğrenci yanıtı.' } }],
    });
  };

  const archie = await invokeHandler({
    mode: 'socratic_tutor',
    message: 'Bu konuyu anlamadım.',
    telemetry: {},
    history: [],
  });
  const lemmy = await invokeHandler({
    mode: 'feynman_student',
    message: 'Bu konuyu kendi cümlelerimle anlatıyorum.',
    telemetry: {},
    history: [],
  });

  assert.equal(archie.statusCode, 200);
  assert.equal(lemmy.statusCode, 200);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].model, 'gemini-3.5-flash-lite');
  assert.equal(requests[1].model, 'gemini-3.5-flash-lite');
  assert.equal(requests[0].messages[0].role, 'system');
  assert.equal(requests[1].messages[0].role, 'system');
});

test('whiteboard clear and erase commands are parsed', () => {
  const parsed = parseChatDrawingReply(
    'Temizliyorum. [[WHITEBOARD_DRAW: [{"type":"clear"},{"type":"erase","x":100,"y":120,"w":300,"h":150}]]]',
  );
  assert.equal(parsed.hint, 'Temizliyorum.');
  assert.deepEqual(
    parsed.drawingCommands.map((command) => command.type),
    ['clear', 'erase'],
  );
});

test('hidden whiteboard draw blocks are parsed without leaking into chat', () => {
  const parsed = parseChatDrawingReply(
    'Önce denklemi yazalım. [[WHITEBOARD_DRAW: [{"type":"text","x":80,"y":120,"text":"2^x = 8","color":"#1e293b","size":28},{"type":"circle","x":500,"y":300,"radius":80,"color":"#059669"}]]] ',
  );
  assert.equal(parsed.hint, 'Önce denklemi yazalım.');
  assert.equal(parsed.drawingCommands.length, 2);
  assert.equal(parsed.drawingCommands[0].type, 'text');
});

test('lesson overview parsing validates score and Turkish status', () => {
  assert.deepEqual(
    parseLessonOverview('```json\n{"score":72,"goodPoints":["Türev tanımını biliyor."],"weakPoints":["Zincir kuralı eksik."]}\n```'),
    {
      score: 72,
      status: 'Tamamlandı',
      goodPoints: ['Türev tanımını biliyor.'],
      weakPoints: ['Zincir kuralı eksik.'],
    },
  );
  assert.throws(
    () => parseLessonOverview('{"score":150,"goodPoints":[],"weakPoints":[]}'),
    (error) => error.code === 'LESSON_OVERVIEW_INVALID',
  );
});

test('chat drawing replies are parsed into text and structured commands', () => {
  const parsed = parseChatDrawingReply(
    'Açıklama\n```json\n{"reply":"Şekli inceleyelim.","drawingCommands":[{"type":"arrow","from":[200,300],"to":[500,500],"color":"#2563eb","width":4},{"type":"rect","x":100,"y":100,"width":200,"height":150,"color":"#dc2626"},{"type":"unknown","text":"ignore"}]}\n```',
  );
  assert.equal(parsed.hint, 'Şekli inceleyelim.');
  assert.equal(parsed.drawingCommands.length, 2);
  assert.equal(parsed.drawingCommands[0].type, 'arrow');
  assert.equal(parsed.drawingCommands[1].type, 'rect');

  assert.deepEqual(parseChatDrawingReply('Düz metin yanıtı'), {
    hint: 'Düz metin yanıtı',
    drawingCommands: [],
  });
});

test('dev chat request logs image presence and size without logging the key', async () => {
  process.env.GEMINI_API_KEY = 'AQ.TestGeminiSecret';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  const logs = [];
  const originalError = console.error;
  const originalInfo = console.info;
  console.info = (...args) => logs.push(args.join(' '));
  globalThis.fetch = async (url) => {
    if (url.includes('/chat/completions')) {
      return Response.json({
        choices: [{ message: { content: 'Tahtayı inceleyebilirim.' } }],
      });
    }
    return Response.json(true);
  };

  try {
    const imageDataUrl = `data:image/png;base64,${Buffer.from('board-image').toString('base64')}`;
    await handleAiRequest({
      mode: 'socratic_tutor',
      message: 'Tahtayı incele.',
      imageDataUrl,
      boardState: 'drawn',
      telemetry: {},
      history: [],
    }, undefined, { bypassCache: true, devMode: true });
  } finally {
    console.error = originalError;
    console.info = originalInfo;
  }

  const logText = logs.join('\n');
  assert.match(logText, /"hasImage":true/);
  assert.match(logText, /"imageBytes":[1-9][0-9]*,/);
  assert.doesNotMatch(logText, /AQ\.TestGeminiSecret/);
});

test('Gemini vision converts the final user message to multimodal content', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  delete process.env.GEMINI_BASE_URL;
  delete process.env.GEMINI_MODEL;
  const imageDataUrl = `data:image/png;base64,${Buffer.from('whiteboard').toString('base64')}`;
  let request;
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    request = JSON.parse(options.body);
    return Response.json({
      choices: [{ message: { content: 'Tahtayı inceleyip Sokratik bir soru soruyorum.' } }],
    });
  };

  const response = await invokeHandler({
    mode: 'socratic_tutor',
    message: 'Bu tahtayı incele.',
    imageDataUrl,
    telemetry: {},
    history: [],
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.hint, 'Tahtayı inceleyip Sokratik bir soru soruyorum.');
  assert.deepEqual(request.messages[1].content, [
    { type: 'text', text: 'Bu tahtayı incele.' },
    { type: 'image_url', image_url: { url: imageDataUrl } },
  ]);
});

test('imageDataUrl validation accepts PNG and rejects invalid or oversized values', () => {
  const valid = `data:image/png;base64,${Buffer.from('whiteboard').toString('base64')}`;
  assert.equal(validateImageDataUrl(valid), valid);
  assert.equal(validateImageDataUrl(undefined), null);

  assert.throws(
    () => validateImageDataUrl('data:image/jpeg;base64,AAAA'),
    (error) => error.code === 'INVALID_BODY',
  );
  assert.throws(
    () => validateImageDataUrl(`data:image/png;base64,${'A'.repeat(5 * 1024 * 1024 + 4)}`),
    (error) => error.code === 'INVALID_BODY',
  );
});

test('Lemmy prompt keeps a student persona and closes without another question', async () => {
  process.env.GROQ_API_KEY = 'test-only-key';
  let systemPrompt = '';
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    const sent = JSON.parse(options.body);
    systemPrompt = sent.messages[0].content;
    return Response.json({
      choices: [{ message: { content: 'Konuyu bitirdiğin için teşekkürler. Görüşmek üzere!' } }],
    });
  };

  const response = await invokeHandler({
    mode: 'feynman_student',
    message: 'Bu konu bitmiştir.',
    history: [],
  });

  assert.equal(response.statusCode, 200);
  assert.match(systemPrompt, /öğretmen, koç veya konu anlatıcısı gibi davranma/);
  assert.match(systemPrompt, /en fazla tek bir kısa, meraklı öğrenci sorusu sor/);
  assert.match(systemPrompt, /yeni soru sorma; yalnızca kısaca vedalaş/);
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

test('empty Groq completion is surfaced as an explicit provider error', async () => {
  process.env.GROQ_API_KEY = 'test-only-key';
  process.env.AI_PROVIDER_ORDER = 'groq';
  globalThis.fetch = async () => Response.json({
    choices: [{ message: { content: '' } }],
  });

  const response = await invokeHandler({
    mode: 'socratic_tutor',
    message: 'Merhaba',
    telemetry: {},
    history: [],
  });

  assert.equal(response.statusCode, 502);
  assert.equal(response.payload.code, 'EMPTY_HINT');
});

function useGemini(reply) {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER_ORDER = 'gemini';
  delete process.env.GEMINI_BASE_URL;
  delete process.env.GEMINI_MODEL;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    requests.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: reply } }] });
  };
  return requests;
}

test('exam_questions returns validated questions and drops ones with a bad answer key', async () => {
  const requests = useGemini(JSON.stringify([
    { prompt: 'Soru 1', options: ['A', 'B', 'C', 'D'], answer: 'C', answerIndex: 2, explanation: 'Çünkü.', socraticHint: 'Düşün.' },
    { prompt: 'Anahtarı bozuk', options: ['A', 'B', 'C', 'D'], answer: 'A', answerIndex: 9 },
    { prompt: 'Soru 2', options: ['A', 'B', 'C', 'D'], answer: ' a ', answerIndex: 0 },
  ]));
  const response = await invokeHandler({
    mode: 'exam_questions',
    topicId: 'exam-topic-valid',
    topicName: 'Trigonometri',
    subject: 'Matematik',
    level: 'ayt',
    weakSubtopics: ['Birim çember'],
    count: 3,
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.questions.map((q) => [q.prompt, q.answerIndex]), [['Soru 1', 2], ['Soru 2', 0]]);
  assert.match(requests[0].messages[1].content, /Trigonometri/);
  assert.match(requests[0].messages[1].content, /Birim çember/);
  assert.match(requests[0].messages[1].content, /3 adet/);
});

test('exam_questions requires a topic and clamps the question count', async () => {
  const requests = useGemini(JSON.stringify([
    { prompt: 'Soru', options: ['A', 'B', 'C', 'D'], answer: 'B', answerIndex: 1 },
  ]));
  const missing = await invokeHandler({ mode: 'exam_questions', count: 2 });
  assert.equal(missing.statusCode, 400);
  await invokeHandler({ mode: 'exam_questions', topicId: 'exam-topic-clamp', topicName: 'Limit', count: 500 });
  assert.match(requests[0].messages[1].content, /5 adet/);
});

test('exam_questions drops questions whose solved answer is not the marked option', async () => {
  const options = ['-1', '2', '3', '4'];
  useGemini(JSON.stringify([
    { prompt: 'Sonuç şıklarda yok', options, answer: '4,5', answerIndex: 1 },
    { prompt: 'Yanlış şık işaretli', options, answer: '3', answerIndex: 1 },
    { prompt: 'Cevap yazılmamış', options, answerIndex: 1 },
    { prompt: 'Aynı şık iki kez', options: ['2', '2', '3', '4'], answer: '2', answerIndex: 0 },
    { prompt: 'Tutarlı', options, answer: '2', answerIndex: 1 },
  ]));
  const response = await invokeHandler({ mode: 'exam_questions', topicId: 'exam-topic-key', topicName: 'Denklemler' });
  assert.deepEqual(response.payload.questions.map((q) => q.prompt), ['Tutarlı']);
});

test('exam_questions keeps the complete questions of a truncated reply', async () => {
  const whole = { prompt: 'A = {1, 2} kümesinin eleman sayısı?', options: ['1', '2', '3', '4'], answer: '2', answerIndex: 1 };
  useGemini(`[${JSON.stringify(whole)},{"prompt":"B = {3} yarım kal`);
  const response = await invokeHandler({ mode: 'exam_questions', topicId: 'exam-topic-cut', topicName: 'Kümeler' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.questions.map((q) => q.prompt), [whole.prompt]);
});

test('Archie prompt has no blanket ban on answering and leaves room for a drawing', async () => {
  const requests = useGemini('Yanıt.');
  await invokeHandler({ mode: 'socratic_tutor', message: 'Limit nedir, prompt testi?', telemetry: {}, history: [] });
  const system = requests[0].messages[0].content;
  assert.doesNotMatch(system, /ASLA verme/);
  assert.match(system, /doğru mu yanlış mı/);
  assert.ok((requests[0].max_tokens ?? requests[0].max_completion_tokens) >= 700);
});

test('an empty board is only mentioned when the student refers to it', async () => {
  const requests = useGemini('Yanıt.');
  await invokeHandler({ mode: 'socratic_tutor', message: 'Boş tahta testi', boardState: 'blank', telemetry: {}, history: [] });
  assert.match(requests[0].messages[0].content, /Yalnızca öğrenci tahtadaki bir çizimden söz ederse/);
});

test('chat keeps eight turns of history', async () => {
  const requests = useGemini('Yanıt.');
  const history = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    text: `tur-${i} ${'x'.repeat(600)}`,
  }));
  await invokeHandler({ mode: 'socratic_tutor', message: 'Geçmiş testi', telemetry: {}, history });
  const sent = requests[0].messages.slice(1, -1);
  assert.equal(sent.length, 8);
  assert.match(sent[0].content, /^tur-4 /);
  assert.ok(sent[0].content.length > 600);
});

test('drawing replies keep line breaks and normalize command shapes', () => {
  const parsed = parseChatDrawingReply(
    '1. adım\n2. adım [[WHITEBOARD_DRAW: [{"type":"arrow","from":[200,300],"to":[500,500]},{"type":"line","x1":1,"y1":2,"x2":3,"y2":4,"color":"url(x)"},{"type":"text","x":5,"y":5},{"type":"circle","x":"a","y":1,"radius":5}]]] devam',
  );
  assert.equal(parsed.hint, '1. adım\n2. adım devam');
  assert.deepEqual(parsed.drawingCommands, [
    { type: 'arrow', x1: 200, y1: 300, x2: 500, y2: 500 },
    { type: 'line', x1: 1, y1: 2, x2: 3, y2: 4 },
  ]);
});

test('malformed drawing markers never throw or leak into chat', () => {
  assert.deepEqual(parseChatDrawingReply('Bak. [[WHITEBOARD_DRAW:'), { hint: 'Bak.', drawingCommands: [] });
  assert.deepEqual(parseChatDrawingReply('Bak. [[WHITEBOARD_DRAW: [null, 5, {"type":"clear"}]]]'), {
    hint: 'Bak.',
    drawingCommands: [{ type: 'clear' }],
  });
});

test('a reply that only draws still returns chat text', async () => {
  useGemini('[[WHITEBOARD_DRAW: [{"type":"unit_circle"}]]]');
  const response = await invokeHandler({ mode: 'socratic_tutor', message: 'Sadece çiz', telemetry: {}, history: [] });
  assert.equal(response.statusCode, 200);
  assert.ok(response.payload.hint.length > 0);
  assert.equal(response.payload.drawingCommands[0].type, 'unit_circle');
});

test('a full chain of provider timeouts stays inside the function limit', () => {
  let remaining = 26_000;
  const used = [];
  for (let after = 3; after >= 0; after -= 1) {
    const timeout = providerTimeoutMs(remaining, after);
    used.push(timeout);
    remaining -= timeout;
  }
  assert.equal(used[0], 12_000);
  assert.ok(used.every((timeout) => timeout >= 3_000));
  assert.ok(used.reduce((sum, timeout) => sum + timeout, 0) <= 26_000);
});

test('board images never reach providers without vision support', async () => {
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.GROQ_API_KEY = 'test-only-key';
  process.env.AI_PROVIDER_ORDER = 'gemini,groq';
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!url.includes('/chat/completions')) return Response.json(true);
    const body = JSON.parse(options.body);
    sent.push(body);
    if (body.model.startsWith('gemini')) return new Response('{}', { status: 503 });
    return Response.json({ choices: [{ message: { content: 'Yanıt.' } }] });
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await invokeHandler({
      mode: 'socratic_tutor',
      message: 'Tahtama bakar mısın?',
      imageDataUrl: `data:image/png;base64,${Buffer.from('fallback-board').toString('base64')}`,
      telemetry: {},
      history: [],
    });
    assert.equal(response.statusCode, 200);
  } finally {
    console.error = originalError;
  }
  assert.equal(sent.length, 2);
  assert.ok(Array.isArray(sent[0].messages.at(-1).content));
  assert.equal(typeof sent[1].messages.at(-1).content, 'string');
  assert.match(sent[1].messages.at(-1).content, /tahta görseli iletilemedi/);
});
