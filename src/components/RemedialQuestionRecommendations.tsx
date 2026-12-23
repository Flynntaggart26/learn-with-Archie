import type { ReactElement } from 'react';
import type { RemedialQuestion } from '../data/questionBank';

interface RemedialQuestionRecommendationsProps {
  questions: RemedialQuestion[];
}

export function RemedialQuestionRecommendations({
  questions,
}: RemedialQuestionRecommendationsProps): ReactElement | null {
  if (questions.length === 0) return null;

  return (
    <section
      aria-live="polite"
      style={{
        marginTop: '12px',
        padding: '12px',
        border: '1px solid var(--card-border, #cbd5e1)',
        borderRadius: '12px',
        background: 'var(--card-bg, #ffffff)',
      }}
    >
      <strong style={{ color: 'var(--primary, #0b132b)', fontSize: '13px' }}>
        Ek pratik önerileri
      </strong>
      <ol style={{ display: 'grid', gap: '12px', margin: '10px 0 0', paddingLeft: '22px' }}>
        {questions.map((question, index) => (
          <li key={`${question.source}-${index}`}>
            <span style={{ color: 'var(--text-muted, #64748b)', fontSize: '10px' }}>
              {question.source === 'detector' ? 'Yeni benzer soru' : 'Konu soru bankası'}
            </span>
            <p style={{ margin: '3px 0 6px', color: 'var(--primary, #0b132b)', fontSize: '12px' }}>
              {question.question}
            </p>
            <ul style={{ display: 'grid', gap: '3px', margin: 0, paddingLeft: '18px' }}>
              {question.options.map((option, optionIndex) => (
                <li key={`${optionIndex}-${option}`} style={{ color: 'var(--text-secondary, #334155)', fontSize: '11px' }}>
                  {String.fromCharCode(65 + optionIndex)}. {option}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}
