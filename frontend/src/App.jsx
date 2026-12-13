import { lazy, Suspense, useState, useEffect, useCallback } from 'react';
import { randomHex, useGameSocket } from './useGameSocket';
import { CHARACTERS } from './gamePresentation';
import { ConnectingScreen, LobbyScreen, WaitingForTable } from './RoomScreens';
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
  const [closedRoom, setClosedRoom] = useState(null);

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
  const handleRoomClosed = useCallback((code) => {
    setGuest((current) => current.room === code ? { ...current, room: null } : current);
    setCreatedCode((current) => current === code ? generateRoomCode() : current);
    setJoinCode((current) => current.trim().toUpperCase() === code ? '' : current);
    setClosedRoom(code);
    setResume(false);
    setScreen('login');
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
    onRoomClosed: handleRoomClosed,
  });

  const mySeat = state?.lobby.code === activeCode ? state.lobby.seats.find((seat) => seat.pid === state.me) : null;
  const closeRoom = status === 'open' && mySeat?.pid === state?.lobby.host_pid
    ? () => {
      if (window.confirm(`Закрыть комнату ${activeCode} для всех? Сохранённая игра и результаты этой комнаты будут удалены.`)) {
        actions.closeRoom();
      }
    } : undefined;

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
        onEnter={() => { setClosedRoom(null); setScreen('room'); }}
        resumeRoom={guest.room}
        onResume={() => { setClosedRoom(null); setResume(true); setScreen('room'); }}
        closedRoom={closedRoom}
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
          onCloseRoom={closeRoom}
      />
    );
  }

  return (
    <Suspense fallback={<WaitingForTable />}>
      <TableScreen
        state={state}
        actions={actions}
        error={error}
        connectionStatus={status}
        onExit={() => backToLogin(true)}
        onCloseRoom={closeRoom}
      />
    </Suspense>
  );
}
