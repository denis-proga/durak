import { lazy, Suspense, useState, useEffect, useCallback } from 'react';
import { randomHex, useGameSocket } from './useGameSocket';
import { C, CHARACTERS, primaryButton, useTransientError, useViewport } from './gamePresentation';
import StandingsTable from './StandingsTable';
import AvatarPortrait from './AvatarPortrait';
import LoginScreen from './LoginScreen';

const TableScreen = lazy(() => import('./TableScreen'));

function useMobileViewportFix() {
  useEffect(() => {
    let meta = document.querySelector('meta[name="viewport"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'viewport';
      document.head.appendChild(meta);
    }
    const prevContent = meta.content;
    meta.content =
      'width=device-width, initial-scale=1, viewport-fit=cover';

    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';
    document.body.style.margin = '0';

    return () => {
      meta.content = prevContent;
      document.body.style.overflow = prevOverflow;
      document.body.style.overscrollBehavior = prevOverscroll;
    };
  }, []);
}

function useGoogleFonts() {
  useEffect(() => {
    if (document.getElementById('durak-fonts')) return;
    const link = document.createElement('link');
    link.id = 'durak-fonts';
    link.rel = 'stylesheet';
    link.href =
      'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap';
    document.head.appendChild(link);
  }, []);
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // без похожих символов (0/O, 1/I)
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

const GUEST_STORAGE_KEY = 'durak.guest.v1';

function saveGuest(guest) {
  try { localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(guest)); }
  catch { /* The current tab can still use its in-memory guest profile. */ }
}

function loadGuest() {
  try {
    const saved = JSON.parse(localStorage.getItem(GUEST_STORAGE_KEY) || 'null');
    if (typeof saved?.token === 'string' && /^[0-9a-f]{64}$/.test(saved.token)) return saved;
  } catch { /* Start a new guest profile if storage is unavailable or invalid. */ }
  const guest = { token: randomHex(32), name: '', charId: CHARACTERS[0].id, room: null };
  saveGuest(guest);
  return guest;
}

// ============ ГЛАВНЫЙ КОМПОНЕНТ ============
export default function DurakApp() {
  useGoogleFonts();
  useMobileViewportFix();
  const [guest, setGuest] = useState(loadGuest);
  const [screen, setScreen] = useState('login');
  const [nickname, setNickname] = useState(guest.name);
  const [mode, setMode] = useState('create'); // 'create' | 'join'
  const [playerCount, setPlayerCount] = useState(4);
  const [translatable, setTranslatable] = useState(true);
  const [pairDefense, setPairDefense] = useState(false);
  const [createdCode, setCreatedCode] = useState(generateRoomCode);
  const [joinCode, setJoinCode] = useState('');
  const [characterId, setCharacterId] = useState(guest.charId);
  const [resume, setResume] = useState(false);

  const activeCode = (resume ? guest.room || '' : mode === 'create' ? createdCode : joinCode).trim().toUpperCase();
  const rememberSeat = useCallback((snapshot) => {
    const seat = snapshot.lobby.seats.find((entry) => entry.pid === snapshot.me);
    if (!seat) return;
    setGuest((current) => {
      const { name, char_id: charId } = seat;
      const room = snapshot.lobby.code;
      return current.name === name && current.charId === charId && current.room === room
        ? current : { ...current, name, charId, room };
    });
  }, []);
  useEffect(() => saveGuest(guest), [guest]);

  const { state, status, error, actions } = useGameSocket({
    code: activeCode,
    name: resume ? guest.name : nickname.trim(),
    charId: characterId,
    maxPlayers: playerCount,
    translatable,
    pairDefense,
    mode: resume ? 'resume' : mode,
    token: guest.token,
    enabled: screen !== 'login',
    onSnapshot: rememberSeat,
  });

  const mySeat = state?.lobby.code === activeCode ? state.lobby.seats.find((seat) => seat.pid === state.me) : null;

  const backToLogin = (leave = false) => {
    if (leave) actions.leave();
    if ((leave && state?.in_lobby) || (resume && error?.fatal && !state && status === 'closed')) {
      setGuest((current) => ({ ...current, room: null }));
    }
    setNickname(guest.name || nickname);
    setCharacterId(guest.charId || characterId);
    setResume(false);
    setScreen('login');
  };

  if (screen === 'login') {
    return (
      <LoginScreen
        nickname={nickname}
        setNickname={setNickname}
        mode={mode}
        setMode={setMode}
        playerCount={playerCount}
        setPlayerCount={setPlayerCount}
        translatable={translatable}
        setTranslatable={setTranslatable}
        pairDefense={pairDefense}
        setPairDefense={setPairDefense}
        createdCode={createdCode}
        onRegenerateCode={() => setCreatedCode(generateRoomCode())}
        joinCode={joinCode}
        setJoinCode={setJoinCode}
        characterId={characterId}
        setCharacterId={setCharacterId}
        onEnter={() => setScreen('room')}
        resumeRoom={guest.room}
        onResume={() => { setResume(true); setScreen('room'); }}
      />
    );
  }

  // ждём первый пакет состояния от сервера
  if (!mySeat) {
    return (
      <ConnectingScreen
        status={status}
        error={error}
        code={activeCode}
        onBack={() => backToLogin()}
      />
    );
  }

  if (state.in_lobby) {
    return (
      <LobbyScreen
          state={state}
          myPid={state.me}
          onPickChar={actions.setChar}
          error={error}
          onStart={actions.start}
          onBack={() => backToLogin(true)}
      />
    );
  }

  return (
    <Suspense fallback={<CenteredCard>Загружаем карточный клуб…</CenteredCard>}>
      <TableScreen
        state={state}
        actions={actions}
        error={error}
        connectionStatus={status}
        onExit={() => backToLogin(true)}
      />
    </Suspense>
  );
}

// ============ ЭКРАН ПОДКЛЮЧЕНИЯ ============
function ConnectingScreen({ status, error, code, onBack }) {
  const fatal = error?.message && status !== 'open';
  return (
    <CenteredCard>
      <h2 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 26, margin: 0, color: C.ink }}>
        Комната {code}
      </h2>
      <p style={{ color: C.inkSoft, fontSize: 13, marginTop: 8 }}>
        {status === 'connecting' && 'Подключаемся к серверу…'}
        {status === 'reconnecting' && 'Восстанавливаем связь…'}
        {status === 'open' && 'Соединение установлено, ждём данные…'}
        {status === 'closed' &&
            (error?.fatal
                ? 'Не удалось войти в комнату'
                : 'Связь потеряна, пробуем переподключиться…')}
        {status === 'error' && 'Не удалось подключиться к серверу'}
      </p>
      {fatal && (
        <p style={{ color: C.crimson, fontSize: 12, marginTop: 10 }}>{error.message}</p>
      )}
      {(status === 'error' || status === 'closed' || status === 'reconnecting') && (
        <p style={{ color: C.inkSoft, fontSize: 11, marginTop: 12 }}>
          Проверь, что сервер запущен: <code>python manage.py runserver 0.0.0.0:8000</code>
        </p>
      )}
      <button onClick={onBack} style={{ ...primaryButton, marginTop: 18 }}>
        Назад
      </button>
    </CenteredCard>
  );
}

// ============ ЛОББИ ============
function LobbyScreen({ state, myPid, onPickChar, error, onStart, onBack }) {
  const { lobby } = state;
  const visibleError = useTransientError(error, 6000);
  const mySeat = lobby.seats.find((s) => s.pid === state.me);
  const isHost = mySeat?.pid === lobby.host_pid;
  const startLabel = lobby.can_start ? 'Начать партию'
    : lobby.rules.pair_defense && ![4, 6].includes(lobby.seats.length) ? 'Для парной игры нужно 4 или 6 игроков'
    : lobby.seats.length < 2 ? 'Нужно минимум 2 игрока' : 'Ждём подключения игроков';

  const copyCode = () => {
    navigator.clipboard?.writeText(lobby.code);
  };

  return (
    <CenteredCard>
      <div style={{ textAlign: 'center' }}>
        <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, color: C.inkSoft, margin: 0 }}>
          Код комнаты
        </p>
        <div
          onClick={copyCode}
          style={{
            fontFamily: "'Cormorant Garamond', serif",
            fontSize: 42,
            fontWeight: 700,
            letterSpacing: 8,
            color: C.ink,
            cursor: 'pointer',
            margin: '2px 0 4px',
          }}
        >
          {lobby.code}
        </div>
        <p style={{ fontSize: 11, color: C.inkSoft, margin: 0 }}>нажми, чтобы скопировать</p>
      </div>

      <div style={{ margin: '20px 0 8px', fontSize: 12, fontWeight: 600, color: C.inkSoft }}>
        Игроки ({lobby.seats.length}/{lobby.max_players})
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        {lobby.seats.map((s) => {
          const ch = CHARACTERS.find((c) => c.id === s.char_id) || CHARACTERS[0];
          return (
            <div
              key={s.pid}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '8px 12px',
                borderRadius: 10,
                background: '#FBF6E9',
                border: `1.5px solid ${s.connected ? C.gold : '#C0392B'}`,
                opacity: s.connected ? 1 : 0.6,
              }}
            >
              <AvatarPortrait char={ch} />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.ink }}>
                  {s.name}
                  {s.pid === lobby.host_pid && (
                    <span style={{ fontSize: 10, color: C.inkSoft, marginLeft: 6 }}>· создатель</span>
                  )}
                </div>
                <div style={{ fontSize: 10, color: s.connected ? C.inkSoft : '#C0392B' }}>
                  {s.connected ? ch.name : 'нет связи'}
                </div>
              </div>
            </div>
          );
        })}
        {Array.from({ length: Math.max(0, lobby.max_players - lobby.seats.length) }).map((_, i) => (
          <div
            key={`empty${i}`}
            style={{
              padding: '14px 12px',
              borderRadius: 10,
              border: `1.5px dashed rgba(26,20,16,0.25)`,
              fontSize: 12,
              color: C.inkSoft,
              textAlign: 'center',
            }}
          >
            Ждём игрока…
          </div>
        ))}
      </div>

      <div style={{ margin: '18px 0 8px', fontSize: 12, fontWeight: 600, color: C.inkSoft }}>
        Твой персонаж
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 7 }}>
        {CHARACTERS.map((ch) => {
          const owner = lobby.seats.find((s) => s.char_id === ch.id);
          const mine = owner && owner.pid === myPid;
          const taken = owner && !mine;
          return (
              <button
                  key={ch.id}
                  disabled={taken}
                  onClick={() => !taken && !mine && onPickChar(ch.id)}
                  title={taken ? `Уже выбрал ${owner.name}` : ch.name}
                  style={{
                    padding: '9px 4px 7px',
                    borderRadius: 9,
                    border: `2px solid ${mine ? C.gold : 'rgba(26,20,16,0.15)'}`,
                    background: mine ? 'rgba(201,162,39,0.18)' : '#FBF6E9',
                    cursor: taken ? 'not-allowed' : 'pointer',
                    opacity: taken ? 0.35 : 1,
                    filter: taken ? 'grayscale(1)' : 'none',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 4,
                    fontFamily: "'Inter', sans-serif",
                  }}
              >
                <AvatarPortrait char={ch} />
                <span style={{ fontSize: 11, fontWeight: 700, color: C.ink }}>{ch.name}</span>
                <span style={{ fontSize: 9, color: taken ? '#8C1F28' : C.inkSoft }}>
                {taken ? `занят · ${owner.name}` : mine ? 'твой' : ch.origin}
              </span>
              </button>
          );
        })}
      </div>

      {(lobby.games_played || 0) > 0 && (
        <div style={{ marginTop: 16 }}>
          <StandingsTable standings={lobby.standings || []} myPid={state.me} />
        </div>
      )}

      {visibleError && (
        <p style={{ color: '#C0392B', fontSize: 12, marginTop: 12, textAlign: 'center' }}>
          {visibleError.message}
        </p>
      )}

      {isHost ? (
        <button
          onClick={onStart}
          disabled={!lobby.can_start}
          style={{
            ...primaryButton,
            marginTop: 18,
            opacity: lobby.can_start ? 1 : 0.5,
            cursor: lobby.can_start ? 'pointer' : 'not-allowed',
          }}
        >
          {startLabel}
        </button>
      ) : (
        <p style={{ textAlign: 'center', color: C.inkSoft, fontSize: 12, marginTop: 18 }}>
          Ждём, пока {lobby.host} начнёт партию…
        </p>
      )}

      <button
        onClick={onBack}
        style={{ ...primaryButton, marginTop: 8, background: 'transparent', color: C.inkSoft, boxShadow: 'none' }}
      >
        Выйти
      </button>
    </CenteredCard>
  );
}

// Таблица званий: у кого сколько погонов заработано за сессию
function CenteredCard({ children }) {
  const { isMobile } = useViewport();
  return (
    <div
      style={{
        height: '100dvh',
        width: '100%',
        background: `radial-gradient(ellipse at 50% 30%, ${C.woodLight} 0%, ${C.wood} 55%, ${C.ink} 100%)`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: "'Inter', sans-serif",
        padding: isMobile ? 12 : 24,
        overflowY: 'auto',
        WebkitOverflowScrolling: 'touch',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 400,
          background: `linear-gradient(180deg, ${C.parchment}, ${C.parchmentDark})`,
          borderRadius: 18,
          border: `2px solid ${C.gold}`,
          boxShadow: '0 20px 60px rgba(0,0,0,0.55)',
          padding: isMobile ? '22px 18px' : '30px 26px',
          margin: 'auto',
        }}
      >
        {children}
      </div>
    </div>
  );
}
