import { useEffect, useState, type ReactElement } from 'react';
import type { User } from '@supabase/supabase-js';
import { ArchieMascot } from './components/ArchieMascot';
import { EcosystemView } from './components/EcosystemView';
import { PlannerView } from './components/PlannerView';
import { SignUpView } from './components/SignUpView';
import { StudyView } from './components/StudyView';

import { getCurrentUser, onAuthStateChange, signOutUser, supabase } from './lib/supabase';
import { registerOnlineSyncListener } from './lib/syncQueue';
import type { MascotState, SyncQueueEntry } from './types';

export function App(): ReactElement {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [mascotState, setMascotState] = useState<MascotState>('idle');

  useEffect(() => {
    let isMounted = true;

    const initialize = async (): Promise<void> => {
      const currentUser = await getCurrentUser();
      if (isMounted) {
        setUser(currentUser);
        setIsLoading(false);
      }
    };

    void initialize();

    const unsubscribe = onAuthStateChange((nextUser) => {
      if (isMounted) {
        setUser(nextUser);
        setIsLoading(false);
      }
    });

    const flushCallback = async (entries: SyncQueueEntry[]): Promise<void> => {
      if (!supabase) {
        return;
      }
      const userId = (await supabase.auth.getUser()).data.user?.id;
      if (!userId) {
        return;
      }
      let firstError: unknown = null;
      for (const entry of entries) {
        try {
          if (entry.type === 'session') {
            const payload = entry.payload as { id?: string; topicId: string; startedAt: string; endedAt: string; durationMinutes: number; pomodoroCount: number };
            const { error } = await supabase.from('study_sessions').upsert({
              id: payload.id || entry.id,
              user_id: userId,
              topic_id: payload.topicId,
              started_at: payload.startedAt,
              ended_at: payload.endedAt,
              duration_minutes: payload.durationMinutes,
              pomodoro_count: payload.pomodoroCount,
            });
            if (error) throw error;
          } else if (entry.type === 'timer') {
            const payload = entry.payload as { id?: string; topicId: string; startedAt: string; endedAt: string; durationMinutes: number; completed: boolean };
            const { error } = await supabase.from('timer_results').upsert({
              id: payload.id || entry.id,
              user_id: userId,
              topic_id: payload.topicId,
              started_at: payload.startedAt,
              ended_at: payload.endedAt,
              duration_minutes: payload.durationMinutes,
              completed: payload.completed,
            });
            if (error) throw error;
          } else if (entry.type === 'attempt') {
            const payload = entry.payload as { topicId: string; timestamp: string; correct: boolean; accuracy: number; masteryBefore: number; masteryAfter: number };
            const { error } = await supabase.from('topic_attempts').upsert({
              id: entry.id,
              user_id: userId,
              topic_id: payload.topicId,
              timestamp: payload.timestamp,
              correct: payload.correct,
              accuracy: payload.accuracy,
              mastery_before: payload.masteryBefore,
              mastery_after: payload.masteryAfter,
            });
            if (error) throw error;
          } else if (entry.type === 'mastery') {
            const payload = entry.payload as { topicId: string; probability: number; lastUpdated: string; attempts: number };
            const { error } = await supabase.from('mastery_states').upsert(
              {
                user_id: userId,
                topic_id: payload.topicId,
                probability: payload.probability,
                last_updated: payload.lastUpdated,
                attempts: payload.attempts,
              },
              { onConflict: 'user_id,topic_id' },
            );
            if (error) throw error;
          } else if (entry.type === 'sm2') {
            const payload = entry.payload as { topicId: string; easinessFactor: number; intervalDays: number; repetitions: number; dueDate: string; lastReviewedAt: string | null };
            const { error } = await supabase.from('sm2_cards').upsert(
              {
                user_id: userId,
                topic_id: payload.topicId,
                easiness_factor: payload.easinessFactor,
                interval_days: payload.intervalDays,
                repetitions: payload.repetitions,
                due_date: payload.dueDate,
                last_reviewed_at: payload.lastReviewedAt,
              },
              { onConflict: 'user_id,topic_id' },
            );
            if (error) throw error;
          }
        } catch (e) {
          if (!firstError) {
            firstError = e;
          }
          window.dispatchEvent(new CustomEvent('archie:sync-error', { detail: e }));
        }
      }
      // Throw if any entry failed so flushToSupabase keeps the whole batch
      // pending for retry. All upserts are idempotent, so retrying the
      // already-succeeded entries is harmless and prevents silent data loss.
      if (firstError) {
        throw firstError;
      }
    };

    const removeOnlineListener = registerOnlineSyncListener(flushCallback);

    return () => {
      isMounted = false;
      unsubscribe();
      removeOnlineListener();
    };
  }, []);

  const handleAuthenticated = (): void => {
    setMascotState('success');
    setTimeout(() => setMascotState('idle'), 3000);
    // In demo mode there is no auth-state event, so re-fetch the user here.
    void getCurrentUser().then((currentUser) => {
      if (currentUser) {
        setUser(currentUser);
      }
      setIsLoading(false);
    });
  };

  const handleSignOut = async (): Promise<void> => {
    await signOutUser();
    setUser(null);
    setMascotState('idle');
  };

  if (isLoading) {
    return (
      <div className="app-loading">
        <ArchieMascot state="idle" size={80} label="Yükleniyor..." />
      </div>
    );
  }

  if (!user) {
    return <SignUpView onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-left">
          <h1>Learn with Archie</h1>
          <span className="app-header-user">{user.email}</span>
        </div>
        <div className="app-header-right">
          <ArchieMascot state={mascotState} size={48} />
          <button
            type="button"
            className="app-signout-btn"
            onClick={() => void handleSignOut()}
          >
            Çıkış Yap
          </button>
        </div>
      </header>

<main className="app-main">
        <section className="app-dashboard">
          <h2>Hoş geldin, {user.email}!</h2>
          <p>YKS yolculuğunda bugün de hedeflerine bir adım daha yaklaş.</p>
          <div className="app-mascot-banner">
            <ArchieMascot state={mascotState} size={160} />
          </div>
        </section>

        <StudyView onMascotState={setMascotState} />
        <PlannerView onMascotState={setMascotState} />
        <EcosystemView />
      </main>
    </div>
  );
}
