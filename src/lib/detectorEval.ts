import { getAiAuthorizationHeader } from './supabase';

export type DetectorStatus = 'missing' | 'neutral' | 'correct';

export interface DetectorSimilarQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  socraticHint: string;
}

export interface DetectorEvaluation {
  score: number;
  status: DetectorStatus;
  isCorrect: boolean;
  misconception: string | null;
  similarQuestion: DetectorSimilarQuestion | null;
}

export interface DetectorEvaluationRequest {
  topicId: string;
  topicName: string;
  subject: string;
  level: string;
  subtopicTitle?: string;
  questionContext: string;
  studentAnswer: string;
  expectedAnswer?: string;
  explanation?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseEvaluation(value: unknown): DetectorEvaluation {
  if (
    !isRecord(value) ||
    typeof value.score !== 'number' ||
    !Number.isInteger(value.score) ||
    value.score < 0 ||
    value.score > 100 ||
    (value.misconception !== null && typeof value.misconception !== 'string')
  ) {
    throw new Error('Detector returned an invalid evaluation.');
  }

  const expectedStatus: DetectorStatus =
    value.score >= 70 ? 'correct' : value.score >= 40 ? 'neutral' : 'missing';
  if (
    value.status !== expectedStatus ||
    value.isCorrect !== (expectedStatus === 'correct')
  ) {
    throw new Error('Detector returned inconsistent score bands.');
  }

  let similarQuestion: DetectorSimilarQuestion | null = null;
  if (expectedStatus !== 'correct' && value.similarQuestion !== null) {
    const candidate = value.similarQuestion;
    if (
      !isRecord(candidate) ||
      typeof candidate.question !== 'string' ||
      !candidate.question.trim() ||
      !Array.isArray(candidate.options) ||
      candidate.options.length < 2 ||
      candidate.options.length > 5 ||
      !candidate.options.every(
        (option): option is string => typeof option === 'string' && Boolean(option.trim()),
      ) ||
      typeof candidate.correctIndex !== 'number' ||
      !Number.isInteger(candidate.correctIndex) ||
      candidate.correctIndex < 0 ||
      candidate.correctIndex >= candidate.options.length ||
      typeof candidate.explanation !== 'string' ||
      typeof candidate.socraticHint !== 'string'
    ) {
      throw new Error('Detector returned an invalid remedial question.');
    }
    similarQuestion = {
      question: candidate.question,
      options: candidate.options,
      correctIndex: candidate.correctIndex,
      explanation: candidate.explanation,
      socraticHint: candidate.socraticHint,
    };
  }

  if (expectedStatus === 'correct' && value.similarQuestion !== null) {
    throw new Error('Correct detector results cannot contain remedial questions.');
  }

  return {
    score: value.score,
    status: expectedStatus,
    isCorrect: expectedStatus === 'correct',
    misconception: value.misconception,
    similarQuestion,
  };
}

export async function requestDetectorEvaluation(
  input: DetectorEvaluationRequest,
): Promise<DetectorEvaluation> {
  const response = await fetch('/api/debug-thinking', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(await getAiAuthorizationHeader()),
    },
    body: JSON.stringify({ ...input, mode: 'detector_eval' }),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null) as
      | { error?: unknown; code?: unknown }
      | null;
    const code = typeof details?.code === 'string' ? details.code : `HTTP_${response.status}`;
    const message = typeof details?.error === 'string' ? details.error : response.statusText;
    throw new Error(`${code}: ${message || 'Detector evaluation failed.'}`);
  }
  return parseEvaluation(await response.json());
}
