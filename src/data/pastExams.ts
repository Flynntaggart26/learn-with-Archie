// Köprü modülü: çıkmış soru verisini tek kaynaktan (kök JS modülleri) tipli
// olarak React tarafına açar. İlk tüketici: madde 3'teki quiz akışı portu.
import { CIKMIS_AYT, CIKMIS_AYT_DERSLER } from '../../cikmis-ayt-data.js';
import { CIKMIS_TYT, CIKMIS_TYT_DERSLER } from '../../cikmis-tyt-data.js';
import type { ExamLevel, PastExamPool, PastExamSubjectMeta } from '../types';

export interface PastExamSource {
  pool: PastExamPool;
  subjects: PastExamSubjectMeta[];
}

const sources: Record<ExamLevel, PastExamSource> = {
  TYT: { pool: CIKMIS_TYT, subjects: CIKMIS_TYT_DERSLER },
  AYT: { pool: CIKMIS_AYT, subjects: CIKMIS_AYT_DERSLER },
};

export function getPastExamSource(level: ExamLevel): PastExamSource {
  return sources[level];
}

export function countPastExamQuestions(level: ExamLevel): number {
  return Object.values(sources[level].pool).reduce((total, list) => total + list.length, 0);
}

export { CIKMIS_AYT, CIKMIS_AYT_DERSLER, CIKMIS_TYT, CIKMIS_TYT_DERSLER };
