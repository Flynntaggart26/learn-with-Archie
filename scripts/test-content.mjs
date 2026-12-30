/**
 * Content bank validation suite:
 * 1. src/data/questionBank.ts — every question must have exactly 5 non-empty
 *    options, a valid correctIndex, and non-empty question/explanation/hint.
 *    getBankQuestions() must return well-formed items for every subject.
 * 2. src/data/topicContent.ts + curriculum.ts — every curriculum node must
 *    resolve to content with sections, keyPoints and commonMistakes; curated
 *    coverage count is reported (scaffold fallback has empty keywords).
 */

import assert from 'node:assert/strict';
import { createServer } from 'vite';

const localStore = new Map();
globalThis.localStorage = {
  getItem: (key) => localStore.get(key) ?? null,
  setItem: (key, value) => localStore.set(key, String(value)),
  removeItem: (key) => localStore.delete(key),
};

let viteServer;
let failures = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    results.push(`FAIL ${name}: ${err.message}`);
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

const SUBJECTS = [
  'Matematik', 'Geometri', 'Fizik', 'Kimya', 'Biyoloji',
  'Edebiyat', 'Tarih', 'Coğrafya', 'Felsefe', 'Din',
];

try {
  viteServer = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  const qbMod = await viteServer.ssrLoadModule('/src/data/questionBank.ts');
  const tcMod = await viteServer.ssrLoadModule('/src/data/topicContent.ts');
  const curMod = await viteServer.ssrLoadModule('/src/data/curriculum.ts');
  const studyStoreMod = await viteServer.ssrLoadModule('/src/lib/studyStore.ts');

  const { questionBank, getBankQuestions, getRemedialQuestions } = qbMod;
  const { getTopicContent } = tcMod;
  const { curriculumNodes, getTopicById, getParentTopic } = curMod;
  const {
    beginDetectorAssessment,
    getMasteryDisplayPercent,
    getLatestDetectorProgress,
    getLatestDetectorScore,
    recordDetectorEvaluation,
    recordDetectorScore,
  } = studyStoreMod;

  await test('questionBank is a non-empty array', async () => {
    assert.ok(Array.isArray(questionBank), 'questionBank must be an array');
    assert.ok(questionBank.length >= 400, `expected >=400 questions, got ${questionBank.length}`);
  });

  await test('every question has 5 non-empty options and valid correctIndex', async () => {
    const bad = [];
    questionBank.forEach((q, i) => {
      if (!Array.isArray(q.options) || q.options.length !== 5) bad.push(`#${i} options!=5`);
      else if (q.options.some((o) => typeof o !== 'string' || o.trim().length === 0)) bad.push(`#${i} empty option`);
      if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 4) bad.push(`#${i} bad correctIndex`);
      if (typeof q.question !== 'string' || q.question.trim().length < 10) bad.push(`#${i} short question`);
      if (typeof q.explanation !== 'string' || q.explanation.trim().length < 5) bad.push(`#${i} no explanation`);
      if (typeof q.socraticHint !== 'string' || q.socraticHint.trim().length < 5) bad.push(`#${i} no hint`);
      if (typeof q.subject !== 'string' || !q.subject.trim()) bad.push(`#${i} no subject`);
      if (!Array.isArray(q.keywords) || q.keywords.length === 0) bad.push(`#${i} no keywords`);
    });
    assert.equal(bad.length, 0, `invalid questions:\n${bad.slice(0, 15).join('\n')}`);
  });

  await test('no duplicate questions (same subject+question text)', async () => {
    const seen = new Map();
    const dups = [];
    questionBank.forEach((q, i) => {
      const key = `${q.subject}::${q.question.trim().toLowerCase()}`;
      if (seen.has(key)) dups.push(`#${i} dup of #${seen.get(key)}`);
      else seen.set(key, i);
    });
    assert.equal(dups.length, 0, `duplicates:\n${dups.slice(0, 10).join('\n')}`);
  });

  await test('every subject has question coverage (>=15)', async () => {
    for (const subj of SUBJECTS) {
      const n = questionBank.filter((q) => q.subject === subj).length;
      assert.ok(n >= 15, `${subj}: only ${n} questions`);
    }
  });

  await test('getBankQuestions returns valid quiz items per subject', async () => {
    for (const subj of SUBJECTS) {
      const items = getBankQuestions(subj, 'genel tekrar', 5);
      assert.ok(items.length > 0, `${subj}: no questions returned`);
      for (const it of items) {
        assert.equal(it.options.length, 5, `${subj}: item without 5 options`);
        assert.ok(it.correctIndex >= 0 && it.correctIndex < 5);
        assert.ok(it.question && it.explanation);
      }
    }
  });

  await test('remedial recommendations include topic-matched bank items and the generated question', async () => {
    const similarQuestion = {
      question: 'Yeni türev sorusu',
      options: ['A', 'B', 'C', 'D', 'E'],
      correctIndex: 1,
      explanation: 'Açıklama',
      socraticHint: 'İpucu',
    };
    const recommendations = getRemedialQuestions('ayt-mat-turev', similarQuestion);
    assert.ok(recommendations.length > 1, 'expected a matched bank question and generated question');
    assert.ok(recommendations.slice(0, -1).every((item) => item.source === 'question-bank'));
    assert.equal(recommendations.at(-1).source, 'detector');
    assert.equal(recommendations.at(-1).question, similarQuestion.question);
  });

  await test('latest detector score overrides mastery display and rejects stale results', async () => {
    recordDetectorScore('ayt-mat-turev', 39);
    assert.equal(getLatestDetectorScore('ayt-mat-turev'), 39);
    assert.equal(getMasteryDisplayPercent('ayt-mat-turev'), 39);

    recordDetectorScore('ayt-mat-turev', 70);
    assert.equal(getMasteryDisplayPercent('ayt-mat-turev'), 70);
    const stale = beginDetectorAssessment('ayt-mat-turev');
    const latest = beginDetectorAssessment('ayt-mat-turev');
    assert.equal(recordDetectorScore('ayt-mat-turev', 20, stale), false);
    assert.equal(recordDetectorScore('ayt-mat-turev', 45, latest), true);
    assert.equal(getMasteryDisplayPercent('ayt-mat-turev'), 45);
  });

  await test('Ses Bilgisi topic and subtopic IDs resolve to roadmap curriculum nodes', async () => {
    const main = getTopicById('tyt-turk-ses-bilgisi');
    assert.equal(main?.name, 'Ses Bilgisi');
    const subtopics = [
      'tyt-turk-ses-bilgisi-unlu-olaylari-(dusme-daralma-tureme)',
      'tyt-turk-ses-bilgisi-unsuz-olaylari-(benzesme-yumusama-dusme-tureme)',
    ];
    for (const id of subtopics) {
      const subtopic = getTopicById(id);
      assert.ok(subtopic, `${id} must resolve`);
      assert.equal(getParentTopic(id)?.id, main?.id);
    }
  });

  await test('detector evaluation persists score, status, correctness and misconception', async () => {
    const ticket = beginDetectorAssessment('ayt-mat-turev');
    assert.equal(recordDetectorEvaluation('ayt-mat-turev', {
      score: 55,
      status: 'neutral',
      isCorrect: false,
      misconception: 'Eğim ile fonksiyon değerini karıştırıyor.',
    }, ticket), true);
    assert.deepEqual(getLatestDetectorProgress('ayt-mat-turev'), {
      score: 55,
      status: 'neutral',
      isCorrect: false,
      misconception: 'Eğim ile fonksiyon değerini karıştırıyor.',
    });
    assert.equal(getLatestDetectorScore('ayt-mat-turev'), 55);
  });

  await test('board drawing commands expand to finite shapes inside the canvas', async () => {
    const { appendDrawingCommands, expandDrawingCommand } =
      await viteServer.ssrLoadModule('/src/lib/boardCommands.ts');
    const commands = [
      { type: 'text', text: 'f(x)', x: 80, y: 120 },
      { type: 'arrow', x1: 0, y1: 0, x2: 1000, y2: 1000 },
      { type: 'line', x1: 10, y1: 10, x2: 20, y2: 20 },
      { type: 'rect', x: 1, y: 1, width: 10, height: 10 },
      { type: 'highlight', x: 1, y: 1, width: 10, height: 10 },
      { type: 'circle', x: 500, y: 500, radius: 100 },
      { type: 'erase', x: 0, y: 0, w: 100, h: 100 },
      { type: 'unit_circle', angleDeg: 210, label: 'r = 1' },
      { type: 'coordinate_plane' },
      { type: 'formula_box', lines: ['x² + y² = 1'] },
    ];
    for (const command of commands) {
      const shapes = expandDrawingCommand(command, 640, 260);
      assert.ok(shapes.length > 0, `${command.type} draws nothing`);
      for (const value of shapes.flatMap((shape) => Object.values(shape))) {
        if (typeof value === 'number') assert.ok(Number.isFinite(value), `${command.type} produced ${value}`);
      }
    }
    assert.deepEqual(expandDrawingCommand({ type: 'unknown' }, 640, 260), []);
    const box = expandDrawingCommand(commands.at(-1), 640, 260);
    assert.equal(box[0].kind, 'erase');
    assert.deepEqual(
      appendDrawingCommands(commands.slice(0, 2), [{ type: 'clear' }, commands[5]]),
      [commands[5]],
    );
  });

  await test('every curriculum node resolves to structured content', async () => {
    // curriculumNodes holds top-level topics; subtopics nest inside them.
    const allNodes = [];
    const walk = (n) => {
      allNodes.push(n);
      (n.subtopics ?? []).forEach(walk);
    };
    curriculumNodes.forEach(walk);
    assert.ok(allNodes.length > 500, `expected >500 nodes, got ${allNodes.length}`);
    let curated = 0;
    const bad = [];
    for (const node of allNodes) {
      const content = getTopicContent(node);
      assert.ok(content, `null content for ${node.id}`);
      if (!content.title || content.title.trim().length === 0) bad.push(`${node.id}: empty title`);
      if (!Array.isArray(content.sections) || content.sections.length < 3) bad.push(`${node.id}: <3 sections`);
      else {
        for (const s of content.sections) {
          if (!s.heading || !s.body || s.body.trim().length < 40) bad.push(`${node.id}: thin section "${s.heading}"`);
        }
      }
      if (!Array.isArray(content.keyPoints) || content.keyPoints.length === 0) bad.push(`${node.id}: no keyPoints`);
      if (!Array.isArray(content.commonMistakes) || content.commonMistakes.length === 0) bad.push(`${node.id}: no commonMistakes`);
      if (content.keywords.length > 0) curated++;
    }
    assert.equal(bad.length, 0, `content issues:\n${bad.slice(0, 15).join('\n')}`);
    console.log(`    (${curated}/${allNodes.length} nodes matched to curated entries, rest scaffolded)`);
    assert.ok(curated >= 200, `expected >=200 curated entries, got ${curated}`);
  });
} finally {
  if (viteServer) await viteServer.close();
}

console.log(`\n${results.filter((r) => r.startsWith('PASS')).length}/${results.length} content tests passed`);
if (failures > 0) {
  console.error(`${failures} test(s) FAILED`);
  process.exit(1);
}
