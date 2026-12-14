# Learn with Archie

Learn with Archie, TYT ve AYT’ye hazırlanan öğrencilerin bir konuyu çalışmasına, sorularla kendini sınamasına ve öğrendiklerini kendi cümleleriyle anlatmasına yardımcı olan Türkçe bir web uygulamasıdır. Archie öğretmen rolünde ipucu verir. Lemmy ise öğrencinin anlatımını dinleyen ve açıklama isteyen bir çalışma arkadaşıdır.

![Learn with Archie ana sayfası](docs/screenshots/anasayfa.png)

## Uygulamada neler var?

| Çalışma alanı | Nasıl kullanılır? |
| --- | --- |
| Yol haritası | Ders ve konu ilişkilerini incele. Bir konuda zorlandığında önce hangi temel konuya dönebileceğini gör. |
| Konu çalışması | Konu anlatımını oku, soru bankasındaki beş seçenekli soruları çöz ve konuya bağlı ödevleri tamamla. |
| Archie ve Lemmy | Archie’ye takıldığın adımı sor. Ardından konuyu Lemmy’ye anlatıp takip sorularıyla açıklamanı sınayabilirsin. |
| Planlayıcı ve zamanlayıcı | Çalışma oturumlarını planla ve odak süreni takip et. |
| Sınav ve profil | Denemelerdeki performansını ve konu bazında ilerlemeni incele. |
| Akvaryum | Çalışma etkinliklerinin akvaryumdaki canlıların gelişimine nasıl yansıdığını takip et. |

## Yerel kurulum

Node.js 20 ve npm ile aşağıdaki komutları çalıştır.

```sh
git clone https://github.com/Flynntaggart26/learn-with-Archie.git
cd learn-with-Archie
npm ci
npm run dev
```

Geliştirme sunucusu React uygulamasını [yerel giriş sayfasında](http://localhost:5173/index.react.html) açar. Supabase ayarları boşken uygulamayı yerel demo oturumuyla keşfedebilirsin. Canlı yapay zekâ yanıtları için sunucu yapılandırması gerekir.

## Servis yapılandırması

Kullanacağın ayarları [ortam değişkenleri örneğinden](.env.example) yerel bir `.env.local` dosyasına al. Dağıtımda aynı değerleri barındırma hizmetinin ortam ayarlarına ekle.

| Servis | Ayarlar ve görevleri |
| --- | --- |
| Groq | Sunucudaki `GROQ_API_KEY` varsayılan ilk sağlayıcıyı etkinleştirir. Archie ve Lemmy aynı model üzerinde farklı konuşma talimatları kullanır. |
| Alternatif sağlayıcılar | `DEEPSEEK_API_KEY` ve `LLMTR_API_KEY` ilgili sağlayıcıları yapılandırır. Sunucu istek sırasını ve bütçeyi yönetir. |
| Supabase | İstemci oturumu için `VITE_SUPABASE_URL` ve `VITE_SUPABASE_ANON_KEY` kullanılır. Sunucu ayarları için örnek dosyaya, tablolar için [şemaya](supabase/schema.sql) ve [geçiş dosyalarına](supabase/migrations) bak. |

Model sağlayıcı anahtarlarını ve Supabase servis rolü anahtarını yalnızca sunucu ortamında tut.

## Geliştirme ve doğrulama

| Komut | Amaç |
| --- | --- |
| `npm test` | Yapay zekâ akışlarını, akvaryum mantığını ve ders içeriklerini sınar. |
| `npm run lint` | Kaynak kodu ESLint ile denetler. |
| `npm run audit:curriculum` | React müfredatıyla eski arayüzün veri kopyasını karşılaştırır. |
| `npm run build:react` | TypeScript denetimini yapar ve üretim sitesini `dist/` altında oluşturur. |
| `npm run preview` | Derlenmiş ön yüzü yerelde açar. |

## Proje yapısı ve dağıtım

- [src/components](src/components) karşılama sayfasını, hesap ekranını ve çalışma arayüzlerini içerir.
- [src/data](src/data) müfredatı, soru bankasını ve konu içeriklerini barındırır. [src/lib](src/lib) konu ilişkilerini, öğrenme takibini ve yerel veri işlemlerini yürütür.
- [api](api) yapay zekâ isteklerini işler. Sağlayıcı yönlendirmesi ve bütçe kontrolleri sunucuda uygulanır.
- [Vercel yapılandırması](vercel.json) React üretim derlemesini kullanır ve API işlevlerini sunar. Kök dizindeki `index.html`, `script.js` ve `styles.css` eski JavaScript arayüzüne aittir. Yeni arayüzün giriş dosyası [index.react.html](index.react.html) olup üretimde `dist/index.html` olarak sunulur.

[Lisans](LICENSE)
