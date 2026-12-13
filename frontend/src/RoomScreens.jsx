import { useState } from 'react';
import AvatarPortrait from './AvatarPortrait';
import ClubFrame from './ClubFrame';
import StandingsTable from './StandingsTable';
import { CHARACTERS, useTransientError } from './gamePresentation';
import './RoomScreens.css';

const connectionLabels = {
  connecting: 'Подключаемся к серверу…',
  reconnecting: 'Восстанавливаем связь…',
  open: 'Загружаем данные комнаты…',
  closed: 'Связь потеряна',
  error: 'Не удалось подключиться к серверу',
};

export function WaitingForTable() {
  return (
    <ClubFrame label="Загрузка игры" variant="club-room">
      <div className="club-entry__panel club-room__message" role="status">
        <p>Загружаем карточный клуб…</p>
      </div>
    </ClubFrame>
  );
}

export function ConnectingScreen({ status, error, code, onBack }) {
  const failed = error?.fatal || status === 'error' || status === 'closed';
  return (
    <ClubFrame label="Подключение к комнате" variant="club-room">
      <div className="club-entry__panel club-room__message">
        <h2>Комната <span>{code}</span></h2>
        <p role="status">
          <span className="club-room__connection-dot" data-state={failed ? 'offline' : 'waiting'} aria-hidden="true" />
          {error?.fatal ? 'Не удалось войти в комнату' : connectionLabels[status] || connectionLabels.connecting}
        </p>
        {error?.message && status !== 'open' && <p className="club-room__error" role="alert">{error.message}</p>}
        <button type="button" className="club-room__back" onClick={onBack}>← Назад</button>
      </div>
    </ClubFrame>
  );
}

export function LobbyScreen({ state, myPid, onPickChar, error, onStart, onBack, onCloseRoom }) {
  const { lobby } = state;
  const [copyStatus, setCopyStatus] = useState('');
  const visibleError = useTransientError(error, 6000);
  const isHost = myPid === lobby.host_pid;
  const startLabel = lobby.can_start ? 'Начать партию'
    : lobby.rules.pair_defense && ![4, 6].includes(lobby.seats.length) ? 'Для парной игры нужно 4 или 6 игроков'
    : lobby.seats.length < 2 ? 'Нужно минимум 2 игрока' : 'Ждём подключения игроков';

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(lobby.code);
      setCopyStatus('Код скопирован');
    } catch {
      setCopyStatus('Код можно выделить и скопировать вручную');
    }
  };

  return (
    <ClubFrame label="Лобби" variant="club-room">
      <div className="club-entry__panel club-room__lobby">
        <header className="club-room__invitation">
          <div>
            <h2>Код комнаты</h2>
            <div className="club-room__code">{lobby.code}</div>
          </div>
          <button type="button" className="club-room__back" onClick={copyCode}>Скопировать код</button>
          {copyStatus && <p className="club-room__copy-status" role="status">{copyStatus}</p>}
        </header>

        <section aria-labelledby="room-players">
          <h3 id="room-players">Игроки <span>{lobby.seats.length} / {lobby.max_players}</span></h3>
          <ul className="club-room__seats">
            {lobby.seats.map((seat) => {
              const char = CHARACTERS.find((item) => item.id === seat.char_id) || CHARACTERS[0];
              return (
                <li key={seat.pid} className="club-room__seat">
                  <AvatarPortrait char={char} />
                  <div className="club-room__seat-name">
                    <strong>{seat.name}</strong>
                    <small>{char.name}{seat.pid === lobby.host_pid ? ' · создатель' : ''}</small>
                  </div>
                  <span
                    className="club-room__connection-dot"
                    data-state={seat.connected ? 'online' : 'offline'}
                    aria-label={seat.connected ? 'На связи' : 'Нет связи'}
                    title={seat.connected ? 'На связи' : 'Нет связи'}
                    role="img"
                  />
                </li>
              );
            })}
            {Array.from({ length: Math.max(0, lobby.max_players - lobby.seats.length) }, (_, index) => (
              <li key={'empty-' + index} className="club-room__seat club-room__seat--empty">Ждём игрока…</li>
            ))}
          </ul>
        </section>

        <fieldset>
          <legend>Твой персонаж</legend>
          <div className="club-entry__avatars">
            {CHARACTERS.map((char) => {
              const owner = lobby.seats.find((seat) => seat.char_id === char.id);
              const mine = owner?.pid === myPid;
              const taken = Boolean(owner && !mine);
              return (
                <button
                  type="button"
                  key={char.id}
                  aria-pressed={mine}
                  disabled={taken}
                  title={taken ? 'Уже выбрал ' + owner.name : char.name}
                  onClick={() => { if (!mine) onPickChar(char.id); }}
                >
                  <AvatarPortrait char={char} />
                  <strong>{char.name}</strong>
                  <small>{taken ? 'занят' : mine ? 'твой' : char.origin}</small>
                </button>
              );
            })}
          </div>
        </fieldset>

        {(lobby.games_played || 0) > 0 && (
          <div className="club-room__standings">
            <StandingsTable standings={lobby.standings || []} myPid={myPid} />
          </div>
        )}
        {visibleError && <p className="club-room__error" role="alert">{visibleError.message}</p>}

        <div className="club-room__actions">
          <button type="button" className="club-room__back" onClick={onBack}>← Выйти</button>
          {isHost ? (
            <button type="button" className="club-entry__submit" disabled={!lobby.can_start} onClick={onStart}>
              {startLabel}<span aria-hidden="true">→</span>
            </button>
          ) : (
            <p role="status">Ждём, пока {lobby.host} начнёт партию…</p>
          )}
        </div>
        {onCloseRoom && <button type="button" className="club-room__close" onClick={onCloseRoom}>Закрыть комнату</button>}
      </div>
    </ClubFrame>
  );
}
