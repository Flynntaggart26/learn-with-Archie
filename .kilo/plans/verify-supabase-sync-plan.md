# Ücretsiz YKS Erişimi — Supabase Auth + Offline-First SyncQueue Doğrulama Planı

## Amaç
`learn-with-Archie`'in üniversite (Stanford/Brown/MIT) sunumu ve ücretsiz YKS öğrenci erişimi için `supabase` auth + `IndexedDB` (`syncQueue`) sisteminin çalıştığını doğrulamak.

## Mevcut Durum (Kod İncelemesine Göre)

### 1. Supabase Auth (`src/lib/supabase.ts`)
- `createClient` ile `auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }` yapılandırılmış.
- `signUpWithEmail`, `signInWithEmail`, `signOutUser`, `getCurrentUser`, `onAuthStateChange` fonksiyonları mevcut.
- `isSupabaseConfigured`: `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) yoksa `false` döner; bu durumda `demo` modu (`localStorage` tabanlı) devreye girer.
- `fetchUserProfile` (`profiles` tablosu) ve `updateUserProfile` var.
- `.env.example` mevcut ancak `.env` dosyası repo'da yok (build'de `VITE_SUPABASE_URL` tanımsızsa `null` olur).

### 2. Offline-First Sync Queue (`src/lib/syncQueue.ts`)
- `DB_NAME = 'learn-with-archie'`, `DB_VERSION = 1`, `STORE_NAME = 'sync_queue'`.
- `enqueueMutation`, `getPendingEntries`, `markAsSynced`, `removeEntry`, `clearSyncedEntries` fonksiyonları tam.
- `flushToSupabase` (`flushCallback` alır, `pendingEntries`'i `synced: false` indeksine göre alır, `markAsSynced` + `clearSyncedEntries` çağırır, hata durumunda `archie:sync-error` event fırlatır).
- `registerOnlineSyncListener`: `online` event'inde `flushToSupabase` çağırır.
- `App.tsx` (`useEffect`): `registerOnlineSyncListener` çağrılır ancak `flushCallback` boş (`// The sync transport is injected...`). Yani `online` olduğunda sync gerçekleşmez çünkü `flushCallback` tanımlı değil.

### 3. App Entegrasyonu (`src/App.tsx`)
- `getCurrentUser()` çağrılır; kullanıcı yoksa `SignUpView` gösterilir.
- `onAuthStateChange` abone; `unsubscribe` cleanup'te çağrılır.
- `registerOnlineSyncListener` tanımlı ama `flushCallback` boş — bu kritik bir eksik.

## Doğrulama Adımları (Sırasıyla)

### A. Çevresel Değişkenler ve Konfigürasyon
- [ ] `.env` dosyası oluşturuldu (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`).
- [ ] `.env` `.gitignore`'da korunsun (`.env.example` haricinde `.env` eklenmeli mi?). Mevcut `.gitignore`: `node_modules`, `.vscode`, `dist` dışarıda; `.env` listelenmemiş. Öneri: `.env` `.gitignore`'a eklenmeli.
- [ ] `supabase/schema.sql` (`supabase/` klasöründe) veritabanı şeması mevcut ve `profiles` tablosu tanımlı.

### B. Auth Akışı Doğrulaması
- [ ] `npm run dev` ile uygulama açıldığında `.env` yoksa `demo` modunda açılır (`getDemoUser()` çağrılır).
- [ ] `.env` mevcutsa gerçek Supabase auth çalışır (`getCurrentUser` `supabase.auth.getUser()` çağırır).
- [ ] `SignUpView` (`src/components/SignUpView.tsx`) email/şifre ile kayıt olur; başarı durumunda `onAuthenticated` çağrılır, `App` yeniden render olur (`user` set edilir).
- [ ] Çıkış yap (`signOutUser`) — `user` `null` olur, `SignUpView` gösterilir.

### C. Offline-First Sync Doğrulaması
- [ ] `IndexedDB` (`DB_NAME = 'learn-with-archie'`) tarayıcıda oluşturulur.
- [ ] `enqueueMutation` çağrılır (`StudySession`, `TimerResult`, `TopicAttempt` tiplerinden).
- [ ] `getPendingEntries()` `synced: false` olanları döndürür.
- [ ] `registerOnlineSyncListener` (`App.tsx`) `flushCallback` parametresi dolu olmalı. Mevcut durumda boş (`void ...`).
  - Öneri: `App.tsx`'te `registerOnlineSyncListener`'a gerçek `flushCallback` verilmesi gerekir (`flushToSupabase` kullanılarak).
- [ ] `online` olduğunda `flushToSupabase` çağrılır, `pendingEntries` `synced` olur, `clearSyncedEntries` çalışır.
- [ ] Hata durumunda `archie:sync-error` event'i dinlenir (`window.addEventListener('archie:sync-error', ...)`).

### D. Ücretsiz Öğrenci Erişimi Senaryosu (End-to-End)
- [ ] Öğrenci `.env` olmadan (`demo` modu) uygulamayı açar → `getDemoUser()` `null` ise `SignUpView` gösterilir.
- [ ] Öğrenci email/şifre girer (`demo` modunda `localStorage`'a `DEMO_USER_KEY` yazılır) → `App` render olur.
- [ ] Quiz çözülür (`recordAttempt` çağrılır) → `studyStore` (`localStorage`) güncellenir.
- [ ] `enqueueMutation` (`syncQueue`) `IndexedDB`'ye yazılır.
- [ ] İnternet bağlanır (`online` event) → `flushToSupabase` çağrılır → `pendingEntries` Supabase'e gönderilir (`flushCallback` tanımlı ise).
- [ ] `flushCallback` tanımlı değilse (`App.tsx`'teki eksik) sync gerçekleşmez — bu kritik bir bug.

## Bulunan Eksiklikler / Riskler

| Konu | Durum | Açıklama |
|---|---|---|
| `.env` eksik | ⚠️ Eksik | `VITE_SUPABASE_URL` tanımlı değilse `isSupabaseConfigured` `false` → `demo` modu. Üretimde (`npm run build`) Vite `import.meta.env` kullanır; `.env` olmadan üretimde de `false` olur. |
| `.gitignore` `.env` | ⚠️ Eksik | `.env` repo'da yok ama `.gitignore`'a eklenmemiş. Eğer `.env` oluşturulursa yanlışlıkla commit edilebilir. |
| `App.tsx` `flushCallback` | ❌ Kritik Bug | `registerOnlineSyncListener(async () => { /* boş */ })` — `flushCallback` tanımlı değil. `online` olduğunda sync gerçekleşmez. |
| `supabase` `profiles` RLS | ⚠️ Kontrol Gerekli | `supabase/schema.sql` mevcut (`profiles` tablosu) ama RLS (`Row Level Security`) politikaları kontrol edilmeli. Ücretsiz erişimde tüm öğrencilerin kendi verisine erişimi olmalı. |
| `IndexedDB` `DB_VERSION` | ✅ Tam | `DB_VERSION = 1`, `store.createObjectStore` `onupgradeneeded`'te tanımlı. |

## Önerilen Düzeltmeler (Plan Çıktısı)

1. `App.tsx`: `registerOnlineSyncListener`'a gerçek `flushCallback` eklenmeli (`flushToSupabase` kullanılmalı).
2. `.env`: Üretim için `VITE_SUPABASE_URL` ve `VITE_SUPABASE_ANON_KEY` tanımlanmalı.
3. `.gitignore`: `.env` eklenmeli.
4. `supabase/schema.sql`: `profiles` RLS politikaları doğrulanmalı (`authenticated` rolüne kendi satırına erişim).

## Plan Dosyası
`.kilo/plans/verify-supabase-sync-plan.md`