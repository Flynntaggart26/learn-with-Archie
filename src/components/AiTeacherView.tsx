import { useState, useRef, useEffect, useMemo, type ReactElement } from 'react';
import {
  getSubjectsByLevel,
  getTopLevelTopics,
  getSubtopics,
  getTopicById,
  getParentTopic,
} from '../data/curriculum';
import type { ExamLevel, SubjectCategory } from '../types';
import {
  buildStudentTelemetry,
  consumeAiEnergy,
  getAiEnergy,
  getCachedAiResponse,
  normalizeCacheKey,
  setCachedAiResponse,
} from '../lib/aiRouter';
import {
  analyzeFeynmanExplanation,
  awardFeynmanOysters,
  getOysters,
  getSocraticMode,
  recordSocraticInteraction,
  setSocraticMode,
  SOCRATIC_MODES,
  type SocraticModeKey,
} from '../lib/feynmanEngine';
import {
  consumePendingTeacherQuestion,
  fragileLabel,
  getWrongBook,
  peekPendingTeacherQuestion,
  type WrongBookEntry,
} from '../lib/wrongBookStore';
import { addToSemanticCache, findSemanticCacheHit } from '../lib/semanticCache';
import { ArchieMascot } from './ArchieMascot';
import { Whiteboard, type WhiteboardHandle } from './Whiteboard';
import type { DrawingCommand } from '../lib/boardCommands';
import { getAiAuthorizationHeader } from '../lib/supabase';
import { getTierLimits } from '../lib/userTier';
import { getRemedialQuestions, type RemedialQuestion } from '../data/questionBank';
import {
  requestDetectorEvaluation,
  type DetectorStatus,
} from '../lib/detectorEval';
import { beginDetectorAssessment, recordDetectorEvaluation } from '../lib/studyStore';
import { RemedialQuestionRecommendations } from './RemedialQuestionRecommendations';

type TeacherMode = 'socratic_tutor' | 'feynman_student';

interface ChatMessage {
  id: string;
  sender: 'user' | 'archie';
  text: string;
  timestamp: string;
  feynmanScore?: number;
  oystersEarned?: number;
  cached?: boolean;
  detectorPending?: boolean;
  detectorScore?: number;
  detectorStatus?: DetectorStatus;
  detectorMisconception?: string | null;
  detectorError?: boolean;
  detectorErrorMessage?: string;
  detectorRecommendations?: RemedialQuestion[];
  boardImageDataUrl?: string;
}

interface AiTeacherViewProps {
  initialImageDataUrl?: string;
  initialPrompt?: string;
  onConsumeInitialImage?: () => void;
}

const SUGGESTION_CHIPS = [
  'Üslü sayıları açıkla',
  'Newton kanunları nelerdir?',
  'Mol kavramını özetle',
  'Hücre bölünmesi farkları',
  'Paragrafta ana düşünce nasıl bulunur?',
  'Türev nedir, günlük hayattan örnek ver',
];

function formatCurrentTime(): string {
  return new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

function buildWrongBookCoachingPair(entry: WrongBookEntry): [ChatMessage, ChatMessage] {
  const chosenLabel = entry.chosenText || 'Belirtilmedi';
  const userPrompt = `📕 [Yanlış Soru Defteri] "${entry.topicTitle}" sorusu:\n"${entry.q}"\nBenim işaretlediğim şık: "${chosenLabel}"\nBu soruda nerede hata yaptığımı Sokratik sorularla adım adım bulmama yardım eder misin?`;

  const coachingHint = entry.explain
    ? `Harika bir soru seçtin! "${chosenLabel}" şıkkına giderken muhtemelen bir ara adımı atladık. İpucu olarak şunu düşün: ${entry.explain} Şimdi sorudaki verilenleri bu ilkeyle tekrar birleştirirsek ilk adımda ne yazmalıyız?`
    : `Bu soruyu birlikte çözelim! "${chosenLabel}" şıkkını seçerken hangi varsayımdan yola çıktın? Sorudaki temel kuralı ve verilenleri adım adım kontrol ettiğinde hangi ara adımda farklı bir sonuca ulaşıyorsun?`;

  const ts = formatCurrentTime();
  return [
    {
      id: `wb_u_${entry.id}`,
      sender: 'user',
      text: userPrompt,
      timestamp: ts,
    },
    {
      id: `wb_a_${entry.id}`,
      sender: 'archie',
      text: coachingHint,
      timestamp: ts,
      cached: true,
    },
  ];
}

export function AiTeacherView({
  initialImageDataUrl,
  initialPrompt,
  onConsumeInitialImage,
}: AiTeacherViewProps): ReactElement {
  const [initialPending] = useState<WrongBookEntry | null>(() => peekPendingTeacherQuestion());
  const initialParentTopic = initialPending
    ? getParentTopic(initialPending.topicId) || getTopicById(initialPending.topicId)
    : undefined;

  const [level, setLevel] = useState<ExamLevel>(() => initialParentTopic?.level ?? 'TYT');
  const [subject, setSubject] = useState<SubjectCategory>(
    () => initialParentTopic?.subject ?? 'Matematik'
  );
  const [selectedTopicId, setSelectedTopicId] = useState<string>(
    () => initialParentTopic?.id ?? 'tyt-mat-temel-kavramlar'
  );
  const [selectedSubtopicId, setSelectedSubtopicId] = useState<string>('');
  const [teacherMode, setTeacherMode] = useState<TeacherMode>('socratic_tutor');
  const [socraticModeKey, setSocraticModeKey] = useState<SocraticModeKey>(() => getSocraticMode());
  const [oysters, setOysters] = useState<number>(() => getOysters());
  const [aiEnergy, setAiEnergy] = useState<number>(() => getAiEnergy());
  const energyCap = getTierLimits().dailyAiEnergy;
  const [showWhiteboard, setShowWhiteboard] = useState<boolean>(false);
  const [showWrongBookModal, setShowWrongBookModal] = useState<boolean>(false);
  const [includeWhiteboard, setIncludeWhiteboard] = useState<boolean>(
    Boolean(initialImageDataUrl),
  );
  const [attachedImageDataUrl, setAttachedImageDataUrl] = useState<string | null>(
    initialImageDataUrl ?? null,
  );
  const [boardError, setBoardError] = useState<string | null>(null);
  const [floatingChatMode, setFloatingChatMode] = useState<'expanded' | 'mini'>('expanded');
  const [lastFeynmanScore, setLastFeynmanScore] = useState<number | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const welcome: ChatMessage = {
      id: 'm1',
      sender: 'archie',
      text: 'Merhaba! Ben Archie. YKS hazırlığında takıldığın konuları doğrudan ezberletmek yerine, Sokratik sorularla kendi mantığını kurmanı sağlamak için buradayım. Üstten konunu seçebilir, "Lemmy\'ye Anlat (Feynman)" moduna geçebilir veya Yanlış Soru Defterinden bir soruyu birlikte çözebiliriz!',
      timestamp: formatCurrentTime(),
    };
    if (initialPending) {
      return [welcome, ...buildWrongBookCoachingPair(initialPending)];
    }
    return [welcome];
  });
  const [input, setInput] = useState(initialPrompt ?? '');
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const whiteboardRef = useRef<WhiteboardHandle>(null);
  const pendingDrawingRef = useRef<DrawingCommand[]>([]);
  const msgCounterRef = useRef<number>(4);
  const isLemmy = teacherMode === 'feynman_student';

  // Tahta kapalıyken gelen AI çizimi, tahta açılınca uygulanır.
  useEffect(() => {
    if (!showWhiteboard || pendingDrawingRef.current.length === 0) return;
    whiteboardRef.current?.applyDrawingCommands(pendingDrawingRef.current);
    pendingDrawingRef.current = [];
  }, [showWhiteboard]);

  useEffect(() => {
    if (initialImageDataUrl) {
      onConsumeInitialImage?.();
    }
  }, [initialImageDataUrl, onConsumeInitialImage]);

  const nextMsgId = (): string => {
    msgCounterRef.current += 1;
    return `msg_${msgCounterRef.current}`;
  };

  const availableSubjects = useMemo(() => getSubjectsByLevel(level), [level]);
  const mainTopics = useMemo(() => getTopLevelTopics(subject, level), [subject, level]);
  const subtopics = useMemo(() => getSubtopics(selectedTopicId), [selectedTopicId]);

  const activeNodeId = selectedSubtopicId || selectedTopicId;
  const telemetry = {
    ...buildStudentTelemetry(activeNodeId),
    socraticMode: socraticModeKey,
  };
  const wrongBookList = getWrongBook();

  useEffect(() => {
    consumePendingTeacherQuestion();
    const handleStatsUpdated = (): void => {
      setAiEnergy(getAiEnergy());
      setOysters(getOysters());
    };
    window.addEventListener('archie:stats-updated', handleStatsUpdated);
    return () => {
      window.removeEventListener('archie:stats-updated', handleStatsUpdated);
    };
  }, []);

  useEffect(() => {
    // Tahta açılınca sohbet küçülür; yalnızca mesajda değil, yerleşim değişince de sona in.
    const chat = messagesEndRef.current?.parentElement;
    if (chat) chat.scrollTop = chat.scrollHeight;
  }, [messages, isLoading, showWhiteboard, floatingChatMode]);

  const startWrongBookCoaching = (entry: WrongBookEntry): void => {
    const parent = getParentTopic(entry.topicId) || getTopicById(entry.topicId);
    if (parent) {
      setLevel(parent.level);
      setSubject(parent.subject);
      setSelectedTopicId(parent.id);
      setSelectedSubtopicId('');
    }
    setTeacherMode('socratic_tutor');
    setShowWrongBookModal(false);

    const [uMsg, aMsg] = buildWrongBookCoachingPair(entry);
    uMsg.id = nextMsgId();
    aMsg.id = nextMsgId();
    setMessages((prev) => [...prev, uMsg, aMsg]);
  };

  const handleLevelChange = (nextLevel: ExamLevel): void => {
    setLevel(nextLevel);
    const subjs = getSubjectsByLevel(nextLevel);
    const nextSubject = subjs.includes(subject) ? subject : (subjs[0] ?? 'Matematik');
    setSubject(nextSubject);
    const tops = getTopLevelTopics(nextSubject, nextLevel);
    setSelectedTopicId(tops[0]?.id ?? 'tyt-mat-temel-kavramlar');
    setSelectedSubtopicId('');
  };

  const handleSubjectChange = (nextSubject: SubjectCategory): void => {
    setSubject(nextSubject);
    const tops = getTopLevelTopics(nextSubject, level);
    setSelectedTopicId(tops[0]?.id ?? 'tyt-mat-temel-kavramlar');
    setSelectedSubtopicId('');
  };

  const handleSocraticModeSelect = (key: SocraticModeKey): void => {
    setSocraticMode(key);
    setSocraticModeKey(key);
  };

  const handleSend = async (
    textToSend?: string,
    explicitImageDataUrl?: string,
  ): Promise<void> => {
    const query = (textToSend ?? input).trim();
    if (!query || isLoading) return;
    setBoardError(null);
    if (explicitImageDataUrl && !whiteboardRef.current?.hasUserDrawing()) {
      setBoardError('Tahtada şu an bir çizim görünmüyor.');
      return;
    }
    let imageDataUrl = explicitImageDataUrl;
    if (!imageDataUrl && includeWhiteboard) {
      if (attachedImageDataUrl) {
        imageDataUrl = attachedImageDataUrl;
      } else {
        if (!whiteboardRef.current?.hasUserDrawing()) {
          setBoardError('Tahtada şu an bir çizim görünmüyor.');
          return;
        }
        try {
          imageDataUrl = await whiteboardRef.current?.exportPng();
        } catch (error) {
          setBoardError(error instanceof Error ? error.message : 'Tahta görseli eklenemedi.');
          return;
        }
      }
    }
    if (!imageDataUrl && includeWhiteboard) {
      setBoardError('Tahta tuvali hazır değil.');
      return;
    }
    const forceRemoteAi = import.meta.env.DEV;

    const activeTopicLabel = telemetry.subtopicTitle
      ? `${telemetry.topicTitle} (${telemetry.subtopicTitle})`
      : telemetry.topicTitle;

    // 1. If Feynman Student ("Lemmy") mode is active, run the local 0ms Feynman Pre-Scorer first!
    let feynmanBreakdown: ReturnType<typeof analyzeFeynmanExplanation> | null = null;
    let earnedOysters = 0;

    if (teacherMode === 'feynman_student') {
      feynmanBreakdown = analyzeFeynmanExplanation(query, activeTopicLabel);
      setLastFeynmanScore(feynmanBreakdown.score);
      earnedOysters = awardFeynmanOysters(
        feynmanBreakdown.score,
        telemetry.topicId,
        telemetry.subtopicTitle,
        query
      );
      setOysters(getOysters());
    } else {
      recordSocraticInteraction(telemetry.topicId, query, socraticModeKey);
    }

    const userMsg: ChatMessage = {
      id: nextMsgId(),
      sender: 'user',
      text: query,
      timestamp: formatCurrentTime(),
      feynmanScore: feynmanBreakdown?.score,
      oystersEarned: earnedOysters > 0 ? earnedOysters : undefined,
      detectorPending: isLemmy && Boolean(telemetry.topicId),
      boardImageDataUrl: imageDataUrl,
    };

    const recentHistory = messages.slice(-8).map((m) => ({
      role: m.sender === 'user' ? ('user' as const) : ('assistant' as const),
      text: m.text,
    }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setIncludeWhiteboard(false);
    setAttachedImageDataUrl(null);

    if (isLemmy && telemetry.topicId) {
      const detectorTicket = beginDetectorAssessment(telemetry.topicId);
      const questionContext = [...recentHistory]
        .reverse()
        .find((message) => message.role === 'assistant')?.text ?? '';
      void requestDetectorEvaluation({
        topicId: telemetry.topicId,
        topicName: telemetry.topicTitle,
        subject: telemetry.subject,
        level: telemetry.level,
        subtopicTitle: telemetry.subtopicTitle,
        questionContext,
        studentAnswer: query,
      }).then((evaluation) => {
        recordDetectorEvaluation(telemetry.topicId, evaluation, detectorTicket);
        const recommendations = evaluation.status === 'correct'
          ? []
          : getRemedialQuestions(telemetry.topicId, evaluation.similarQuestion);
        setMessages((prev) => prev.map((message) => (
          message.id === userMsg.id
            ? {
                ...message,
                detectorPending: false,
                detectorScore: evaluation.score,
                detectorStatus: evaluation.status,
                detectorMisconception: evaluation.misconception,
                detectorRecommendations: recommendations,
              }
            : message
        )));
      }).catch((error: unknown) => {
        console.error('Detector evaluation failed:', error);
        const detectorErrorMessage = error instanceof Error ? error.message : String(error);
        setMessages((prev) => prev.map((message) => (
          message.id === userMsg.id
            ? {
                ...message,
                detectorPending: false,
                detectorError: true,
                detectorErrorMessage,
              }
            : message
        )));
      });
    }

    // 2. Zero-Cost First Check: If Feynman explanation is brief (< 45 score), respond locally in 0ms!
    if (
      !imageDataUrl &&
      !forceRemoteAi &&
      teacherMode === 'feynman_student' &&
      feynmanBreakdown &&
      feynmanBreakdown.score < 45
    ) {
      const localReply = feynmanBreakdown.localCoachFeedback;
      const archieMsg: ChatMessage = {
        id: nextMsgId(),
        sender: 'archie',
        text: localReply,
        timestamp: formatCurrentTime(),
        cached: true,
      };
      setMessages((prev) => [...prev, archieMsg]);
      return;
    }

    // 3. Client-side cache & Pre-cached Suggestion Chips check ($0 cost, 0ms latency)
    const cacheKey = normalizeCacheKey([
      teacherMode,
      socraticModeKey,
      telemetry.topicId,
      telemetry.subtopicTitle,
      query,
    ]);
    const cachedReply = forceRemoteAi || imageDataUrl
      ? null
      : await getCachedAiResponse(cacheKey, query);
    if (cachedReply) {
      const archieMsg: ChatMessage = {
        id: nextMsgId(),
        sender: 'archie',
        text: cachedReply,
        timestamp: formatCurrentTime(),
        cached: true,
      };
      setMessages((prev) => [...prev, archieMsg]);
      return;
    }

    // 3b. Semantic cache: fuzzy-match similar past questions ($0 cost)
    const semanticReply = forceRemoteAi || imageDataUrl ? null : findSemanticCacheHit(query);
    if (semanticReply) {
      const archieMsg: ChatMessage = {
        id: nextMsgId(),
        sender: 'archie',
        text: semanticReply,
        timestamp: formatCurrentTime(),
        cached: true,
      };
      setMessages((prev) => [...prev, archieMsg]);
      return;
    }

    // 4. Check Gamified Daily AI Energy Budget (Build AI-5)
    if (!consumeAiEnergy(1)) {
      setAiEnergy(getAiEnergy());
      const zeroEnergyReply =
        `Günlük AI enerjin doldu (0/${energyCap}⚡). API çağrısı yapılmadı; Pomodoro tamamlayarak (+5⚡) veya SM-2 tekrarı yaparak (+3⚡) enerji kazanabilirsin.`;
      const archieMsg: ChatMessage = {
        id: nextMsgId(),
        sender: 'archie',
        text: zeroEnergyReply,
        timestamp: formatCurrentTime(),
      };
      setMessages((prev) => [...prev, archieMsg]);
      return;
    }
    setAiEnergy(getAiEnergy());

    // 5. Call multi-mode /api/debug-thinking with cognitive telemetry & sliding-window history
    setIsLoading(true);
    try {
      const res = await fetch('/api/debug-thinking', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await getAiAuthorizationHeader()),
        },
        body: JSON.stringify({
          mode: teacherMode,
          questionText: query,
          studentContext: telemetry,
          history: recentHistory,
          feynmanPreScore: feynmanBreakdown
            ? {
                score: feynmanBreakdown.score,
                missingElements: feynmanBreakdown.missingElements,
              }
            : undefined,
          imageDataUrl,
        }),
      });

      if (!res.ok) {
        const details = (await res.json().catch(() => null)) as
          | { error?: unknown; code?: unknown }
          | null;
        const code = typeof details?.code === 'string' ? details.code : `HTTP_${res.status}`;
        const message = typeof details?.error === 'string' ? details.error : res.statusText;
        throw new Error(`${code}: ${message || 'AI API request failed.'}`);
      }

      const data = (await res.json()) as {
        hint?: string;
        cached?: boolean;
        drawingCommands?: DrawingCommand[];
      };
      if (typeof data.hint !== 'string' || !data.hint.trim()) {
        throw new Error('EMPTY_AI_RESPONSE: AI API returned no hint.');
      }
      const reply = data.hint;
      const drawingCommands = Array.isArray(data.drawingCommands) ? data.drawingCommands : [];

      // Önbellek yalnızca metin tutar; çizimli yanıt tekrarlanırsa çizim kaybolurdu.
      if (!forceRemoteAi && !imageDataUrl && drawingCommands.length === 0) {
        setCachedAiResponse(cacheKey, reply);
        addToSemanticCache(query, reply);
      }

      const archieMsg: ChatMessage = {
        id: nextMsgId(),
        sender: 'archie',
        text: reply,
        timestamp: formatCurrentTime(),
        cached: Boolean(data.cached),
      };

      if (drawingCommands.length > 0) {
        if (whiteboardRef.current) {
          whiteboardRef.current.applyDrawingCommands(drawingCommands);
        } else {
          pendingDrawingRef.current = drawingCommands;
          setShowWhiteboard(true);
        }
      }

      setMessages((prev) => [...prev, archieMsg]);
    } catch (error) {
      console.error('[AiTeacherView] /api/debug-thinking request failed:', error);
      const reason = error instanceof Error ? error.message : String(error);
      const failureMessage = `AI yanıtı alınamadı: ${reason}`;
      setMessages((prev) => [
        ...prev,
        {
          id: nextMsgId(),
          sender: 'archie',
          text: failureMessage,
          timestamp: formatCurrentTime(),
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendWhiteboard = (imageDataUrl: string): Promise<void> => {
    const prompt = teacherMode === 'feynman_student'
      ? 'Bu tahtayı incele ve meraklı öğrenci gibi tek kısa soru sor.'
      : 'Bu tahtayı inceleyip bir sonraki adımı Sokratik soruyla yönlendir.';
    return handleSend(prompt, imageDataUrl);
  };

  return (
    <div className="ai-teacher-container">
      {/* Header */}
      <div className="ai-teacher-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div className="ai-teacher-profile">
          <ArchieMascot state={isLoading ? 'focus' : 'idle'} size={54} />
          <div>
            <h3>
              {teacherMode === 'feynman_student'
                ? '🐠 Lemmy (Feynman Öğrenci Modu)'
                : '🏛️ Archie Sokratik AI Koç'}
            </h3>
            <span className="ai-status-indicator">
              ●{' '}
              {teacherMode === 'feynman_student'
                ? 'Konuyu Lemmy\'ye anlat, berraklık puanı ve İstiridye kazan!'
                : 'Canlı Sokratik Rehberlik & Bilişsel Telemetri Aktif'}
            </span>
          </div>
        </div>

        {/* Gamified Wallets & Tools */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span
            title="Günlük AI Enerjisi (Pomodoro +5⚡, SM-2 Tekrar +3⚡ ile dolar)"
            style={{
              padding: '5px 10px',
              borderRadius: '999px',
              background: 'rgba(245, 158, 11, 0.15)',
              border: '1px solid rgba(245, 158, 11, 0.4)',
              color: '#fbbf24',
              fontSize: '12px',
              fontWeight: 700,
            }}
          >
            ⚡ {aiEnergy}/{energyCap} Enerji
          </span>
          <span
            title="Feynman anlatımlarından kazanılan İstiridye"
            style={{
              padding: '5px 10px',
              borderRadius: '999px',
              background: 'rgba(16, 185, 129, 0.15)',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              color: '#34d399',
              fontSize: '12px',
              fontWeight: 700,
            }}
          >
            🪸 {oysters} İstiridye
          </span>
          <button
            type="button"
            onClick={() => setShowWrongBookModal(!showWrongBookModal)}
            style={{
              padding: '6px 11px',
              borderRadius: '8px',
              border: '1px solid rgba(244, 63, 94, 0.45)',
              background: 'rgba(244, 63, 94, 0.14)',
              color: '#fda4af',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            📕 Defterimi Öğretmene Sor ({wrongBookList.length})
          </button>
          <button
            type="button"
            onClick={() => setShowWhiteboard(!showWhiteboard)}
            style={{
              padding: '6px 11px',
              borderRadius: '8px',
              border: '1px solid rgba(0, 216, 246, 0.45)',
              background: showWhiteboard ? '#00D8F6' : 'rgba(0, 216, 246, 0.12)',
              color: showWhiteboard ? '#070F1E' : '#00D8F6',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            ✏️ {showWhiteboard ? 'Tahtayı Gizle' : 'Karalama Tahtası'}
          </button>
        </div>
      </div>

      {/* Curriculum Context & Mode Control Bar (Build AI-2 & AI-3) */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '10px 14px',
          background: 'rgba(15, 23, 42, 0.65)',
          borderBottom: '1px solid rgba(148, 163, 184, 0.15)',
        }}
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* TYT / AYT Selector */}
          <div style={{ display: 'flex', gap: '4px' }}>
            {(['TYT', 'AYT'] as ExamLevel[]).map((lv) => (
              <button
                key={lv}
                type="button"
                onClick={() => handleLevelChange(lv)}
                style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: '1px solid rgba(0, 216, 246, 0.35)',
                  background: level === lv ? '#00D8F6' : 'transparent',
                  color: level === lv ? '#070F1E' : '#e2e8f0',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {lv}
              </button>
            ))}
          </div>

          {/* Subject Selector */}
          <select
            aria-label="Ders Seç"
            value={subject}
            onChange={(e) => handleSubjectChange(e.target.value as SubjectCategory)}
            style={{
              padding: '5px 8px',
              borderRadius: '6px',
              background: '#0f172a',
              color: '#f8fafc',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              fontSize: '12px',
            }}
          >
            {availableSubjects.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          {/* Topic Selector */}
          <select
            aria-label="Konu Seç"
            value={selectedTopicId}
            onChange={(e) => {
              setSelectedTopicId(e.target.value);
              setSelectedSubtopicId('');
            }}
            style={{
              padding: '5px 8px',
              borderRadius: '6px',
              background: '#0f172a',
              color: '#f8fafc',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              fontSize: '12px',
              maxWidth: '220px',
            }}
          >
            {mainTopics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          {/* Subtopic Selector */}
          {subtopics.length > 0 && (
            <select
              aria-label="Alt Başlık Seç"
              value={selectedSubtopicId}
              onChange={(e) => setSelectedSubtopicId(e.target.value)}
              style={{
                padding: '5px 8px',
                borderRadius: '6px',
                background: '#0f172a',
                color: '#f8fafc',
                border: '1px solid rgba(148, 163, 184, 0.3)',
                fontSize: '12px',
                maxWidth: '200px',
              }}
            >
              <option value="">Tüm Alt Başlıklar</option>
              {subtopics.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
            </select>
          )}

          {/* Teacher Mode Toggle */}
          <div style={{ display: 'flex', gap: '4px', marginLeft: 'auto' }}>
            <button
              type="button"
              onClick={() => setTeacherMode('socratic_tutor')}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                background:
                  teacherMode === 'socratic_tutor' ? 'rgba(56, 189, 248, 0.22)' : 'transparent',
                color: '#38bdf8',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              🏛️ Sokratik Koç
            </button>
            <button
              type="button"
              onClick={() => setTeacherMode('feynman_student')}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                background:
                  teacherMode === 'feynman_student' ? 'rgba(16, 185, 129, 0.22)' : 'transparent',
                color: '#34d399',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              🐠 Lemmy&apos;ye Anlat (Feynman)
            </button>
          </div>
        </div>

        {/* Telemetry & Socratic Difficulty Pills */}
        <div
          style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            alignItems: 'center',
            fontSize: '11px',
          }}
        >
          <span
            style={{
              padding: '2px 8px',
              borderRadius: '999px',
              background: 'rgba(0, 216, 246, 0.12)',
              color: '#00D8F6',
            }}
          >
            🎯 BKT Ustalık: %{telemetry.masteryPercent}
          </span>
          {telemetry.rootWeaknessTitle && (
            <span
              style={{
                padding: '2px 8px',
                borderRadius: '999px',
                background: 'rgba(245, 158, 11, 0.14)',
                color: '#fbbf24',
              }}
            >
              ⚠️ Kök Önkoşul: {telemetry.rootWeaknessTitle} (%{telemetry.rootWeaknessMasteryPercent})
            </span>
          )}
          {telemetry.misconceptions.length > 0 && (
            <span
              title={telemetry.misconceptions.join(' | ')}
              style={{
                padding: '2px 8px',
                borderRadius: '999px',
                background: 'rgba(244, 63, 94, 0.14)',
                color: '#fda4af',
              }}
            >
              🧩 {telemetry.misconceptions.length} Kavram Yanılgısı Odaklı
            </span>
          )}
          {lastFeynmanScore !== null && teacherMode === 'feynman_student' && (
            <span
              style={{
                padding: '2px 8px',
                borderRadius: '999px',
                background: 'rgba(16, 185, 129, 0.16)',
                color: '#34d399',
                fontWeight: 700,
              }}
            >
              📊 Son Feynman Berraklık Puanı: %{lastFeynmanScore}
            </span>
          )}

          {/* Socratic Difficulty Mode Selector */}
          <div style={{ display: 'flex', gap: '4px', marginLeft: 'auto', alignItems: 'center' }}>
            <span style={{ color: '#94a3b8' }}>Zorluk Çarpanı:</span>
            {(Object.keys(SOCRATIC_MODES) as SocraticModeKey[]).map((k) => {
              const cfg = SOCRATIC_MODES[k];
              const active = socraticModeKey === k;
              return (
                <button
                  key={k}
                  type="button"
                  title={`${cfg.label}: ${cfg.desc}`}
                  onClick={() => handleSocraticModeSelect(k)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: '999px',
                    border: active ? '1px solid #00D8F6' : '1px solid rgba(148,163,184,0.25)',
                    background: active ? 'rgba(0, 216, 246, 0.2)' : 'transparent',
                    color: active ? '#00D8F6' : '#94a3b8',
                    fontSize: '11px',
                    fontWeight: active ? 700 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {cfg.badge}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Wrong-Answer Notebook Picker Modal */}
      {showWrongBookModal && (
        <div
          style={{
            padding: '12px 14px',
            background: 'rgba(15, 23, 42, 0.95)',
            borderBottom: '1px solid rgba(244, 63, 94, 0.35)',
            maxHeight: '220px',
            overflowY: 'auto',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '8px',
            }}
          >
            <strong style={{ fontSize: '13px', color: '#fda4af' }}>
              📕 Yanlış Soru Defterinden Bir Soru Seç (Sokratik Çözüm)
            </strong>
            <button
              type="button"
              onClick={() => setShowWrongBookModal(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          </div>
          {wrongBookList.length === 0 ? (
            <p style={{ fontSize: '12px', color: '#94a3b8', margin: 0 }}>
              Henüz Yanlış Soru Defterinde kayıtlı soru yok. Çalışma ekranında yanlış yaptığın
              sorular otomatik olarak buraya eklenir.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {wrongBookList.slice(0, 8).map((entry) => (
                <div
                  key={entry.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    background: 'rgba(30, 41, 59, 0.7)',
                    border: '1px solid rgba(148, 163, 184, 0.15)',
                  }}
                >
                  <div style={{ fontSize: '12px', color: '#e2e8f0' }}>
                    <strong>
                      [{entry.subject} • {entry.topicTitle}]
                    </strong>{' '}
                    {entry.q.length > 85 ? `${entry.q.slice(0, 85)}...` : entry.q}{' '}
                    <span style={{ color: '#f59e0b', fontSize: '11px' }}>
                      ({fragileLabel(entry)})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => startWrongBookCoaching(entry)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: '6px',
                      border: 'none',
                      background: '#00D8F6',
                      color: '#070F1E',
                      fontSize: '11px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Birlikte Çöz 🚀
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Embedded Interactive Whiteboard Drawer (Build AI-4) */}
      {showWhiteboard && (
        <div
          style={{
            borderBottom: '1px solid rgba(0, 216, 246, 0.25)',
            height: '320px',
            position: 'relative',
          }}
        >
          <Whiteboard
            ref={whiteboardRef}
            compact
            onSendImage={handleSendWhiteboard}
            onExportError={setBoardError}
          />
        </div>
      )}

      {boardError && (
        <div
          role="status"
          style={{
            padding: '6px 12px',
            background: 'rgba(245, 158, 11, 0.15)',
            color: '#fbbf24',
            fontSize: '12px',
          }}
        >
          ⚠️ {boardError}
        </div>
      )}

      {/* Messages */}
      {showWhiteboard && (
        <button
          type="button"
          className="ai-floating-chat-toggle"
          onClick={() =>
            setFloatingChatMode((current) =>
              current === 'expanded' ? 'mini' : 'expanded',
            )
          }
        >
          {floatingChatMode === 'expanded' ? '▾ Sohbeti Küçült' : '▴ Sohbeti Aç'}
        </button>
      )}
      <div
        className={[
          'ai-chat-body',
          showWhiteboard ? 'ai-chat-floating' : '',
          showWhiteboard && floatingChatMode === 'mini' ? 'ai-chat-mini' : '',
        ].filter(Boolean).join(' ')}
      >
        {messages.map((msg) => (
          <div key={msg.id} className={`ai-message-row ${msg.sender}`}>
            {msg.sender === 'archie' && (
              <div className="ai-msg-avatar">
                <ArchieMascot state="idle" size={32} />
              </div>
            )}
            <div className="ai-message-bubble">
              <p style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</p>
              {msg.boardImageDataUrl && (
                <img
                  src={msg.boardImageDataUrl}
                  alt="Gönderilen tahta görseli"
                  style={{
                    width: '100%',
                    maxHeight: '260px',
                    objectFit: 'contain',
                    borderRadius: '8px',
                    marginTop: '8px',
                    background: '#ffffff',
                  }}
                />
              )}
              <div className="ai-msg-footer" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <span className="ai-msg-time">{msg.timestamp}</span>
                {typeof msg.feynmanScore === 'number' && (
                  <span style={{ fontSize: '11px', color: '#34d399', fontWeight: 700 }}>
                    📊 Feynman: %{msg.feynmanScore}
                  </span>
                )}
                {msg.detectorPending && (
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary, #475569)' }}>
                    Akademik doğruluk değerlendiriliyor...
                  </span>
                )}
                {typeof msg.detectorScore === 'number' && msg.detectorStatus && (
                  <span
                    style={{
                      fontSize: '11px',
                      color: msg.detectorStatus === 'correct' ? '#166534' : '#92400e',
                      fontWeight: 700,
                    }}
                  >
                    Doğruluk: %{msg.detectorScore} · {
                      msg.detectorStatus === 'correct'
                        ? 'Doğru'
                        : msg.detectorStatus === 'neutral'
                          ? 'Geliştirilebilir'
                          : 'Tekrar gerekli'
                    }
                  </span>
                )}
                {msg.detectorError && (
                  <span style={{ fontSize: '11px', color: '#92400e' }}>
                    Doğruluk değerlendirmesi alınamadı: {msg.detectorErrorMessage}
                  </span>
                )}
                {typeof msg.oystersEarned === 'number' && msg.oystersEarned > 0 && (
                  <span style={{ fontSize: '11px', color: '#fbbf24', fontWeight: 700 }}>
                    +{msg.oystersEarned} 🪸
                  </span>
                )}
                {msg.cached && (
                  <span
                    title="Sıfır maliyetli önbellekten / yerel Sokratik motordan yanıtlandı"
                    style={{ fontSize: '10px', color: '#38bdf8' }}
                  >
                    ⚡ Anlık
                  </span>
                )}
              </div>
              {msg.detectorMisconception && (
                <p style={{ margin: '8px 0 0', color: '#92400e', fontSize: '12px' }}>
                  Kavram yanılgısı: {msg.detectorMisconception}
                </p>
              )}
              {msg.detectorRecommendations && (
                <RemedialQuestionRecommendations questions={msg.detectorRecommendations} />
              )}
            </div>
          </div>
        ))}
        {isLoading && (
          <div className="ai-message-row archie">
            <div className="ai-msg-avatar">
              <ArchieMascot state="focus" size={32} />
            </div>
            <div className="ai-message-bubble loading">
              <span>
                {teacherMode === 'feynman_student'
                  ? 'Lemmy anlatımını düşünüyor...'
                  : 'Archie Sokratik ipucunu hazırlıyor...'}
              </span>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Suggestion Chips */}
      <div className="ai-chips-bar">
        {SUGGESTION_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            className="ai-chip-btn"
            onClick={() => void handleSend(chip)}
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Input Bar */}
      {attachedImageDataUrl && includeWhiteboard && (
        <div style={{ padding: '8px 12px', background: 'rgba(15,23,42,0.65)' }}>
          <img
            src={attachedImageDataUrl}
            alt="Ekli tahta görseli"
            style={{ width: '100%', maxHeight: '180px', objectFit: 'contain', background: '#ffffff' }}
          />
        </div>
      )}
      <form
        className={[
          'ai-input-bar',
          showWhiteboard ? 'ai-floating-input' : '',
          showWhiteboard && floatingChatMode === 'mini' ? 'ai-floating-input-mini' : '',
        ].filter(Boolean).join(' ')}
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
      >
        {(showWhiteboard || attachedImageDataUrl) && (
          <button
            type="button"
            className={`ai-board-attach-btn ${includeWhiteboard ? 'active' : ''}`}
            onClick={() => setIncludeWhiteboard((current) => !current)}
            title="Tahtayı mesaja ekle"
          >
            {includeWhiteboard ? 'Tahta ✓' : 'Tahtayı ekle'}
          </button>
        )}
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            teacherMode === 'feynman_student'
              ? `${telemetry.topicTitle} konusunu Lemmy'ye örnek ve neden-sonuç kurarak anlat...`
              : `${telemetry.topicTitle} hakkında Archie'ye bir soru sor veya düşünceni yaz...`
          }
          disabled={isLoading}
        />
        <button type="submit" className="ai-send-btn" disabled={!input.trim() || isLoading}>
          {teacherMode === 'feynman_student' ? 'Anlat 🐠' : 'Gönder 🚀'}
        </button>
      </form>
    </div>
  );
}
