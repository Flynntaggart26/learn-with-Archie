// Ecosystem creature test harness (dev only).
// Loads script.js in Node with DOM/localStorage stubs, then verifies that
// every creature's requirement is satisfiable and flips to HEALTHY.
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
  key: (i) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
};

const stubElement = () => ({
  style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  addEventListener() {}, removeEventListener() {},
  appendChild() {}, insertAdjacentElement() {}, insertAdjacentHTML() {},
  setAttribute() {}, getAttribute() { return null; },
  innerHTML: '', textContent: '', value: '', getContext: () => null,
  querySelectorAll() { return []; }, querySelector() { return null; },
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
});
globalThis.document = {
  readyState: 'loading', // init() bootstrap tetiklenmesin
  body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, appendChild() {}, style: {} },
  head: stubElement(),
  addEventListener() {}, removeEventListener() {},
  getElementById() { return null; },
  createElement: () => stubElement(),
  querySelectorAll() { return []; },
  querySelector() { return null; },
};
globalThis.window = globalThis;
globalThis.alert = () => {};
globalThis.location = { href: 'http://localhost/', protocol: 'http:', pathname: '/' };

let failures = 0;
const results = [];

const src = readFileSync('script.js', 'utf8');
const EXPORTS = `
export {
  CREATURE_STATE_MACHINES,
  getMetricValue,
  getCreatureHealthInfo,
  evaluateCreatureState,
  getCreatureStates,
  bumpDailyStreak,
  getTasks,
  getFocusLog,
  getProgress,
  getMasteryPercent,
  isTopicCompleted,
  requestLegacyChatReply,
  requestLegacyDetectorEvaluation,
  detectorFeedbackText,
  getAllTopics,
  getAquarium,
  saveAquarium,
  STORAGE_KEYS,
  QUESTION_BANK,
  buildHybridExamQuestions,
  expandAiBoardCommand,
  formatLegacyLatexText,
};
`;
writeFileSync('__test_ecosystem_gen.mjs', src + EXPORTS, 'utf8');

let mod;
try {
  mod = await import(pathToFileURL('__test_ecosystem_gen.mjs').href);
} finally {
  try { unlinkSync('__test_ecosystem_gen.mjs'); } catch { /* keep if locked */ }
}

const {
  CREATURE_STATE_MACHINES, getMetricValue, getCreatureHealthInfo,
  evaluateCreatureState, getCreatureStates, bumpDailyStreak,
  getAllTopics, getProgress, getMasteryPercent, isTopicCompleted, getAquarium, saveAquarium, STORAGE_KEYS,
  requestLegacyChatReply, requestLegacyDetectorEvaluation, detectorFeedbackText,
} = mod;

const now = Date.now();
const DAY = 86400000;
const dayKeyOf = (d) => {
  const t = new Date(d);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};
const todayKey = dayKeyOf(now);
const setRaw = (k, v) => store.set(k, JSON.stringify(v));
const getRaw = (k, f) => { const r = store.get(k); return r ? JSON.parse(r) : f; };

const byId = {};
CREATURE_STATE_MACHINES.forEach((c) => { byId[c.id] = c; });

const topics = getAllTopics();
const topicOf = (subject, idx = 0) => {
  const list = topics.filter((t) => t.level === 'tyt' && t.subject === subject);
  return list[idx] || topics[0];
};

// 1) Tüm canlılar taze/boş veride çökmeden değerlenmeli
let crash = false;
for (const c of CREATURE_STATE_MACHINES) {
  try {
    const s = evaluateCreatureState(c);
    if (!['HEALTHY', 'STRESTE', 'LOST'].includes(s)) throw new Error('geçersiz durum: ' + s);
  } catch (err) {
    crash = true;
    console.log(`FAIL [${c.id}] boş veri değerlendirmesi hata attı:`, err.message);
  }
}
console.log(crash ? 'FAIL: taze veri değerlendirmesinde hata' : 'OK: 26 canlı taze veride hatasız değerlendi');

// Hata toplayıcı
const fails = [];
const pass = (name, cond, extra = '') => {
  if (cond) console.log(`PASS ${name}${extra}`);
  else { fails.push(name); console.log(`FAIL ${name} ${extra}`); }
};

const detectorTopic = topicOf('Matematik');
setRaw(STORAGE_KEYS.progress, {
  [detectorTopic.id]: { total: 10, correct: 10, detectorScore: 35 },
});
pass('latest detector score overrides historical quiz accuracy', getMasteryPercent(detectorTopic.id) === 35);
pass('detector score below 40 is not completed', !isTopicCompleted(getProgress()[detectorTopic.id]));
setRaw(STORAGE_KEYS.progress, {
  [detectorTopic.id]: { total: 10, correct: 0, detectorScore: 55 },
});
pass('neutral detector score is displayed as in progress', getMasteryPercent(detectorTopic.id) === 55 && !isTopicCompleted(getProgress()[detectorTopic.id]));
setRaw(STORAGE_KEYS.progress, {
  [detectorTopic.id]: { total: 0, correct: 0, detectorScore: 75 },
});
pass('correct detector score marks topic completed', getMasteryPercent(detectorTopic.id) === 75 && isTopicCompleted(getProgress()[detectorTopic.id]));

const originalFetch = globalThis.fetch;
const capturedAiRequests = [];
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  capturedAiRequests.push({ url, body });
  if (body.mode === 'detector_eval') {
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        score: 55,
        status: 'neutral',
        isCorrect: false,
        misconception: null,
        similarQuestion: null,
      }),
    };
  }
  return { ok: true, status: 200, statusText: 'OK', json: async () => ({ hint: 'Canlı AI yanıtı' }) };
};
try {
  const studentReply = await requestLegacyChatReply(
    'student',
    'Merhaba',
    { topicId: detectorTopic.id },
    [],
    20,
  );
  const teacherReply = await requestLegacyChatReply('teacher', 'Türev nedir?', {}, []);
  const detectorReply = await requestLegacyDetectorEvaluation({
    topicId: detectorTopic.id,
    topicName: detectorTopic.name,
    subject: detectorTopic.subject,
    level: detectorTopic.level,
    questionContext: '',
    studentAnswer: 'Değişim oranı.',
  });
  pass('legacy Lemmy chat calls the API in feynman_student mode', studentReply?.hint === 'Canlı AI yanıtı' && capturedAiRequests[0].url === '/api/debug-thinking' && capturedAiRequests[0].body.mode === 'feynman_student' && capturedAiRequests[0].body.feynmanPreScore.score === 20);
  pass('legacy Archie chat calls the API in socratic_tutor mode', teacherReply?.hint === 'Canlı AI yanıtı' && capturedAiRequests[1].body.mode === 'socratic_tutor');
  pass('legacy detector sends topic and answer to detector_eval', detectorReply.score === 55 && capturedAiRequests[2].body.mode === 'detector_eval' && capturedAiRequests[2].body.studentAnswer === 'Değişim oranı.');
  const recommendations = detectorFeedbackText('ayt-turev', {
    score: 35,
    status: 'missing',
    isCorrect: false,
    misconception: null,
    similarQuestion: {
      question: 'Yeni bir türev sorusu',
      options: ['A', 'B', 'C', 'D'],
      correctIndex: 1,
      explanation: 'Açıklama',
      socraticHint: 'İpucu',
    },
  });
  pass('legacy detector feedback includes bank and generated practice questions', recommendations.includes('Soru bankası:') && recommendations.includes('Yeni bir türev sorusu'));

  // Hibrit sınav: hazır sorular önce, eksik AI'dan, AI yoksa yedekten.
  const { QUESTION_BANK, buildHybridExamQuestions, expandAiBoardCommand, formatLegacyLatexText } = mod;
  const examRequests = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    examRequests.push(body);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        questions: Array.from({ length: body.count }, (_, i) => ({
          prompt: `AI sorusu ${i}`, options: ['A', 'B', 'C', 'D'], answerIndex: i === 0 ? 9 : 1, explanation: '',
        })),
      }),
    };
  };
  const fullBank = Object.keys(QUESTION_BANK).find((key) => QUESTION_BANK[key].length >= 5);
  const fromBank = await buildHybridExamQuestions(fullBank, [], 5);
  pass('topic with a full bank never calls the AI', examRequests.length === 0 && fromBank.length === 5 && fromBank.every((q) => q.source === 'ready'));
  const noBank = getAllTopics().find((topic) => !QUESTION_BANK[topic.id]);
  const mixed = await buildHybridExamQuestions(noBank.id, ['Eksik nokta'], 5);
  pass('topic without a bank asks the AI for that topic', examRequests[0]?.topicId === noBank.id && examRequests[0].count === 5 && examRequests[0].weakSubtopics[0] === 'Eksik nokta');
  pass('AI questions with a bad answer key are replaced by backups', mixed.length === 5 && mixed.filter((q) => q.source === 'ai').length === 4);
  const originalConsoleError = console.error;
  console.error = () => {};
  globalThis.fetch = async () => { throw new Error('offline'); };
  const offline = await buildHybridExamQuestions(noBank.id, [], 5);
  console.error = originalConsoleError;
  pass('quiz still has questions when the AI is offline', offline.length >= 3 && offline.every((q) => q.source === 'ready'));

  // Tahta: AI komutları temel şekillere açılır.
  const box = expandAiBoardCommand({ type: 'formula_box', lines: ['x² + y² = 1'] }, 800, 400);
  pass('formula box clears its background before drawing, not after', box[0].type === 'eraseRect' && box.at(-1).type === 'aiText');
  const arrow = expandAiBoardCommand({ type: 'arrow', from: [0, 0], to: [500, 1000] }, 800, 400)[0];
  pass('arrow accepts from/to and scales to the canvas', arrow.x2 === 400 && arrow.y2 === 400);
  const dark = expandAiBoardCommand({ type: 'text', x: 0, y: 0, text: 'a', color: '#1e293b' }, 800, 400, true)[0];
  pass('dark ink turns light on a dark board', dark.color === '#f8fafc');
  const inside = [[800, 260], [340, 260], [1200, 500]].every(([w, h]) =>
    expandAiBoardCommand({ type: 'unit_circle', angleDeg: 45 }, w, h)
      .filter((s) => s.type === 'circle')
      .every((s) => s.x - s.r >= 0 && s.x + s.r <= w && s.y - s.r >= 0 && s.y + s.r <= h));
  pass('unit circle fits the board at every size', inside);
  pass('formatted replies keep line breaks', formatLegacyLatexText('1. adım: $x^2$\n2. adım') === '1. adım: x²\n2. adım');
} finally {
  globalThis.fetch = originalFetch;
}

// 2) Senaryolar: her canlının ihtiyacını karşılayan veriyi tohumla → HEALTHY beklenir.
const scenarios = {
  'circadian-clownfish': () => {
    setRaw(STORAGE_KEYS.focusLog, Array.from({ length: 5 }, (_, i) => ({ t: now - i * DAY, minutes: 26 })));
  },
  'pomodoro-perch': () => {
    setRaw(STORAGE_KEYS.focusLog, [{ t: now - 30 * 60000, minutes: 25 }, { t: now, minutes: 25 }]);
  },
  'neuron-sardine': () => {
    setRaw(STORAGE_KEYS.reviews, { [topicOf('Matematik').id]: { dueDate: new Date(now + DAY).toISOString(), easinessFactor: 2.6, repetitions: 2, intervalDays: 2, lastReviewedAt: new Date(now - 1000).toISOString() } });
  },
  'activation-angel': () => {
    setRaw(STORAGE_KEYS.quizHistory, [{ topicId: topicOf('Biyoloji').id, timestamp: new Date().toISOString(), correct: 1, total: 2 }]);
  },
  'sync-rabbit': () => {
    setRaw(STORAGE_KEYS.feynmanLog, [{ t: now - DAY, score: 70 }, { t: now, score: 80 }]);
  },
  'hypoxic-diver': () => {
    setRaw(STORAGE_KEYS.focusLog, [{ t: now - 3600000, minutes: 50 }]);
  },
  'anomaly-bubble': () => {
    setRaw(STORAGE_KEYS.wrongBook, Array.from({ length: 3 }, (_, i) => ({ id: `w${i}`, firstAt: now - i * 1000, misses: 1 })));
  },
  'acoustic-parrotfish': () => {
    setRaw(STORAGE_KEYS.feynmanLog, [{ t: now - DAY, score: 60 }, { t: now, score: 65 }]);
  },
  'marathon-grouper': () => {
    setRaw(STORAGE_KEYS.streak, 3);
    setRaw(STORAGE_KEYS.streakLastDay, new Date().toISOString().slice(0, 10));
  },
  'acceleration-crane': () => {
    setRaw(STORAGE_KEYS.quizHistory, [{ topicId: topicOf('Fizik').id, timestamp: new Date().toISOString(), correct: 2, total: 3, timed: true }]);
  },
  'vector-lionfish': () => {
    const t = topicOf('Kimya');
    setRaw(STORAGE_KEYS.progress, { [t.id]: { total: 10, correct: 9 } });
  },
  'conceptual-moray': () => {
    setRaw(STORAGE_KEYS.progress, {
      [topicOf('Matematik').id]: { total: 5, correct: 3 },
      [topicOf('Tarih').id]: { total: 5, correct: 3 },
    });
  },
  'dialectic-ray': () => {
    setRaw(STORAGE_KEYS.quizHistory, [
      { topicId: topicOf('Kimya').id, timestamp: new Date().toISOString(), correct: 1, total: 2, socratic: true },
      { topicId: topicOf('Fizik').id, timestamp: new Date().toISOString(), correct: 1, total: 2, socratic: true },
    ]);
  },
  'epistemic-koi': () => {
    const t = topicOf('Geometri');
    setRaw(STORAGE_KEYS.progress, { [t.id]: { total: 10, correct: 10 } });
  },
  'metacognitive-jelly': () => {
    setRaw(STORAGE_KEYS.metacognition, [
      { subject: 'Matematik', isCorrect: true, confidence: 'high' },
      { subject: 'Fizik', isCorrect: true, confidence: 'high' },
    ]);
  },
  'strategic-leviathan': () => {
    setRaw(STORAGE_KEYS.streak, 14);
    setRaw(STORAGE_KEYS.streakLastDay, new Date().toISOString().slice(0, 10));
    const aq = getAquarium();
    aq.fish = [{ kind: { name: 'a', rarity: 'common', src: 'x' } }, { kind: { name: 'b', rarity: 'rare', src: 'x' } }];
    aq.corals = [{ kind: { name: 'c', rarity: 'epic', src: 'x' } }, { kind: { name: 'd', rarity: 'legendary', src: 'x' } }];
    saveAquarium(aq);
  },
  'consolidated-peak-fish': () => {
    setRaw(STORAGE_KEYS.quizHistory, [{ topicId: topicOf('Kimya').id, timestamp: new Date().toISOString(), correct: 9, total: 10 }]);
  },
  'calcified-substrate': () => {
    setRaw(STORAGE_KEYS.progress, {
      [topicOf('Matematik').id]: { total: 10, correct: 8 },
      [topicOf('Türkçe').id]: { total: 10, correct: 8 },
      [topicOf('Fizik').id]: { total: 10, correct: 8 },
    });
  },
  'circadian-polyp': () => {
    const tasks = getRaw(STORAGE_KEYS.tasks, {});
    tasks[todayKey] = [
      { id: 't1', title: 'a', status: 'done', time: '09:00' },
      { id: 't2', title: 'b', status: 'done', time: '10:00' },
      { id: 't3', title: 'c', status: 'todo', time: '11:00' },
    ];
    setRaw(STORAGE_KEYS.tasks, tasks);
  },
  'cellular-sponge': () => {
    const tasks = getRaw(STORAGE_KEYS.tasks, {});
    for (let i = 0; i < 5; i++) {
      const key = dayKeyOf(now - i * DAY);
      tasks[key] = [{ id: `s${i}`, title: 'x', status: 'todo', time: '09:00' }];
    }
    setRaw(STORAGE_KEYS.tasks, tasks);
  },
  'neural-anemone': () => {
    setRaw(STORAGE_KEYS.focusLog, [{ t: now - 1800000, minutes: 25 }]);
  },
  'synaptic-reef': () => {
    setRaw(STORAGE_KEYS.reviews, { [topicOf('Biyoloji').id]: { dueDate: new Date(now + DAY).toISOString(), easinessFactor: 2.6, repetitions: 2, intervalDays: 2, lastReviewedAt: new Date().toISOString() } });
  },
  'expressive-polyp': () => {
    setRaw(STORAGE_KEYS.feynmanLog, Array.from({ length: 8 }, (_, i) => ({ t: now - i * 3600000, score: 70 })));
  },
  'cognitive-reef': () => {
    setRaw(STORAGE_KEYS.progress, {
      [topicOf('Matematik').id]: { total: 5, correct: 3 },
      [topicOf('Tarih').id]: { total: 5, correct: 3 },
      [topicOf('Fizik').id]: { total: 5, correct: 3 },
    });
  },
  'bio-pearl-reef': () => {
    setRaw(STORAGE_KEYS.progress, {
      [topicOf('Matematik').id]: { total: 10, correct: 10 },
      [topicOf('Tarih').id]: { total: 10, correct: 10 },
      [topicOf('Kimya').id]: { total: 10, correct: 10 },
    });
  },
  'cognitive-peak-crown': () => {
    const tasks = getRaw(STORAGE_KEYS.tasks, {});
    for (let i = 0; i < 21; i++) {
      const key = dayKeyOf(now - i * DAY);
      tasks[key] = [
        { id: `c${i}a`, title: 'x', status: 'done', time: '09:00' },
        { id: `c${i}b`, title: 'y', status: 'done', time: '10:00' },
      ];
    }
    setRaw(STORAGE_KEYS.tasks, tasks);
  },
};

// 3) Fresh data: her canlı değerlenmeli ve sağlık 0-100 arasında olmalı
for (const c of CREATURE_STATE_MACHINES) {
  const info = getCreatureHealthInfo(c);
  pass(`fresh:${c.id} health aralıkta`, info.health >= 0 && info.health <= 100, `health=${info.health}`);
}

// 4) Senaryo testi: karşılanan ihtiyaç → HEALTHY
for (const c of CREATURE_STATE_MACHINES) {
  const seed = scenarios[c.id];
  if (!seed) { fails.push(`senaryo yok:${c.id}`); console.log(`FAIL senaryo yok: ${c.id}`); continue; }
  try {
    seed();
    const info = getCreatureHealthInfo(c);
    pass(`satisfy:${c.id}`, info.state === 'HEALTHY', `→ ${info.state} health=${info.health} (${info.currentText} / ${info.targetText})`);
  } catch (err) {
    fails.push(`satisfy:${c.id}`);
    console.log(`FAIL satisfy:${c.id} hata:`, err.message);
  }
}

// 5) Streak zinciri testi
store.delete(STORAGE_KEYS.streak); store.delete(STORAGE_KEYS.streakLastDay);
bumpDailyStreak();
pass('streak ilk gün', getRaw(STORAGE_KEYS.streak, 0) === 1, `streak=${getRaw(STORAGE_KEYS.streak, 0)}`);
// Aynı gün tekrar bump artırmamalı
bumpDailyStreak();
pass('streak aynı gün tekrar', getRaw(STORAGE_KEYS.streak, 0) === 1);
// Dünkü kayıtla bump → +1
setRaw(STORAGE_KEYS.streakLastDay, new Date(now - DAY).toISOString().slice(0, 10));
bumpDailyStreak();
pass('streak art arda +1', getRaw(STORAGE_KEYS.streak, 0) === 2, `streak=${getRaw(STORAGE_KEYS.streak, 0)}`);

// 6) getMetricValue has-range smoke test (tüm anahtarlar için)
const metricKeys = CREATURE_STATE_MACHINES.map((c) => c.target_metric);
let metricFail = false;
for (const key of metricKeys) {
  try {
    const v = getMetricValue(key);
    if (!v || typeof v !== 'object') { metricFail = true; console.log('FAIL metric boş:', key); }
  } catch (err) {
    metricFail = true;
    console.log('FAIL metric hata:', key, err.message);
  }
}
pass('getMetricValue tüm anahtarlar çalışıyor', !metricFail);

// 7) Özet
console.log('\n=== ÖZET ===');
if (fails.length === 0) {
  console.log('TÜM TESTLER GEÇTİ ✔');
} else {
  console.log(`HATALI: ${fails.length}`);
  fails.forEach((f) => console.log(' - ' + f));
  process.exitCode = 1;
}
