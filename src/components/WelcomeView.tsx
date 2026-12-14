import './welcome.css';

const features = [
  ['Archie ile düşün', 'Takıldığın adımı sor. Archie, çözümü keşfetmen için sana kısa bir ipucu verir.'],
  ['Lemmy’ye anlat', 'Bir konuyu kendi sözcüklerinle öğret. Lemmy’nin sorularıyla açıklamandaki boşlukları fark et.'],
  ['Bir sonraki konuyu seç', 'Yol haritasında ön koşulları gör. Konu anlatımı, alıştırma ve tekrarlarla ilerle.'],
];

export function WelcomeView() {
  return (
    <main className="welcome" id="baslangic">
      <nav aria-label="Ana menü" className="welcome-nav">
        <a className="welcome-brand" href="#baslangic"><img src="/images/archie/boxarchie.png" alt="" />Learn with Archie</a>
        <a className="welcome-login" href="#giris">Giriş yap ↗</a>
      </nav>
      <section className="welcome-hero">
        <div>
          <p className="welcome-kicker">TYT / AYT HAZIRLIK</p>
          <h1>Archie ile keşfet.<br /><em>Lemmy’ye anlat.</em></h1>
          <p className="welcome-intro">Konunu seç, bir soruyla düşünmeye başla. Öğrendiklerini Lemmy’ye anlatırken hangi adımı tekrar etmen gerektiğini gör.</p>
          <a className="welcome-start" href="#giris">Çalışmaya başla <span aria-hidden="true">→</span></a>
        </div>
        <figure className="welcome-scene">
          <img src="/images/archie/kitapokuyanarchie.png" alt="Kitap okuyan Archie" />
        </figure>
      </section>
      <section className="welcome-features" aria-label="Çalışma yöntemleri">
        {features.map(([title, description]) => <article key={title}><h2>{title}</h2><p>{description}</p></article>)}
      </section>
    </main>
  );
}
