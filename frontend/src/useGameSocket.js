import { useState, useRef, useEffect, useCallback } from 'react';

/**
 * Соединение с игровым сервером.
 *
 * Адрес сервера берётся из того же хоста, откуда открыт сайт — благодаря этому
 * с телефона можно зайти на http://192.168.x.x:5173 и WebSocket сам подключится
 * к http://192.168.x.x:8000, без правки конфигов.
 */
export function serverBase() {
  // На проде фронт и бэкенд живут на РАЗНЫХ доменах, поэтому адрес сервера
  // задаётся переменной окружения при сборке (VITE_SERVER_URL).
  // Локально её нет — тогда берём текущий хост и порт 8000, чтобы работал
  // заход с телефона по IP без правки конфигов.
  const explicit = import.meta.env.VITE_SERVER_URL;
  if (explicit) {
    return explicit.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }
  const host = window.location.hostname;
  const port = import.meta.env.VITE_WS_PORT || '8000';
  return `${host}:${port}`;
}

// Защищённое соединение нужно всегда, когда сам сервер под HTTPS —
// браузер заблокирует обычный ws:// со страницы, открытой по https://
export function wsProtocol() {
  const explicit = import.meta.env.VITE_SERVER_URL;
  if (explicit) return explicit.startsWith('https://') ? 'wss' : 'ws';
  return window.location.protocol === 'https:' ? 'wss' : 'ws';
}

export function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function useGameSocket({ code, name, charId, maxPlayers, translatable, pairDefense, mode, token, enabled, onSnapshot, onRoomClosed }) {
  const [state, setState] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | connecting | open | closed | error
  const [error, setError] = useState(null);
  const [lastEvent, setLastEvent] = useState(null);
  const [latency, setLatency] = useState(null);
  const socketRef = useRef(null);
  const activeState = useRef(null);
  const shouldRun = enabled && code && name;

  useEffect(() => {
    if (!shouldRun) return undefined;

    let closedByUs = false;
    let fatal = false;
    let established = false;
    let attempt = 0;
    let retry;
    let watchdog;
    let lastMessage = 0;
    activeState.current = null;

    const connect = () => {
      clearTimeout(retry);
      setStatus(established ? 'reconnecting' : 'connecting');
      const ws = new WebSocket(`${wsProtocol()}://${serverBase()}/ws/room/${encodeURIComponent(code)}/`);
      socketRef.current = ws;
      const current = () => !closedByUs && socketRef.current === ws;
      const finishClosedRoom = () => {
        fatal = true;
        activeState.current = null;
        setState(null);
        setStatus('closed');
        onRoomClosed(code);
      };
      lastMessage = Date.now();
      const armWatchdog = (delay) => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { if (current()) ws.close(); }, delay);
      };
      armWatchdog(15000);

      ws.onopen = () => {
        if (!current()) return;
        ws.send(JSON.stringify({ action: 'join', mode: established ? 'resume' : mode, token,
          name, char: charId, max: maxPlayers, translatable, pair: pairDefense }));
      };

      ws.onmessage = (evt) => {
        if (!current()) return;
        let msg;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }
        lastMessage = Date.now();
        if (msg.type === 'room_closed') {
          finishClosedRoom();
          return;
        }
        armWatchdog(65000);
        if (msg.type === 'ping') {
          // Отвечаем сразу — иначе прокси между странами оборвёт «тихое» соединение
          ws.send(JSON.stringify({ action: 'pong', t: msg.t }));
          return;
        }
        if (msg.type === 'latency') {
          setLatency(msg.ms);
          return;
        }
        if (msg.type === 'state') {
          if (!established || activeState.current === null) setError(null);
          established = true;
          attempt = 0;
          activeState.current = msg;
          setStatus('open');
          setState(msg);
          onSnapshot(msg);
          if (msg.last_event) setLastEvent({ ...msg.last_event, at: Date.now() });
        } else if (msg.type === 'error') {
          setError({ message: msg.message, at: Date.now(), fatal: !!msg.fatal });
          if (msg.fatal) fatal = true;
        }
      };

      ws.onclose = ({ code: closeCode }) => {
        if (!current()) return;
        clearTimeout(watchdog);
        socketRef.current = null;
        activeState.current = null;
        if (fatal) {
          setStatus('closed');
          return;
        }
        if (closeCode === 4010) {
          finishClosedRoom();
          return;
        }
        if (closeCode === 4009) {
          fatal = true;
          setError({ message: 'Партия открыта в другой вкладке.', fatal: true, at: Date.now() });
        }
        setStatus(fatal ? 'closed' : 'reconnecting');
        if (fatal) return;
        attempt = Math.min(attempt + 1, 6);
        const delay = Math.min(1000 * 2 ** (attempt - 1), 15000);
        retry = setTimeout(connect, delay * (0.75 + Math.random() * 0.25));
      };
    };

    const wake = () => {
      if (fatal || document.visibilityState === 'hidden') return;
      const ws = socketRef.current;
      if (!ws) connect();
      else if (ws.readyState === WebSocket.OPEN && Date.now() - lastMessage > 32000) ws.close();
    };
    retry = setTimeout(() => {
      setState(null);
      setError(null);
      setLastEvent(null);
      setLatency(null);
      connect();
    }, 0);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);

    return () => {
      closedByUs = true;
      clearTimeout(retry);
      clearTimeout(watchdog);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      socketRef.current?.close();
      socketRef.current = null;
      activeState.current = null;
    };
  }, [shouldRun, code, name, charId, maxPlayers, translatable, pairDefense, mode, token, onSnapshot, onRoomClosed]);

  const send = useCallback((payload) => {
    const ws = socketRef.current;
    const snapshot = activeState.current;
    if (snapshot && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ ...payload, command_id: randomHex(16), game_id: snapshot.game?.game_id ?? null }));
    }
  }, []);

  const actions = {
    leave: () => send({ action: 'leave' }),
    closeRoom: () => send({ action: 'close_room' }),
    start: () => send({ action: 'start' }),
    restart: () => send({ action: 'restart' }),
    // смена персонажа в лобби — сервер отклонит, если его уже взяли
    setChar: (char) => send({ action: 'set_char', char }),
    attack: (card) => send({ action: 'attack', card }),
    defend: (card, slot) => send({ action: 'defend', card, slot }),
    translate: (card) => send({ action: 'translate', card }),
    showTrump: (card) => send({ action: 'show_trump', card }),
    take: () => send({ action: 'take' }),
    ready: () => send({ action: 'ready' }),
    unready: () => send({ action: 'unready' }),
  };

  return { state, status, error, lastEvent, latency, send, actions };
}
