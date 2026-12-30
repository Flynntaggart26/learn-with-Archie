import { createInitialCard, reviewCard } from './sm2Engine';
import { detectorScoreToMasteryProbability, estimateMasteryFromHistory } from './bktEngine';
import { emitStatsUpdated } from './plannerStore';
import { rechargeAiEnergy } from './aiRouter';
import type { Sm2Card, Sm2ReviewResult } from '../types';

/**
 * studyStore.ts
 * LocalStorage-backed persistence for SM-2 review cards, per-topic mastery
 * accuracy history, and quiz attempts. This keeps the study scheduler and
 * mastery matrix working offline-first without needing Supabase.
 */

const REVIEWS_KEY = 'archie.sm2.reviews';
const HISTORY_KEY = 'archie.mastery.history';
const ATTEMPTS_KEY = 'archie.quiz.attempts';
const DETECTOR_SCORES_KEY = 'archie.mastery.detector-scores';
const DETECTOR_PROGRESS_KEY = 'archie.mastery.detector-progress';

export interface AttemptRecord {
  topicId: string;
  timestamp: string;
  correct: boolean;
  accuracy: number;
}

export interface TopicAccuracy {
  total: number;
  correct: number;
  accuracySum: number;
}

type ReviewMap = Record<string, Sm2Card>;
type AccuracyMap = Record<string, TopicAccuracy>;
type DetectorScoreMap = Record<string, number>;
export type DetectorProgressStatus = 'missing' | 'neutral' | 'correct';

export interface DetectorProgressRecord {
  score: number;
  status: DetectorProgressStatus;
  isCorrect: boolean;
  misconception: string | null;
}

type DetectorProgressMap = Record<string, DetectorProgressRecord>;

let detectorRequestSequence = 0;
const latestDetectorRequests = new Map<string, number>();

export interface DetectorAssessmentTicket {
  topicId: string;
  sequence: number;
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return fallback;
    }
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota / availability errors
  }
}

export function getReview(topicId: string): Sm2Card | null {
  const reviews = readJSON<ReviewMap>(REVIEWS_KEY, {});
  return reviews[topicId] ?? null;
}

export function getAllReviews(): Sm2Card[] {
  const reviews = readJSON<ReviewMap>(REVIEWS_KEY, {});
  return Object.values(reviews);
}

export function getAccuracy(topicId: string): TopicAccuracy | null {
  const accuracies = readJSON<AccuracyMap>(HISTORY_KEY, {});
  return accuracies[topicId] ?? null;
}

export function getAllAccuracies(): AccuracyMap {
  return readJSON<AccuracyMap>(HISTORY_KEY, {});
}

export function getAttempts(): AttemptRecord[] {
  return readJSON<AttemptRecord[]>(ATTEMPTS_KEY, []);
}

export function getLatestDetectorScore(topicId: string): number | null {
  const progress = readJSON<DetectorProgressMap>(DETECTOR_PROGRESS_KEY, {});
  const progressScore = progress[topicId]?.score;
  if (typeof progressScore === 'number' && Number.isFinite(progressScore)) {
    return progressScore;
  }
  const scores = readJSON<DetectorScoreMap>(DETECTOR_SCORES_KEY, {});
  const score = scores[topicId];
  return typeof score === 'number' && Number.isFinite(score) ? score : null;
}

export function getLatestDetectorProgress(topicId: string): DetectorProgressRecord | null {
  const progress = readJSON<DetectorProgressMap>(DETECTOR_PROGRESS_KEY, {});
  const record = progress[topicId];
  if (
    !record ||
    !Number.isFinite(record.score) ||
    record.score < 0 ||
    record.score > 100 ||
    !['missing', 'neutral', 'correct'].includes(record.status) ||
    typeof record.isCorrect !== 'boolean' ||
    (record.misconception !== null && typeof record.misconception !== 'string')
  ) {
    return null;
  }
  return record;
}

export function beginDetectorAssessment(topicId: string): DetectorAssessmentTicket {
  if (!topicId.trim()) {
    throw new Error('A valid topicId is required.');
  }
  const sequence = ++detectorRequestSequence;
  latestDetectorRequests.set(topicId, sequence);
  return { topicId, sequence };
}

export function recordDetectorScore(
  topicId: string,
  score: number,
  ticket?: DetectorAssessmentTicket,
): boolean {
  if (!topicId.trim() || !Number.isFinite(score)) {
    throw new Error('A valid topicId and detector score are required.');
  }
  if (
    ticket &&
    (
      ticket.topicId !== topicId ||
      latestDetectorRequests.get(topicId) !== ticket.sequence
    )
  ) {
    return false;
  }
  const scores = readJSON<DetectorScoreMap>(DETECTOR_SCORES_KEY, {});
  scores[topicId] = Math.round(Math.min(100, Math.max(0, score)));
  writeJSON(DETECTOR_SCORES_KEY, scores);
  emitStatsUpdated();
  return true;
}

export function recordDetectorEvaluation(
  topicId: string,
  evaluation: DetectorProgressRecord,
  ticket?: DetectorAssessmentTicket,
): boolean {
  if (
    !topicId.trim() ||
    !Number.isFinite(evaluation.score) ||
    evaluation.score < 0 ||
    evaluation.score > 100 ||
    !['missing', 'neutral', 'correct'].includes(evaluation.status) ||
    typeof evaluation.isCorrect !== 'boolean' ||
    (evaluation.misconception !== null && typeof evaluation.misconception !== 'string')
  ) {
    throw new Error('A valid detector evaluation is required.');
  }
  if (
    ticket &&
    (
      ticket.topicId !== topicId ||
      latestDetectorRequests.get(topicId) !== ticket.sequence
    )
  ) {
    return false;
  }
  const score = Math.round(evaluation.score);
  const progress = readJSON<DetectorProgressMap>(DETECTOR_PROGRESS_KEY, {});
  progress[topicId] = {
    ...evaluation,
    score,
  };
  writeJSON(DETECTOR_PROGRESS_KEY, progress);

  const scores = readJSON<DetectorScoreMap>(DETECTOR_SCORES_KEY, {});
  scores[topicId] = score;
  writeJSON(DETECTOR_SCORES_KEY, scores);
  emitStatsUpdated();
  return true;
}

/**
 * Best-effort background sync to the IndexedDB outbox (flushed to Supabase
 * when online). Never throws and never blocks the localStorage source of
 * truth, so themes, pages, images and animations keep working offline.
 */
function queueSyncInBackground(
  type: 'attempt' | 'mastery' | 'sm2',
  payload: unknown,
): void {
  try {
    void import('./syncQueue')
      .then((mod) =>
        mod.enqueueMutation(
          type,
          payload as Parameters<typeof mod.enqueueMutation>[1],
        ),
      )
      .catch(() => {
        // ignore: local data is already safely persisted above
      });
  } catch {
    // ignore synchronous import errors (e.g. non-browser env)
  }
}

/**
 * Records a quiz attempt for a topic, persisting it and updating the
 * cumulative accuracy used by the mastery matrix.
 */
export function recordAttempt(topicId: string, correct: boolean, accuracy: number): void {
  const masteryBefore = getMasteryProbability(topicId);
  const timestamp = new Date().toISOString();

  const attempts = getAttempts();
  attempts.push({
    topicId,
    timestamp,
    correct,
    accuracy,
  });
  writeJSON(ATTEMPTS_KEY, attempts);

  const accuracies = readJSON<AccuracyMap>(HISTORY_KEY, {});
  const current = accuracies[topicId] ?? { total: 0, correct: 0, accuracySum: 0 };
  current.total += 1;
  if (correct) {
    current.correct += 1;
  }
  current.accuracySum += accuracy;
  accuracies[topicId] = current;
  writeJSON(HISTORY_KEY, accuracies);
  emitStatsUpdated();

  const masteryAfter = getMasteryProbability(topicId);
  queueSyncInBackground('attempt', {
    topicId,
    timestamp,
    correct,
    accuracy,
    masteryBefore,
    masteryAfter,
  });
  queueSyncInBackground('mastery', {
    topicId,
    probability: masteryAfter,
    lastUpdated: timestamp,
    attempts: current.total,
  });
}

/**
 * Applies the SM-2 algorithm for a topic given a quality rating q in [0, 5].
 * Creates a fresh card if none exists yet, stores the updated card, and
 * returns the review result (including the exact next review date).
 */
export function recordReview(topicId: string, quality: number): Sm2ReviewResult {
  const existing = getReview(topicId);
  const card = existing ?? createInitialCard(topicId);
  const result = reviewCard(card, quality);

  const reviews = readJSON<ReviewMap>(REVIEWS_KEY, {});
  reviews[topicId] = result.card;
  writeJSON(REVIEWS_KEY, reviews);
  rechargeAiEnergy(3);
  emitStatsUpdated();

  queueSyncInBackground('sm2', result.card);

  return result;
}

/**
 * Maps a quiz accuracy percentage (0-100) to an SM-2 quality rating q in [0, 5].
 * 0% -> 0, 100% -> 5 (rounded to nearest integer).
 */
export function accuracyToQuality(accuracyPercent: number): number {
  const clamped = Math.min(100, Math.max(0, accuracyPercent));
  return Math.round((clamped / 100) * 5);
}

/**
 * Returns the overall mastery probability (0-1) for a topic using the BKT
 * engine, estimated from its cumulative accuracy history.
 */
export function getMasteryProbability(topicId: string): number {
  const accuracy = getAccuracy(topicId);
  if (!accuracy || accuracy.total === 0) {
    return 0.2;
  }
  const avgAccuracy = accuracy.accuracySum > 0
    ? accuracy.accuracySum / accuracy.total
    : (accuracy.correct / accuracy.total) * 100;
  const estimatedCorrect = Math.round((avgAccuracy / 100) * accuracy.total);
  return estimateMasteryFromHistory(estimatedCorrect, accuracy.total);
}

/**
 * Computes a display percentage (0-100) for a topic: blends the raw accuracy
 * with the BKT probability so the matrix reflects both correctness and model
 * confidence.
 */
export function getMasteryDisplayPercent(topicId: string): number {
  const detectorScore = getLatestDetectorScore(topicId);
  if (detectorScore !== null) {
    return Math.round(detectorScoreToMasteryProbability(detectorScore) * 100);
  }

  const accuracy = getAccuracy(topicId);
  if (!accuracy || accuracy.total === 0) {
    return 0;
  }

  const rawAccuracy = accuracy.accuracySum > 0
    ? accuracy.accuracySum / accuracy.total
    : (accuracy.correct / accuracy.total) * 100;
  const bktPercent = getMasteryProbability(topicId) * 100;
  return Math.round(rawAccuracy * 0.6 + bktPercent * 0.4);
}

export function getMasteryLabel(percent: number): string {
  if (percent >= 70) {
    return 'Güçlü';
  }
  if (percent >= 40) {
    return 'Gelişiyor';
  }
  if (percent > 0) {
    return 'Zayıf';
  }
  return 'Çözülmedi';
}

export function masteryColor(percent: number): string {
  if (percent >= 70) {
    return '#4ade80';
  }
  if (percent >= 40) {
    return '#ffc800';
  }
  return '#ff5864';
}

export function formatReviewDate(iso: string): string {
  return new Date(iso).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}
