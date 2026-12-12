import AvatarPortrait from './AvatarPortrait';
import { CHARACTERS } from './gamePresentation';
import './LoginScreen.css';

const modes = [
  { value: 'create', label: 'Создать комнату' },
  { value: 'join', label: 'Войти по коду' },
];

export default function LoginScreen({
  nickname, setNickname, mode, setMode, playerCount, setPlayerCount,
  translatable, setTranslatable, pairDefense, setPairDefense,
  createdCode, onRegenerateCode, joinCode, setJoinCode,
  characterId, setCharacterId, onEnter, resumeRoom, onResume,
}) {
  const isCreate = mode === 'create';
  const canSubmit = nickname.trim().length > 0 && (isCreate || /^[A-Z0-9]{4,8}$/i.test(joinCode.trim()));
  const canPair = playerCount === 4 || playerCount === 6;

  const selectPlayerCount = (count) => {
    setPlayerCount(count);
    if (count !== 4 && count !== 6) setPairDefense(false);
  };

  return (
    <main className="club-entry">
      <div className="club-entry__layout">
        <header className="club-entry__brand">
          <div className="club-entry__crest" aria-hidden="true">♠</div>
          <h1>Дурак <span>онлайн</span></h1>
        </header>

        <section className="club-entry__case" aria-label="Вход в игру">
          <form
            className="club-entry__panel"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSubmit) onEnter();
            }}
          >
            <div className="club-entry__modes" role="group" aria-label="Способ входа">
              {modes.map(({ value, label }) => (
                <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>
                  {label}
                </button>
              ))}
            </div>

            {resumeRoom && (
              <button type="button" className="club-entry__resume" onClick={onResume}>
                <span>Продолжить игру</span>
                <span className="club-entry__resume-code">{resumeRoom}</span>
                <span aria-hidden="true">→</span>
              </button>
            )}

            <div className={isCreate ? 'club-entry__inputs' : 'club-entry__inputs club-entry__inputs--join'}>
              <label className="club-entry__field">
                <span>Твой ник</span>
                <input
                  type="text"
                  name="nickname"
                  autoComplete="nickname"
                  value={nickname}
                  onChange={(event) => setNickname(event.target.value)}
                  placeholder="Например, Денис"
                  required
                />
              </label>
              {!isCreate && (
                <label className="club-entry__field">
                  <span>Код комнаты</span>
                  <input
                    className="club-entry__code-input"
                    type="text"
                    name="room-code"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    value={joinCode}
                    onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                    placeholder="ABCD12"
                    required
                  />
                </label>
              )}
            </div>

            <fieldset>
              <legend>Твой персонаж</legend>
              <div className="club-entry__avatars">
                {CHARACTERS.map((char) => (
                  <button
                    key={char.id}
                    type="button"
                    aria-pressed={char.id === characterId}
                    onClick={() => setCharacterId(char.id)}
                  >
                    <AvatarPortrait char={char} />
                    <strong>{char.name}</strong>
                    <small>{char.origin}</small>
                  </button>
                ))}
              </div>
            </fieldset>

            {isCreate && (
              <>
                <div className="club-entry__settings">
                  <fieldset>
                    <legend>Сколько игроков</legend>
                    <div className="club-entry__choices club-entry__choices--count">
                      {[2, 3, 4, 5, 6].map((count) => (
                        <button
                          key={count}
                          type="button"
                          aria-pressed={playerCount === count}
                          onClick={() => selectPlayerCount(count)}
                        >
                          {count}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>Правила отбоя</legend>
                    <div className="club-entry__choices">
                      <button type="button" aria-pressed={translatable} onClick={() => setTranslatable(true)}>
                        Переводной
                      </button>
                      <button type="button" aria-pressed={!translatable} onClick={() => setTranslatable(false)}>
                        Обычный
                      </button>
                    </div>
                  </fieldset>
                </div>

                <label className="club-entry__pair">
                  <span>
                    <strong>Парная отбивка</strong>
                    <small>Только при 4 или 6 игроках</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={pairDefense && canPair}
                    disabled={!canPair}
                    onChange={(event) => setPairDefense(event.target.checked)}
                  />
                </label>

                <div className="club-entry__invitation">
                  <div>
                    <div className="club-entry__label" id="created-room-label">Код для друзей</div>
                    <output aria-labelledby="created-room-label">{createdCode}</output>
                  </div>
                  <button type="button" onClick={onRegenerateCode} aria-label="Новый код комнаты">
                    <span aria-hidden="true">↻</span>
                    Новый код
                  </button>
                </div>
              </>
            )}

            <button type="submit" className="club-entry__submit" disabled={!canSubmit}>
              {isCreate ? 'Создать комнату' : 'Войти в комнату'}
              <span aria-hidden="true">→</span>
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
