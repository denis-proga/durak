import './LoginScreen.css';

export default function ClubFrame({ label, variant = '', children }) {
  return (
    <main className={variant ? 'club-entry ' + variant : 'club-entry'}>
      <div className="club-entry__layout">
        <header className="club-entry__brand">
          <div className="club-entry__crest" aria-hidden="true">♠</div>
          <h1>Дурак <span>онлайн</span></h1>
        </header>
        <section className="club-entry__case" aria-label={label}>
          {children}
        </section>
      </div>
    </main>
  );
}
