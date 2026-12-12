import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import * as THREE from 'three';
import { C, CHARACTERS, primaryButton, useTransientError, useViewport } from './gamePresentation';
import StandingsTable from './StandingsTable';
import { addClubEnvironment } from './clubScene';
import { makeSeatedAvatar } from './clubAvatars';
import { cardGeometry } from './cardGeometry';

export default function TableScreen({ state, actions, error, connectionStatus, onExit }) {
  const { isMobile, isShort } = useViewport();
  const visibleError = useTransientError(error, 3200);
  const mountRef = useRef(null);
  const sceneApiRef = useRef({});
  const gyroState = useRef({ supported: false, calibrated: false, gamma0: 0, beta0: 0, dYaw: 0, dPitch: 0, targetYaw: 0, targetPitch: 0 });
  const dragState = useRef({ dragging: false, lastX: 0, lastY: 0, isThrow: false });
  const throwStart = useRef({ x: 0, y: 0 });

  const game = state.game;
  const myPid = state.me;
  const roomCode = state.lobby.code;
  const rules = game.rules;

  // ---- Разворачиваем серверное состояние в удобный вид ----
  // Места поворачиваем так, чтобы ТЫ всегда сидел на позиции 0 (лицом к столу),
  // а остальные располагались вокруг в правильном порядке хода.
  const myServerIndex = Math.max(0, game.players.findIndex((p) => p.pid === myPid));
  const players = game.players.map((_, i) => {
    const src = game.players[(myServerIndex + i) % game.players.length];
    const char = CHARACTERS.find((c) => c.id === src.char_id) || CHARACTERS[i % CHARACTERS.length];
    return {
      id: src.pid,
      pid: src.pid,
      name: src.name,
      isYou: src.pid === myPid,
      cardCount: src.card_count,
      connected: src.connected,
      isOut: src.is_out,
      team: src.team,
      char,
    };
  });

  const hand = (game.my_hand || []).map((c, i) => ({
    ...c,
    id: `${c.rank}${c.suit}`,
    idx: i,
    red: c.suit === '♥' || c.suit === '♦',
  }));
  const handRef = useRef([]);

  const legalKeys = new Set((game.my_legal_cards || []).map((c) => `${c.rank}${c.suit}`));
  const iAmDefender = game.defender === myPid;
  const iAmAttacker = game.attacker === myPid;
  const defenderName = game.players.find((p) => p.pid === game.defender)?.name || '';
  const attackerName = game.players.find((p) => p.pid === game.attacker)?.name || '';
  const readySet = new Set(game.passed || []);
  const iAmReady = readySet.has(myPid);
  const paused = game.paused || connectionStatus !== 'open';
  // Сервер придерживает итог несколько секунд, чтобы последние карты
  // успели полежать на столе. Пока флаг стоит — экран результата не показываем.
  const resultPending = game.result_pending === true;
  const finished = game.phase === 'finished' && !resultPending;
  const loserPids = state.last_event?.kind === 'game_over' ? state.last_event.loser_pids || [] : [];
  const loserNames = players.filter((player) => loserPids.includes(player.pid)).map((player) => player.name);
  // в парном режиме проигрывают оба — не только тот, кто взял последние карты
  const iLost = game.loser === myPid || loserPids.includes(myPid);
  // Игрок сбросил все карты и вышел из партии — он больше не участвует
  // в текущей раздаче, только наблюдает за оставшимися.
  const iAmOut = game.players.find((p) => p.pid === myPid)?.is_out === true;

  const cardRefs = useRef([]);
  // Перевод мгновенно передаёт роль защищающегося дальше, поэтому второе
  // нажатие прилетало бы на сервер уже не от защищающегося и возвращало
  // ошибку "Переводить может только защищающийся". Гасим повторы.
  const actionGuardRef = useRef(0);
  const [selectedIndex, setSelectedIndex] = useState(null);

  // Сцена должна пересобираться ТОЛЬКО когда реально меняется состав стола,
  // а не на каждое обновление состояния — иначе карты со стола стираются.
  const seatSignature = players.map((p) => `${p.pid}:${p.char.id}`).join('|');
  const playersRef = useRef(players);
  useLayoutEffect(() => { playersRef.current = players; }, [players]);
  const [sceneVersion, setSceneVersion] = useState(0);
  const selectedRef = useRef(null);
  useEffect(() => {
    selectedRef.current = selectedIndex;
  }, [selectedIndex]);

  const [hoverIndex, setHoverIndex] = useState(null);
  const hoverIndexRef = useRef(null);
  // какую карту на столе игрок сейчас целится побить
  const targetSlotRef = useRef(null);
  const defenderRef = useRef(false);

  const [standing, setStanding] = useState(false);
  const standingRef = useRef(false);
  useEffect(() => {
    standingRef.current = standing;
  }, [standing]);

  const [shownTrumpCard, setShownTrumpCard] = useState(null);
  const [beatBanner, setBeatBanner] = useState(false);
  const prevTableLen = useRef(0);
  const prevDeck = useRef(game.deck_count);
  const [tookBanner, setTookBanner] = useState(null);
  const boutBannerTimers = useRef([]);

  // Тикаем раз в секунду, пока кто-то отключён — иначе таймер ожидания замрёт
  const [waitingSeconds, setWaitingSeconds] = useState(null);
  const waiting = state.lobby?.waiting;
  useEffect(() => {
    if (!waiting) return undefined;
    const deadline = Date.now() + waiting.seconds_left * 1000;
    const update = () => setWaitingSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [waiting]);

  // ---- Синхронизация 3D-сцены с состоянием сервера ----
  const prevGameId = useRef(null);
  const prevMotionId = useRef(state.motion_event?.id);
  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api.syncTable) return;
    const players = playersRef.current;

    // Новая партия (в том числе «Ещё партию») — старый стол нужно снести
    // полностью, иначе карты прошлой раздачи копятся горой на новой.
    if (game.game_id && prevGameId.current !== null && prevGameId.current !== game.game_id) {
      api.resetTable?.();
    }
    prevGameId.current = game.game_id ?? prevGameId.current;

    // настоящий козырь и реальный остаток колоды
    if (game.trump_card) {
      api.setTrump?.(game.trump_card.rank, game.trump_card.suit);
    }
    api.setDeckCount?.(game.deck_count);

    // позиция того, кто ходит (для анимации вылета карты)
    const attackerLocalIdx = players.findIndex((p) => p.pid === game.attacker);
    const fromPos = api.seatPosition?.(attackerLocalIdx >= 0 ? attackerLocalIdx : 0);

    // зона считается относительно НАШЕЙ раскладки мест
    const gapLocal =
      (game.gap_index - myServerIndex + game.players.length) % game.players.length;

    // реальное место защищающегося — сервер уже пропускает вышедших игроков
    // при выборе следующего, поэтому это может быть НЕ соседнее место
    const defenderLocalIdx = players.findIndex((p) => p.pid === game.defender);

    // Кто забрал карты — берём ИЗ СОБЫТИЯ сервера, а не из defender_took:
    // сервер выполняет взятие и закрытие захода одним сообщением, поэтому
    // флаг defender_took до клиента в положении true просто не доезжает.
    const ev = state.last_event;
    const motion = state.motion_event;
    if (motion && motion.id !== prevMotionId.current) {
      prevMotionId.current = motion.id;
      api.animatePlayer?.(motion.pid, motion.kind);
    }
    const tookNow = ev?.kind === 'bout_over' && ev.took === true;
    const takerLocalIdx = tookNow ? players.findIndex((p) => p.pid === ev.taker) : -1;
    const takerPos = takerLocalIdx >= 0 ? api.seatPosition?.(takerLocalIdx) : null;

    api.syncTable(game.table, gapLocal, fromPos, takerPos, defenderLocalIdx >= 0 ? defenderLocalIdx : null);

    // стол опустел — показываем «БИТО» только если карты действительно отбили
    if (prevTableLen.current > 0 && game.table.length === 0 && game.phase !== 'finished') {
      boutBannerTimers.current.forEach(clearTimeout);
      boutBannerTimers.current = [
        setTimeout(() => {
          setTookBanner(tookNow ? ev.taker_name || '' : null);
          setBeatBanner(!tookNow);
        }, 0),
        setTimeout(() => { setTookBanner(null); setBeatBanner(false); }, tookNow ? 1300 : 1100),
      ];
    }
    prevTableLen.current = game.table.length;

    // колода уменьшилась — показываем подбор карт
    if (game.deck_count < prevDeck.current) {
      const drawn = prevDeck.current - game.deck_count;
      const perSeat = players.map((p, i) => ({
        seatIndex: i,
        count: Math.max(1, Math.round(drawn / players.length)),
      }));
      api.dealCards?.(perSeat);
    }
    prevDeck.current = game.deck_count;
  }, [game, myServerIndex, sceneVersion, state.last_event, state.motion_event]);
  useEffect(() => () => boutBannerTimers.current.forEach(clearTimeout), []);

  // показ козыря другим игроком
  const trumpBannerTimeoutRef = useRef(null);
  useEffect(() => {
    const ev = state.last_event;
    if (ev?.kind === 'show_trump' && ev.card) {
      const card = {
        ...ev.card,
        by: ev.by,
        red: ev.card.suit === '♥' || ev.card.suit === '♦',
      };
      // Раньше здесь была очистка через return () => clearTimeout(t) — но эффект
      // перезапускается на КАЖДОЕ новое сообщение сервера, и если событие
      // приходило раньше, чем истекали 2.4с, таймер отменялся, а баннер
      // так и оставался висеть до конца игры. Теперь таймер не зависит
      // от последующих обновлений и всегда успевает сработать.
      trumpBannerTimeoutRef.current?.forEach(clearTimeout);
      trumpBannerTimeoutRef.current = [setTimeout(() => setShownTrumpCard(card), 0),
        setTimeout(() => setShownTrumpCard(null), 2400)];
    } else if (ev?.kind === 'bout_over' || ev?.kind === 'game_over' || ev?.kind === 'start' || ev?.kind === 'restart') {
      trumpBannerTimeoutRef.current?.forEach(clearTimeout);
      trumpBannerTimeoutRef.current = [setTimeout(() => setShownTrumpCard(null), 0)];
    }
  }, [state.last_event]);

  // На случай смены партии/выхода из комнаты баннер не должен пережить размонтирование
  useEffect(() => () => trumpBannerTimeoutRef.current?.forEach(clearTimeout), []);

  const toggleReady = useCallback(() => {
    if (iAmReady) actions.unready();
    else actions.ready();
  }, [iAmReady, actions]);

  const handleTranslate = () => {
    const idx = selectedRef.current;
    const card = idx !== null ? handRef.current[idx] : null;
    if (!card) return;
    const now = Date.now();
    if (now - actionGuardRef.current < 900) return;
    actionGuardRef.current = now;
    actions.translate({ rank: card.rank, suit: card.suit });
    setSelectedIndex(null);
  };

  const handleShowTrump = () => {
    const idx = selectedRef.current;
    const card = idx !== null ? handRef.current[idx] : null;
    if (!card) return;
    const now = Date.now();
    if (now - actionGuardRef.current < 900) return;
    actionGuardRef.current = now;
    actions.showTrump({ rank: card.rank, suit: card.suit });
    setSelectedIndex(null);
  };

  const handleTake = useCallback(() => actions.take(), [actions]);

  const toggleStand = useCallback(() => {
    setStanding((prev) => {
      const next = !prev;
      sceneApiRef.current.setStanding?.(next);
      return next;
    });
  }, []);

  // Сыграть карту: если ты защищаешься — бьём первый неотбитый слот,
  // иначе это атака/подкидывание. Правомерность проверит сервер.
  const playCardRef = useRef(() => {});
  useLayoutEffect(() => {
    defenderRef.current = iAmDefender;
    playCardRef.current = (card, targetSlot) => {
      const payload = { rank: card.rank, suit: card.suit };
      if (iAmDefender) {
        const slot = targetSlot ?? game.table.findIndex((entry) => !entry.defense);
        actions.defend(payload, slot < 0 ? 0 : slot);
      } else {
        actions.attack(payload);
      }
    };
  }, [actions, game.table, iAmDefender]);

  // Свой порядок карт в руке. Храним ИМЕНА карт, а не индексы:
  // индексы сбивались при каждом обновлении с сервера, из-за чего
  // визуальный порядок расходился с реальными картами.
  const [cardOrder, setCardOrder] = useState([]);

  const orderedHand = (() => {
    const byKey = new Map(hand.map((card) => [card.id, card]));
    const result = [];
    // сначала карты в сохранённом игроком порядке
    cardOrder.forEach((key) => {
      const card = byKey.get(key);
      if (card) {
        result.push(card);
        byKey.delete(key);
      }
    });
    // затем всё, что пришло нового (добор) — в конец
    byKey.forEach((card) => result.push(card));
    return result;
  })();

  // ВАЖНО: жесты работают с индексами ОТОБРАЖАЕМОЙ руки,
  // поэтому ref должен указывать именно на неё, а не на порядок сервера.
  useLayoutEffect(() => { handRef.current = orderedHand; }, [orderedHand]);

  // ---- Что мне реально разрешено прямо сейчас ----
  // Сервер сам сообщает, вправе ли я подкидывать. В парном режиме перевод
  // посреди захода передаёт это право ДРУГОЙ команде — без проверки половина
  // стола продолжала жать кнопки, которые сервер отклоняет.
  const iCanThrowIn = game.can_throw_in === true;
  const selectedCard = selectedIndex !== null ? orderedHand[selectedIndex] : null;
  // Перевести можно, только пока на столе ничего не отбито, и только картой
  // того же достоинства, что первая карта атаки.
  const nothingBeaten = game.table.length > 0 && !game.table.some((s) => s.defense);
  const translateRank = game.table.length ? game.table[0].attack.rank : null;
  const canTranslate =
    iAmDefender &&
    !game.defender_took &&
    nothingBeaten &&
    !!selectedCard &&
    selectedCard.rank === translateRank;
  const canShowTrump =
    canTranslate &&
    selectedCard.suit === game.trump_suit &&
    !(game.trump_shown_by || []).includes(myPid);

  const orderRef = useRef(() => {});
  useLayoutEffect(() => {
    orderRef.current = (from, to) => {
      const keys = orderedHand.map((c) => c.id);
      if (from < 0 || to < 0 || from >= keys.length || to >= keys.length) return;
      [keys[from], keys[to]] = [keys[to], keys[from]];
      setCardOrder(keys);
    };
  }, [orderedHand]);

  const onCardPointerDown = (index, e) => {
    if (standingRef.current) return; // играть можно только сидя
    setSelectedIndex((prev) => (prev === index ? null : index));
    selectedRef.current = index;
    dragState.current.dragging = true;
    dragState.current.isThrow = true;
    throwStart.current = { x: e.clientX, y: e.clientY };
  };

  // ---- Гироскоп ОТКЛЮЧЁН намеренно ----
  // На Android датчики ориентации часто дают дёрганые/неоткалиброванные
  // значения (в отличие от iOS, где либо разрешение не выдано и включался
  // тот же плавный свайв пальцем, либо сенсор стабильнее). Чтобы поведение
  // было ОДИНАКОВЫМ на всех телефонах и совпадало с управлением мышью на
  // ноуте, камера теперь поворачивается ТОЛЬКО пальцем/мышью — везде один
  // и тот же код (onPointerMove ниже), без зависимости от кривых сенсоров.
  const handleOrientation = useCallback(() => {}, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const scene = new THREE.Scene();
    let disposed = false;
    scene.background = new THREE.Color(C.ink);
    scene.fog = new THREE.Fog('#161615', 9, 21);

    const camera = new THREE.PerspectiveCamera(54, mount.clientWidth / mount.clientHeight, 0.1, 50);
    camera.rotation.order = 'YXZ';

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    const maxPixelRatio = () => Math.min(window.devicePixelRatio || 1, mount.clientWidth < 740 ? 1.35 : 1.8);
    let pixelRatio = maxPixelRatio();
    renderer.setPixelRatio(pixelRatio);
    const fitViewport = () => {
      camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      const vertical = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(20)) / camera.aspect));
      camera.fov = THREE.MathUtils.clamp(vertical, 54, 80);
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    fitViewport();
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    mount.appendChild(renderer.domElement);

    // ---- Зоны розыгрыша: промежутки МЕЖДУ соседними игроками ----
    // Зона i лежит между игроком i и игроком i+1. Атака i→i+1 и все подкидывания идут в зону i.
    const PLAYER_COUNT = playersRef.current.length;
    const R_SEAT = 3.35;
    addClubEnvironment(scene, PLAYER_COUNT, R_SEAT);
    const R_GAP = 1.95; // радиус, на котором лежат карты — ближе к краю, чем центр стола
    const GAP_ZONES = Array.from({ length: PLAYER_COUNT }, (_, i) => {
      const gapAngle = -((i + 0.5) / PLAYER_COUNT) * Math.PI * 2;
      const cx = Math.sin(gapAngle) * R_GAP;
      const cz = Math.cos(gapAngle) * R_GAP;
      // 6 слотов внутри зоны: 3 в ряд × 2 ряда, развёрнутые по касательной к столу
      const slots = [];
      const tangentX = Math.cos(gapAngle);
      const tangentZ = -Math.sin(gapAngle);
      const radialX = Math.sin(gapAngle);
      const radialZ = Math.cos(gapAngle);
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          const t = (col - 1) * 0.58;
          const r = (row === 0 ? 0.38 : -0.38);
          slots.push(
            new THREE.Vector3(cx + tangentX * t + radialX * r, 0.26, cz + tangentZ * t + radialZ * r)
          );
        }
      }
      return { index: i, angle: gapAngle, center: new THREE.Vector3(cx, 0.26, cz), slots, cards: [] };
    });

    // ---- Динамическая зона: строится под РЕАЛЬНУЮ пару атакующий-защищающийся ----
    // Раньше зона бралась из фиксированного массива по месту атакующего, и если
    // сосед справа от него вышел из игры, зона всё равно рисовалась у ЕГО места,
    // а не там, где реально сидит защищающийся. Теперь угол зоны — это середина
    // дуги между двумя РЕАЛЬНЫМИ участниками розыгрыша, кто бы ни выбыл между ними.
    const zoneCache = new Map();
    const seatAngleOf = (seatIdx) => -(seatIdx / PLAYER_COUNT) * Math.PI * 2;

    function buildZoneAt(gapAngle) {
      const cx = Math.sin(gapAngle) * R_GAP;
      const cz = Math.cos(gapAngle) * R_GAP;
      const slots = [];
      const tangentX = Math.cos(gapAngle);
      const tangentZ = -Math.sin(gapAngle);
      const radialX = Math.sin(gapAngle);
      const radialZ = Math.cos(gapAngle);
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          const t = (col - 1) * 0.58;
          const r = row === 0 ? 0.38 : -0.38;
          slots.push(new THREE.Vector3(cx + tangentX * t + radialX * r, 0.26, cz + tangentZ * t + radialZ * r));
        }
      }
      return { angle: gapAngle, center: new THREE.Vector3(cx, 0.26, cz), slots, cards: [] };
    }

    function getDynamicZone(attackerSeat, defenderSeat) {
      const key = `${attackerSeat}:${defenderSeat}`;
      if (zoneCache.has(key)) return zoneCache.get(key);
      const a1 = seatAngleOf(attackerSeat);
      const a2 = seatAngleOf(defenderSeat);
      let diff = a2 - a1;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const zone = buildZoneAt(a1 + diff / 2);
      zoneCache.set(key, zone);
      return zone;
    }

    // пунктирная разметка слотов
    const zoneOutlines = [];
    GAP_ZONES.forEach((zone) => {
      const groupLines = [];
      zone.slots.forEach((slot) => {
        const hw = 0.27, hh = 0.37;
        const ca = Math.cos(-zone.angle), sa = Math.sin(-zone.angle);
        const corner = (dx, dz) =>
          new THREE.Vector3(slot.x + dx * ca - dz * sa, 0.192, slot.z + dx * sa + dz * ca);
        const pts = [corner(-hw, -hh), corner(hw, -hh), corner(hw, hh), corner(-hw, hh), corner(-hw, -hh)];
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineDashedMaterial({
          color: C.gold,
          dashSize: 0.05,
          gapSize: 0.04,
          transparent: true,
          opacity: 0.26,
        });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        scene.add(line);
        groupLines.push(line);
      });
      zoneOutlines.push(groupLines);
    });

    // ---- Колода в центре + козырная карта ----
    // И размер колоды, и козырь берутся из состояния сервера — раньше здесь
    // был захардкоженный туз бубей, из-за чего масть козыря всегда врала.
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const backTexture = makeCardBackTexture();
    backTexture.anisotropy = maxAniso;
    const backMat = new THREE.MeshBasicMaterial({ map: backTexture });
    const paper = new THREE.MeshBasicMaterial({ color: '#e5d7bf' });
    const cardEdge = cardGeometry(0.5, 0.69, 0.004);
    const makeTableCard = (material) => {
      const card = new THREE.Mesh(cardGeometry(), material);
      const edge = new THREE.Mesh(cardEdge, paper);
      edge.position.z = -0.0045;
      card.add(edge);
      return card;
    };
    const disposeTableCard = (card) => {
      card.removeFromParent();
      card.geometry.dispose();
      if (card.material !== backMat) card.material.dispose();
    };
    const MAX_DECK_VISUAL = 16;
    const deckBody = new THREE.Mesh(cardGeometry(0.5, 0.69, 1), paper);
    const deckTop = new THREE.Mesh(cardGeometry(), backMat);
    for (const piece of [deckBody, deckTop]) {
      piece.rotation.x = -Math.PI / 2;
      piece.rotation.z = 0.026;
      piece.position.set(-0.5, 0.199, 0);
      piece.visible = false;
      scene.add(piece);
    }

    const trump = makeTableCard(new THREE.MeshBasicMaterial({ map: backTexture }));
    trump.rotation.x = -Math.PI / 2;
    trump.rotation.z = Math.PI / 2 + 0.5;
    trump.position.set(0.05, 0.235, 0);
    trump.visible = false;
    scene.add(trump);

    let trumpKey = null;
    sceneApiRef.current.setTrump = (rank, suit) => {
      const key = `${rank}${suit}`;
      if (key === trumpKey) return;
      trumpKey = key;
      const tex = makeCardFaceTexture(rank, suit);
      tex.anisotropy = maxAniso;
      if (trump.material.map !== backTexture) trump.material.map.dispose();
      trump.material.map = tex;
      trump.material.needsUpdate = true;
      trump.visible = true;
    };

    // высота стопки отражает реальное число оставшихся карт
    sceneApiRef.current.setDeckCount = (count) => {
      const shown = Math.min(MAX_DECK_VISUAL, Math.max(0, count - 1)); // -1: козырь лежит отдельно
      deckBody.visible = deckTop.visible = shown > 0;
      deckBody.scale.z = shown * 0.0058;
      deckTop.position.y = deckBody.position.y + deckBody.scale.z + 0.0007;
      // когда колода пуста, козырь уже забран игроком
      trump.visible = count > 0 && trumpKey !== null;
    };

    // ---- Игроки за столом ----
    const total = playersRef.current.length;
    const opponentSeats = [];
    let mySeatPos = new THREE.Vector3(0, 1.46, R_SEAT);
    let myHandPos = new THREE.Vector3(0, 0.3, R_SEAT * 0.9);

    playersRef.current.forEach((p, i) => {
      // минус — чтобы очередь шла ПО ЧАСОВОЙ стрелке (следующий игрок слева от тебя)
      const angle = -(i / total) * Math.PI * 2;
      const x = Math.sin(angle) * R_SEAT;
      const z = Math.cos(angle) * R_SEAT;

      if (p.isYou) {
        mySeatPos = new THREE.Vector3(x * 0.97, 1.46, z * 0.97);
        myHandPos = new THREE.Vector3(x * 0.9, 0.3, z * 0.9);
        return; // свою фигурку не рисуем — это точка обзора камеры
      }

      const ch = p.char || CHARACTERS[i % CHARACTERS.length];
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      group.rotation.y = angle + Math.PI;

      const label = makeTextSprite(`${p.name} · ${ch.name}`);
      label.position.set(0, 1.32, -0.19);
      group.add(label);

      scene.add(group);
      const seat = { id: p.id, name: p.name, pos: new THREE.Vector3(x, 0.47, z), index: i };
      opponentSeats.push(seat);
      makeSeatedAvatar(ch, backTexture).then((avatar) => {
        if (disposed) { avatar.dispose(); return; }
        seat.avatar = avatar;
        group.add(avatar.scene);
        avatar.update(performance.now(), playersRef.current[i]?.cardCount ?? 0);
      }).catch((error) => {
        if (!disposed) console.warn('Не загрузился персонаж ' + ch.id, error);
      });
    });
    sceneApiRef.current.animatePlayer = (pid, action) => {
      opponentSeats.find((seat) => seat.id === pid)?.avatar?.play(performance.now(), action);
    };

    camera.position.copy(mySeatPos);
    camera.lookAt(0, 0.61, 0);
    const baseYaw = camera.rotation.y;
    const basePitch = camera.rotation.x;
    const towardCenter = new THREE.Vector3(-mySeatPos.x, 0, -mySeatPos.z).normalize();
    const standState = { current: 0, target: 0 };
    const focus = { yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0 };
    sceneApiRef.current.setStanding = (v) => {
      standState.target = v ? 1 : 0;
    };

    // ---- Бросок карты в зону-промежуток между атакующим и защищающимся ----
    const flyingCards = [];
    const cardFaceCache = {};
    const getFaceTexture = (rank, suit) => {
      const key = rank + suit;
      if (!cardFaceCache[key]) cardFaceCache[key] = makeCardFaceTexture(rank, suit);
      return cardFaceCache[key];
    };
    // ---- ОТБОЙ: все карты со стола уезжают в сброс ----
    const DISCARD_POS = new THREE.Vector3(-1.35, 0.24, 1.15);
    let discardCount = 0;
    // Все карты, когда-либо улетевшие в сброс — resetTable должен их видеть.
    // Раньше карты в отбое сразу выпадали из shownCards (как только заход
    // закрывался) и больше нигде не отслеживались, поэтому переживали смену
    // партии и накапливались горой при каждом «Ещё партию».
    const discardMeshes = [];

    // ---- ПОДБОР: карты летят из колоды в руки игроков ----
    const DECK_POS = new THREE.Vector3(-0.5, 0.3, 0);

    // ---- СИНХРОНИЗАЦИЯ СО СТЕЙТОМ СЕРВЕРА ----
    // Сервер — единственный источник правды. Здесь мы лишь приводим
    // 3D-картинку в соответствие с тем, что он прислал.
    const shownCards = new Map(); // ключ "slot:role" -> mesh

    const cardKey = (slotIdx, role) => `${slotIdx}:${role}`;

    // Новая партия — старые ключи слотов ("0:a", "1:a"...) снова используются
    // с нуля, поэтому синхронизация по ключам считает их "уже показанными"
    // и старые карты с прошлой партии просто оставались висеть на столе,
    // накапливаясь горой. Явно чистим сцену при смене game_id.
    sceneApiRef.current.resetTable = () => {
      const oldCards = new Set([...shownCards.values(), ...discardMeshes, ...flyingCards.map((card) => card.mesh)]);
      oldCards.forEach(disposeTableCard);
      shownCards.clear();
      // куча сброса с прошлой партии — вот она и оставалась висеть,
      // потому что карты уходили из shownCards в момент отправки в отбой
      // и больше нигде не отслеживались
      discardMeshes.length = 0;
      discardCount = 0;
      // и все карты, ещё летящие в анимации — они из прошлой партии
      flyingCards.length = 0;
    };

    // takenBy: позиция игрока, забравшего карты. Если задана — карты летят
    // ему в руки, а не в отбой. Иначе это обычное «бито».
    // defenderIdx: место РЕАЛЬНОГО защищающегося (может быть не соседним,
    // если между ним и атакующим кто-то вышел из игры).
    sceneApiRef.current.syncTable = (tableState, gapIdx, seatOfPid, takenBy, defenderIdx) => {
      const zone = getDynamicZone(gapIdx, defenderIdx != null ? defenderIdx : (gapIdx + 1) % PLAYER_COUNT);
      if (!zone) return;
      if (tableState.length) {
        const fromZoneX = mySeatPos.x - zone.center.x;
        const fromZoneZ = mySeatPos.z - zone.center.z;
        focus.targetYaw = Math.atan2(fromZoneX, fromZoneZ) - baseYaw;
        focus.targetPitch = Math.atan2(zone.center.y - mySeatPos.y, Math.hypot(fromZoneX, fromZoneZ)) - basePitch;
      } else {
        focus.targetYaw = 0;
        focus.targetPitch = 0;
      }

      // Смещение карты защиты считаем В СИСТЕМЕ КООРДИНАТ ЗОНЫ, а не мира —
      // иначе при другом угле зоны карта уезжала куда попало вместо того,
      // чтобы лечь поверх побитой.
      const ca = Math.cos(-zone.angle);
      const sa = Math.sin(-zone.angle);
      const localOffset = (base, dx, dz, dy) => {
        const p = base.clone();
        p.x += dx * ca - dz * sa;
        p.z += dx * sa + dz * ca;
        p.y += dy;
        return p;
      };

      const slotFor = (i) => (zone.slots[i] ? zone.slots[i].clone() : zone.center.clone());
      const wanted = new Set();

      tableState.forEach((slot, i) => {
        const base = slotFor(i);

        // --- атакующая карта ---
        const aKey = cardKey(i, 'a');
        wanted.add(aKey);
        let aMesh = shownCards.get(aKey);
        if (!aMesh) {
          const tex = getFaceTexture(slot.attack.rank, slot.attack.suit);
          tex.anisotropy = maxAniso;
          aMesh = makeTableCard(new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
          aMesh.rotation.x = -Math.PI / 2;
          const from = seatOfPid ? seatOfPid.clone() : zone.center.clone();
          from.y = 0.5;
          aMesh.position.copy(from);
          scene.add(aMesh);
          shownCards.set(aKey, aMesh);
          flyingCards.push({
            mesh: aMesh,
            start: from,
            end: base,
            endRotZ: -zone.angle,
            t0: performance.now(),
            duration: 520,
            spin: (Math.random() - 0.5) * 5,
          });
        } else if (aMesh.position.distanceTo(base) > 0.02) {
          // зона сменилась (например, после перевода) — подтягиваем карту на место
          flyingCards.push({
            mesh: aMesh,
            start: aMesh.position.clone(),
            end: base,
            startRotZ: aMesh.rotation.z,
            endRotZ: -zone.angle,
            t0: performance.now(),
            duration: 420,
            slide: true,
          });
        }

        // --- карта защиты: ложится ПОВЕРХ побитой, с лёгким сдвигом ---
        if (slot.defense) {
          const dKey = cardKey(i, 'd');
          wanted.add(dKey);

          // Гарантируем, что побитая карта УЖЕ на своём месте: иначе защита
          // прилетит в расчётную точку, а атака останется в стороне —
          // именно так карта и «улетала мимо» после перевода.
          if (aMesh && aMesh.position.distanceTo(base) > 0.02) {
            for (let k = flyingCards.length - 1; k >= 0; k--) {
              if (flyingCards[k].mesh === aMesh) flyingCards.splice(k, 1);
            }
            aMesh.position.copy(base);
            aMesh.rotation.x = -Math.PI / 2;
            aMesh.rotation.z = -zone.angle;
          }

          const target = localOffset(base, 0.11, 0.13, 0.014);
          let dMesh = shownCards.get(dKey);
          if (!dMesh) {
            const tex = getFaceTexture(slot.defense.rank, slot.defense.suit);
            tex.anisotropy = maxAniso;
            dMesh = makeTableCard(new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
            dMesh.rotation.x = -Math.PI / 2;
            const from = base.clone();
            from.y = 0.62;
            dMesh.position.copy(from);
            scene.add(dMesh);
            shownCards.set(dKey, dMesh);
            flyingCards.push({
              mesh: dMesh,
              start: from,
              end: target,
              endRotZ: -zone.angle + 0.2,
              t0: performance.now(),
              duration: 380,
              spin: 1.2,
            });
          } else if (dMesh.position.distanceTo(target) > 0.02) {
            flyingCards.push({
              mesh: dMesh,
              start: dMesh.position.clone(),
              end: target,
              startRotZ: dMesh.rotation.z,
              endRotZ: -zone.angle + 0.2,
              t0: performance.now(),
              duration: 420,
              slide: true,
            });
          }
        }
      });

      // всё, чего больше нет в стейте, — либо в отбой, либо в руки взявшему
      const leaving = Array.from(shownCards.entries()).filter(([k]) => !wanted.has(k));
      leaving.forEach(([key, mesh], i) => {
        shownCards.delete(key);
        if (takenBy) {
          const target = takenBy.clone();
          target.y += 0.4;
          flyingCards.push({
            mesh,
            start: mesh.position.clone(),
            end: target,
            startRotZ: mesh.rotation.z,
            endRotZ: mesh.rotation.z,
            t0: performance.now() + i * 60,
            duration: 520,
            spin: (Math.random() - 0.5) * 4,
            fadeOut: true,
          });
        } else {
          discardCount += 1;
          const target = DISCARD_POS.clone();
          target.y += discardCount * 0.004;
          target.x += (Math.random() - 0.5) * 0.06;
          target.z += (Math.random() - 0.5) * 0.06;
          discardMeshes.push(mesh);
          flyingCards.push({
            mesh,
            start: mesh.position.clone(),
            end: target,
            startRotZ: mesh.rotation.z,
            endRotZ: Math.random() * Math.PI * 2,
            t0: performance.now() + i * 40,
            duration: 460,
            slide: true,
            flipToBack: true,
          });
        }
      });

    };

    // ---- Какую карту на столе игрок сейчас «целит» пальцем ----
    // Проецируем неотбитые карты на экран и ищем ближайшую к пальцу.
    // Благодаря этому можно бить карты в любом порядке, а не только слева направо.
    // ВАЖНО: порога расстояния больше нет — раньше, если палец оказывался
    // дальше 150px от любой карты, подсветка молча не срабатывала, и игра
    // тихо била "первый неотбитый слот по порядку" — это и было причиной
    // жалобы "бьётся не та карта, требует определённый порядок".
    sceneApiRef.current.slotUnderPointer = (screenX, screenY) => {
      let best = null;
      let bestDist = Infinity;
      for (const [key, mesh] of shownCards.entries()) {
        if (!key.endsWith(':a')) continue; // только атакующие карты
        const slotIdx = Number(key.split(':')[0]);
        if (shownCards.has(`${slotIdx}:d`)) continue; // уже отбита
        const p = mesh.position.clone();
        p.y += 0.05;
        p.project(camera);
        const sx = (p.x * 0.5 + 0.5) * mount.clientWidth;
        const sy = (1 - (p.y * 0.5 + 0.5)) * mount.clientHeight;
        const d = Math.hypot(sx - screenX, sy - screenY);
        if (d < bestDist) {
          bestDist = d;
          best = { slotIndex: slotIdx, screenX: sx, screenY: sy, dist: d };
        }
      }
      // Всегда возвращаем ближайшую карту, если хоть одна есть на столе —
      // а не только если попал точно рядом.
      return best;
    };

    // подсветка выбранной для отбоя карты
    let highlightRing = null;
    sceneApiRef.current.highlightSlot = (slotIndex) => {
      if (highlightRing) {
        scene.remove(highlightRing);
        highlightRing.geometry.dispose();
        highlightRing.material.dispose();
        highlightRing = null;
      }
      if (slotIndex === null || slotIndex === undefined) return;
      const mesh = shownCards.get(`${slotIndex}:a`);
      if (!mesh) return;
      const ring = new THREE.Mesh(
        new THREE.PlaneGeometry(0.62, 0.81),
        new THREE.MeshBasicMaterial({
          color: 0x7FE3A1,
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
        })
      );
      ring.rotation.copy(mesh.rotation);
      ring.position.copy(mesh.position);
      ring.position.y -= 0.004;
      scene.add(ring);
      highlightRing = ring;
    };

    sceneApiRef.current.seatPosition = (seatIndex) => {
      if (seatIndex === 0) return myHandPos.clone();
      const s = opponentSeats[seatIndex - 1];
      return s?.avatar?.handPosition() || s?.pos.clone() || null;
    };

    sceneApiRef.current.dealCards = (perSeat) => {
      // perSeat: [{ seatIndex, count }] — сколько карт добирает каждое место
      let delay = 0;
      perSeat.forEach(({ seatIndex, count }) => {
        const isMe = seatIndex === 0;
        const seat = isMe ? { pos: myHandPos } : opponentSeats[seatIndex - 1];
        if (!seat) return;
        for (let c = 0; c < count; c++) {
          const mesh = makeTableCard(new THREE.MeshBasicMaterial({ map: backTexture, side: THREE.DoubleSide }));
          mesh.rotation.x = -Math.PI / 2;
          mesh.position.copy(DECK_POS);
          scene.add(mesh);
          const end = seat.pos.clone();
          end.y += 0.35;
          flyingCards.push({
            mesh,
            start: DECK_POS.clone(),
            end,
            endRotZ: (Math.random() - 0.5) * 0.6,
            t0: performance.now() + delay,
            duration: 420,
            spin: (Math.random() - 0.5) * 5,
            fadeOut: true, // растворяется, «попав в руку»
          });
          delay += 90;
        }
      });
      return delay;
    };

    // ---- Управление мышью/пальцем (десктоп-фолбэк и доп. контроль камерой) ----
    const onPointerDown = (e) => {
      if (dragState.current.isThrow) return; // жест уже начат нажатием на карту в руке
      dragState.current.dragging = true;
      dragState.current.lastX = e.clientX;
      dragState.current.lastY = e.clientY;
    };
    const onPointerMove = (e) => {
      if (dragState.current.isThrow) {
        const inHandZone = e.clientY > mount.clientHeight - 150;

        // Тянем карту над столом — подсвечиваем ту, которую собираемся бить
        if (!inHandZone && defenderRef.current) {
          const target = sceneApiRef.current.slotUnderPointer?.(e.clientX, e.clientY);
          const slot = target ? target.slotIndex : null;
          if (targetSlotRef.current !== slot) {
            targetSlotRef.current = slot;
            sceneApiRef.current.highlightSlot?.(slot);
          }
        } else if (targetSlotRef.current !== null) {
          targetSlotRef.current = null;
          sceneApiRef.current.highlightSlot?.(null);
        }

        let nearest = null;
        if (inHandZone) {
          let bestDist = Infinity;
          cardRefs.current.forEach((el, i) => {
            if (!el || i === selectedRef.current) return;
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const d = Math.abs(cx - e.clientX);
            if (d < bestDist) {
              bestDist = d;
              nearest = i;
            }
          });
        }
        if (hoverIndexRef.current !== nearest) {
          hoverIndexRef.current = nearest;
          setHoverIndex(nearest);
        }
        return;
      }
      if (!dragState.current.dragging) return;
      const dx = e.clientX - dragState.current.lastX;
      const dy = e.clientY - dragState.current.lastY;
      dragState.current.lastX = e.clientX;
      dragState.current.lastY = e.clientY;
      const g = gyroState.current;
      g.targetYaw = THREE.MathUtils.clamp(g.targetYaw - dx * 0.005, -1.1, 1.1);
      g.targetPitch = THREE.MathUtils.clamp(g.targetPitch - dy * 0.005, -0.85, 0.6);
    };
    const onPointerUp = (e) => {
      if (dragState.current.isThrow) {
        const dx = e.clientX - throwStart.current.x;
        const dy = e.clientY - throwStart.current.y;
        const dist = Math.hypot(dx, dy);
        const idx = selectedRef.current;
        const releasedInHandZone = e.clientY > mount.clientHeight - 150;

        let keepSelection = false;

        if (idx !== null && handRef.current[idx]) {
          const card = handRef.current[idx];
          if (!releasedInHandZone && dist > 45) {
            // Свайп на стол. Если тянули на конкретную карту — бьём именно её,
            // иначе сервер сам выберет первый неотбитый слот.
            playCardRef.current(card, targetSlotRef.current);
          } else if (releasedInHandZone && dist > 12) {
            // перестановка карт в руке — чисто локальный визуальный порядок
            const nearest = hoverIndexRef.current;
            if (nearest !== null && nearest !== idx) {
              orderRef.current(idx, nearest);
            }
          } else {
            // Просто тап без движения — карта остаётся ВЫБРАННОЙ.
            // Иначе невозможно нажать «Перевести» или «Показать козырь»:
            // выбор сбрасывался в тот же момент, когда отпускаешь палец.
            keepSelection = true;
          }
        }

        if (!keepSelection) {
          setSelectedIndex(null);
          selectedRef.current = null;
        }
        hoverIndexRef.current = null;
        setHoverIndex(null);
        targetSlotRef.current = null;
        sceneApiRef.current.highlightSlot?.(null);
      }
      dragState.current.dragging = false;
      dragState.current.isThrow = false;
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    const cancelPointer = () => {
      dragState.current.dragging = false;
      dragState.current.isThrow = false;
      targetSlotRef.current = null;
      hoverIndexRef.current = null;
      setHoverIndex(null);
      sceneApiRef.current.highlightSlot?.(null);
    };
    window.addEventListener('pointercancel', cancelPointer);

    // ---- Цикл рендера ----
    let raf;
    let previousFrame = performance.now();
    let sampleCount = 0;
    let sampleTime = 0;
    const animate = (now) => {
      raf = requestAnimationFrame(animate);
      const elapsed = now - previousFrame;
      const frameScale = Math.min(3, Math.max(0, elapsed * 0.06));
      previousFrame = now;
      const smoothing = 1 - 0.92 ** frameScale;
      const g = gyroState.current;
      g.dYaw += (g.targetYaw - g.dYaw) * smoothing;
      g.dPitch += (g.targetPitch - g.dPitch) * smoothing;
      standState.current += (standState.target - standState.current) * smoothing;
      const focusWeight = (camera.aspect < 0.8 ? 0.95 : 0.63) * (1 - standState.current);
      const focusSmoothing = 1 - 0.95 ** frameScale;
      focus.yaw += (focus.targetYaw * focusWeight - focus.yaw) * focusSmoothing;
      focus.pitch += (focus.targetPitch * focusWeight - focus.pitch) * focusSmoothing;
      camera.rotation.y = baseYaw + g.dYaw + focus.yaw;
      camera.rotation.x = basePitch + g.dPitch + focus.pitch;
      camera.position.set(
        mySeatPos.x + towardCenter.x * standState.current * 0.7,
        mySeatPos.y + standState.current * 0.85,
        mySeatPos.z + towardCenter.z * standState.current * 0.7
      );
      for (const seat of opponentSeats) {
        seat.avatar?.update(now, playersRef.current[seat.index]?.cardCount ?? 0);
      }
      if (elapsed > 0 && elapsed < 1000 && document.visibilityState === 'visible') {
        sampleCount += 1;
        sampleTime += elapsed;
        if (sampleCount === 120) {
          const average = sampleTime / sampleCount;
          const nextRatio = THREE.MathUtils.clamp(pixelRatio + (average > 23 ? -0.15 : average < 18 ? 0.10 : 0),
            0.8, maxPixelRatio());
          if (Math.abs(nextRatio - pixelRatio) > 0.01) {
            pixelRatio = nextRatio;
            renderer.setPixelRatio(pixelRatio);
          }
          sampleCount = 0;
          sampleTime = 0;
        }
      }
      // ---- полёт брошенных карт ----
      for (let i = flyingCards.length - 1; i >= 0; i--) {
        const fc = flyingCards[i];
        if (now < fc.t0) continue; // каскадная задержка при переводе
        const t = Math.min(1, (now - fc.t0) / fc.duration);
        const ease = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
        fc.mesh.position.lerpVectors(fc.start, fc.end, ease);
        // перевод/сброс — карты скользят по столу; обычный бросок — летят по дуге
        fc.mesh.position.y += Math.sin(t * Math.PI) * (fc.slide ? 0.12 : 1.0);
        if (fc.slide) {
          const from = fc.startRotZ ?? fc.mesh.rotation.z;
          fc.mesh.rotation.z = from + (fc.endRotZ - from) * ease;
        } else {
          fc.mesh.rotation.z += 0.15 * fc.spin * (1 - t * 0.5) * frameScale;
        }
        // в сбросе карта переворачивается рубашкой вверх
        if (fc.flipToBack && !fc.flipped && t > 0.5) {
          fc.flipped = true;
          if (fc.mesh.material !== backMat) fc.mesh.material.dispose();
          fc.mesh.material = backMat;
        }
        // подобранная карта растворяется, «попав в руку»
        if (fc.fadeOut && t > 0.65) {
          fc.mesh.material.transparent = true;
          fc.mesh.material.opacity = Math.max(0, 1 - (t - 0.65) / 0.35);
        }
        if (t >= 1) {
          if (fc.fadeOut) {
            disposeTableCard(fc.mesh);
          } else {
            fc.mesh.rotation.x = -Math.PI / 2;
            fc.mesh.rotation.z = fc.endRotZ ?? fc.mesh.rotation.z;
            fc.mesh.position.copy(fc.end);
          }
          flyingCards.splice(i, 1);
        }
      }

      renderer.render(scene, camera);
    };
    animate(previousFrame);

    // сцена собрана — просим синхронизировать стол с текущим состоянием
    setSceneVersion((v) => v + 1);

    const onResize = () => {
      pixelRatio = Math.min(pixelRatio, maxPixelRatio());
      renderer.setPixelRatio(pixelRatio);
      fitViewport();
    };
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      sceneApiRef.current = {};
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', cancelPointer);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('deviceorientation', handleOrientation);
      mount.removeChild(renderer.domElement);
      for (const seat of opponentSeats) {
        if (seat.avatar) {
          seat.avatar.scene.removeFromParent();
          seat.avatar.dispose();
        }
      }
      const geometries = new Set();
      const materials = new Set();
      const textures = new Set(Object.values(cardFaceCache));
      scene.traverse((object) => {
        if (object.geometry) geometries.add(object.geometry);
        for (const mat of [object.material].flat()) {
          if (!mat) continue;
          materials.add(mat);
          for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((mat) => mat.dispose());
      textures.forEach((tex) => tex.dispose());
      renderer.dispose();
    };
  }, [seatSignature, handleOrientation]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100dvh', background: C.ink, overflow: 'hidden' }}>
      <div ref={mountRef} style={{ position: 'absolute', inset: 0, touchAction: 'none' }} />

      {/* HUD сверху. На телефоне — две компактные строки без наложений. */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: isMobile ? 4 : 8,
          padding: isMobile
            ? 'calc(6px + env(safe-area-inset-top)) calc(6px + env(safe-area-inset-right)) 0 calc(6px + env(safe-area-inset-left))'
            : '14px 16px',
          background: 'linear-gradient(180deg, rgba(0,0,0,0.62), transparent)',
          fontFamily: "'Inter', sans-serif",
          zIndex: 30,
          pointerEvents: 'none',
        }}
      >
        {/* Строка 1: выход · комната · козырь и колода */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: isMobile ? 4 : 8,
            pointerEvents: 'auto',
          }}
        >
          <button
            onClick={onExit}
            style={{
              ...hudPill,
              padding: isMobile ? '6px 10px' : '9px 16px',
              fontSize: isMobile ? 11 : 13,
            }}
          >
            ←{isMobile ? '' : ' Выйти'}
          </button>

          <div
            style={{
              ...hudPill,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: isMobile ? '5px 10px' : '6px 14px',
              fontSize: isMobile ? 10.5 : 12,
            }}
          >
            <span style={{ opacity: 0.65 }}>{roomCode}</span>
            <span style={{ opacity: 0.35 }}>·</span>
            <span>
              {rules?.translatable ? 'Перев.' : 'Обыч.'}
              {rules?.pair_defense ? ' · Пары' : ''}
            </span>
          </div>

          <div
            style={{
              ...hudPill,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: isMobile ? '5px 10px' : '6px 14px',
            }}
          >
            <span
              style={{
                fontSize: isMobile ? 15 : 18,
                lineHeight: 1,
                color: game.trump_suit === '♥' || game.trump_suit === '♦' ? '#FF4A55' : C.parchment,
              }}
            >
              {game.trump_suit}
            </span>
            <span style={{ fontSize: isMobile ? 10.5 : 11, opacity: 0.8 }}>
              {game.deck_count}
            </span>
          </div>
        </div>

        {/* Строка 2: чей сейчас ход — отдельной полосой, чтобы ничего не перекрывалось */}
        <div style={{ display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <div
            style={{
              ...hudPill,
              padding: isMobile ? '5px 14px' : '9px 16px',
              fontSize: isMobile ? 11.5 : 13,
              background: iAmDefender
                ? 'rgba(140,31,40,0.9)'
                : iAmAttacker
                ? `linear-gradient(145deg, ${C.goldLight}, ${C.gold})`
                : 'rgba(26,20,16,0.78)',
              color: iAmAttacker ? C.ink : C.parchment,
            }}
          >
            {iAmDefender
              ? '🛡 Ты отбиваешься'
              : iAmAttacker
              ? '⚔ Твой ход'
              : `Ходит ${attackerName}`}
          </div>
        </div>
      </div>

      {/* Панель статусов: видно, кто уже выкинулся, а кто ещё думает */}
      <div
        style={{
          position: 'absolute',
          left: isMobile ? 'calc(6px + env(safe-area-inset-left))' : 12,
          // ниже двухстрочной шапки, чтобы ничего не наезжало
          top: isMobile ? 'calc(84px + env(safe-area-inset-top))' : 108,
          display: 'flex',
          flexDirection: 'column',
          gap: isMobile ? 3 : 5,
          maxWidth: isMobile ? '52%' : 'none',
          fontFamily: "'Inter', sans-serif",
          pointerEvents: 'none',
          zIndex: 20,
        }}
      >
        {players.map((p) => {
          const isDefender = p.pid === game.defender;
          const isAttacker = p.pid === game.attacker;
          const isReady = readySet.has(p.pid);
          const offline = !p.connected;
          const reconnecting = p.isYou && ['connecting', 'reconnecting'].includes(connectionStatus);
          const disconnected = offline || (p.isYou && connectionStatus === 'closed');
          const presence = reconnecting ? ['#F3C969', 'Восстанавливаем связь'] : disconnected
            ? ['#F1776C', 'Нет связи'] : ['#7FD3A1', 'На связи'];
          const border = offline
            ? '#E23B2E'
            : isDefender
            ? 'rgba(232,179,61,0.85)'
            : isReady
            ? 'rgba(90,180,120,0.7)'
            : 'rgba(201,162,39,0.3)';
          return (
            <div
              key={p.pid}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                padding: isMobile ? '3px 8px 3px 6px' : '5px 11px 5px 8px',
                borderRadius: 999,
                background: offline ? 'rgba(120,20,16,0.8)' : 'rgba(26,20,16,0.72)',
                border: `1px solid ${border}`,
                fontSize: isMobile ? 10 : 11.5,
                color: C.parchment,
                whiteSpace: 'nowrap',
              }}
            >
              <span title={presence[1]} aria-label={presence[1]} role="img" style={{
                background: presence[0], width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
              }} />
              <span style={{ fontSize: 13 }}>
                {isDefender
                  ? (game.defender_took ? '🫴' : '🛡')
                  : isAttacker
                  ? '⚔'
                  : isReady
                  ? '✅'
                  : '⏳'}
              </span>
              <span style={{ fontWeight: 600 }}>
                {p.isYou ? 'Ты' : p.name}
                {!p.isYou && players.some((other) => other.pid !== p.pid && other.name.toLowerCase() === p.name.toLowerCase())
                  ? ` · ${p.char.name}` : ''}
              </span>
              {!isMobile && (
                <span style={{ opacity: 0.65, fontSize: 10 }}>
                  {isDefender
                    ? (game.defender_took ? 'забрал карты' : 'отбивается')
                    : isAttacker
                    ? 'ходит'
                    : isReady
                    ? 'выкинулся'
                    : 'думает'}
                </span>
              )}
              <span
                style={{
                  marginLeft: 'auto',
                  fontSize: 10,
                  opacity: 0.75,
                  paddingLeft: 6,
                }}
              >
                🃏{p.cardCount}
              </span>
            </div>
          );
        })}
      </div>

      {/* Партия на паузе — кто-то потерял связь */}
      {paused && (
        <div
          style={{
            position: 'absolute',
            left: 12,
            right: 12,
            bottom: 'calc(76px + env(safe-area-inset-bottom))',
            display: 'flex',
            justifyContent: 'center',
            zIndex: 40,
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              pointerEvents: 'auto',
              background: 'rgba(26,20,16,0.94)',
              border: '1px solid rgba(201,162,39,0.5)',
              borderRadius: 10,
              padding: '8px 12px',
              textAlign: 'center',
              fontFamily: "'Inter', sans-serif",
              maxWidth: 320,
            }}
          >
            <div role="status" style={{ color: C.parchment, fontWeight: 600, fontSize: 12 }}>
              {connectionStatus === 'closed' ? (error?.message || 'Соединение закрыто')
                : connectionStatus !== 'open' ? 'Восстанавливаем связь…'
                : `Пауза · ждём ${(game.disconnected || []).map((d) => d.name).join(', ')}`}
            </div>
            {connectionStatus === 'open' && waiting && (
              <div style={{ marginTop: 10 }}>
                {waiting.expired || waitingSeconds === 0 ? (
                    <button
                      onClick={() => {
                        if (window.confirm('Завершить текущую партию и начать новую без отключившихся игроков?')) actions.restart();
                      }}
                      style={{
                        ...primaryButton,
                        pointerEvents: 'auto',
                        padding: 10,
                        fontSize: 13,
                      }}
                    >
                      Новая партия без отключившихся
                    </button>
                ) : (
                  <div style={{ color: '#F0B8B2', fontSize: 12 }}>
                    Новую партию можно начать через {waitingSeconds ?? waiting.seconds_left} с
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Партия окончена */}
      {finished && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(8,6,4,0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 45,
          }}
        >
          <div
            style={{
              background: `linear-gradient(180deg, ${C.parchment}, ${C.parchmentDark})`,
              border: `3px solid ${C.gold}`,
              borderRadius: 16,
              padding: '26px 30px',
              textAlign: 'center',
              fontFamily: "'Inter', sans-serif",
              maxWidth: 320,
            }}
          >
            <div style={{ fontSize: 40 }}>{iLost ? '🃏' : '🏆'}</div>
            <div
                style={{
                  fontFamily: "'Cormorant Garamond', serif",
                  fontSize: 26,
                  fontWeight: 700,
                  color: C.ink,
                  margin: '6px 0',
                }}
            >
              {iLost ? 'Ты — дурак!' : 'Партия окончена'}
            </div>
            <div style={{ fontSize: 13, color: C.inkSoft, marginBottom: 16 }}>
              {iLost
                  ? 'Не повезло. Отыграешься в следующей партии.'
                  : `Проиграл ${game.players.find((p) => p.pid === game.loser)?.name || '—'}`}
              {loserNames.length > 1 && (
                  <div style={{ marginTop: 4 }}>Проиграла пара: {loserNames.join(' и ')}</div>
              )}
            </div>
            {state.last_event?.kind === 'game_over' && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  marginBottom: 12,
                  background: state.last_event.epaulette_awarded
                    ? 'rgba(140,31,40,0.12)'
                    : 'rgba(26,20,16,0.06)',
                  border: `1px solid ${
                    state.last_event.epaulette_awarded ? '#B01E2E' : 'rgba(26,20,16,0.15)'
                  }`,
                  fontSize: 12,
                  color: C.ink,
                  lineHeight: 1.5,
                }}
              >
                {state.last_event.epaulette_awarded ? (
                  <>
                    <b>{state.last_event.loser}</b> цепляет погон{' '}
                    <b>{state.last_event.card}</b> — {state.last_event.rank}
                    {state.last_event.skipped && (
                      <div style={{ fontSize: 10.5, color: '#8C1F28', marginTop: 3 }}>
                        Полный комплект из четырёх — ступень пропущена!
                      </div>
                    )}
                  </>
                ) : (
                  <span style={{ color: C.inkSoft }}>
                    {state.last_event.reason || 'Погон в этой партии не засчитан'}
                  </span>
                )}
              </div>
            )}

            <StandingsTable standings={state.lobby.standings || []} myPid={myPid} />

            <div style={{ fontSize: 10.5, color: C.inkSoft, margin: '12px 0 14px' }}>
              Сыграно партий: {state.lobby.games_played || 0}
            </div>

            <button onClick={() => actions.restart()} style={primaryButton}>
              Ещё партию
            </button>
          </div>
        </div>
      )}

      {/* Баннер «БИТО» */}
      {beatBanner && (
        <div
          style={{
            position: 'absolute',
            top: '40%',
            left: '50%',
            transform: 'translate(-50%,-50%)',
            padding: isMobile ? '12px 28px' : '18px 42px',
            borderRadius: 16,
            background: 'rgba(11,61,46,0.92)',
            border: `3px solid ${C.goldLight}`,
            color: C.goldLight,
            fontFamily: "'Cormorant Garamond', serif",
            fontWeight: 700,
            fontSize: isMobile ? 30 : 46,
            letterSpacing: isMobile ? 4 : 6,
            pointerEvents: 'none',
            boxShadow: '0 12px 40px rgba(0,0,0,0.6)',
          }}
        >
          БИТО
        </div>
      )}

      {/* Баннер «ВЗЯЛ» — когда защищающийся забрал карты */}
      {tookBanner !== null && (
        <div
          style={{
            position: 'absolute',
            top: '40%',
            left: '50%',
            transform: 'translate(-50%,-50%)',
            padding: isMobile ? '12px 26px' : '18px 40px',
            borderRadius: 16,
            background: 'rgba(96,20,26,0.93)',
            border: '3px solid #E06A6A',
            color: '#FFD9D4',
            fontFamily: "'Cormorant Garamond', serif",
            fontWeight: 700,
            fontSize: isMobile ? 24 : 36,
            letterSpacing: 3,
            textAlign: 'center',
            pointerEvents: 'none',
            boxShadow: '0 12px 40px rgba(0,0,0,0.6)',
          }}
        >
          ВЗЯЛ
          <div style={{ fontFamily: "'Inter', sans-serif", fontSize: isMobile ? 11 : 13, letterSpacing: 0, opacity: 0.85, marginTop: 4 }}>
            {tookBanner}
          </div>
        </div>
      )}

      {/* Оповещение: защищающийся взял карты — остальные должны это видеть,
          иначе одни ждут отбоя, а другие ждут «Пока всё!» */}
      {game.defender_took && !paused && !finished && (
        <div
          style={{
            position: 'absolute',
            ...(isShort
              ? { top: 'calc(58px + env(safe-area-inset-top))', right: 'calc(12px + env(safe-area-inset-right))' }
              : { bottom: isMobile ? 168 : 200, left: '50%', transform: 'translateX(-50%)' }),
            padding: isMobile || isShort ? '7px 12px' : '10px 20px',
            borderRadius: 12,
            background: 'rgba(96,20,26,0.94)',
            border: '2px solid #E06A6A',
            color: '#FFE3E0',
            fontSize: isMobile ? 11.5 : 13,
            fontWeight: 600,
            fontFamily: "'Inter', sans-serif",
            textAlign: 'center',
            maxWidth: isShort ? 200 : '92%',
            zIndex: 28,
            pointerEvents: 'none',
          }}
        >
          {iAmDefender ? (
            <>🫴 Ты забрал карты — ждём остальных</>
          ) : (
            <>
              🫴 <b>{defenderName}</b> забирает карты
              <div style={{ fontSize: isMobile ? 10 : 11, opacity: 0.85, fontWeight: 400, marginTop: 2 }}>
                Подкинь ещё или нажми «Пока всё!»
              </div>
            </>
          )}
        </div>
      )}

      {/* Ты вышел из партии — просто наблюдаешь за остальными */}
      {!standing && !paused && !finished && iAmOut && (
        <div
          style={{
            position: 'absolute',
            bottom: isMobile ? 96 : 118,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: isMobile ? '7px 16px' : '9px 20px',
            borderRadius: 999,
            background: 'rgba(47,107,71,0.85)',
            border: '1.5px solid #7FD3A1',
            color: '#EAFBF0',
            fontSize: isMobile ? 11.5 : 13,
            fontWeight: 600,
            fontFamily: "'Inter', sans-serif",
            textAlign: 'center',
            zIndex: 25,
            pointerEvents: 'none',
          }}
        >
          Ты закончил — расслабься и наблюдай! 🍃
        </div>
      )}

      {/* Действия: зависят от того, атакуешь ты или защищаешься */}
      {!standing && !paused && !finished && !resultPending && !iAmOut && (
        <div
          style={{
            position: 'absolute',
            bottom: isMobile ? 'calc(88px + env(safe-area-inset-bottom))' : 108,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: isMobile ? 5 : 8,
            maxWidth: '96%',
            zIndex: 25,
            fontFamily: "'Inter', sans-serif",
          }}
        >
          {iAmDefender ? (
            <>
              <button
                onClick={handleTake}
                disabled={game.table.length === 0 || game.defender_took}
                style={{
                  ...(isMobile ? mobileActionPill : actionPill),
                  background: 'rgba(140,31,40,0.9)',
                  borderColor: '#E06A6A',
                  opacity: game.table.length === 0 || game.defender_took ? 0.4 : 1,
                }}
              >
                🫴 Взять
              </button>
              {rules?.translatable && (
                <>
                  <button
                    onClick={handleTranslate}
                    disabled={!canTranslate}
                    title={
                      canTranslate
                        ? 'Перевести картой того же достоинства'
                        : 'Выбери карту того же достоинства, пока на столе ничего не отбито'
                    }
                    style={{ ...(isMobile ? mobileActionPill : actionPill), opacity: canTranslate ? 1 : 0.4 }}
                  >
                    ↷ Перевести
                  </button>
                  <button
                    onClick={handleShowTrump}
                    disabled={!canShowTrump}
                    title="Козырь того же достоинства — показать, не выкладывая"
                    style={{
                      ...(isMobile ? mobileActionPill : actionPill),
                      opacity: canShowTrump ? 1 : 0.4,
                    }}
                  >
                    👁 Показать козырь
                  </button>
                </>
              )}
            </>
          ) : !iCanThrowIn ? (
            // В парном режиме подкидывает только команда атакующего.
            // Раньше остальным показывали кнопку, которую сервер отклонял.
            <div
              style={{
                ...(isMobile ? mobileActionPill : actionPill),
                background: 'rgba(26,20,16,0.6)',
                borderColor: 'rgba(201,162,39,0.35)',
                cursor: 'default',
                opacity: 0.75,
              }}
            >
              ⏳ Ходит команда соперника
            </div>
          ) : (
            rules?.has_ready_toggle && (
              <button
                onClick={toggleReady}
                disabled={game.table.length === 0}
                style={{
                  ...(isMobile ? mobileActionPill : actionPill),
                  background: iAmReady
                    ? 'linear-gradient(145deg, #4E9A6B, #2F6B47)'
                    : 'rgba(26,20,16,0.82)',
                  borderColor: iAmReady ? '#7FD3A1' : C.gold,
                  color: iAmReady ? '#EAFBF0' : C.parchment,
                  opacity: game.table.length === 0 ? 0.4 : 1,
                }}
              >
                {iAmReady ? '✅ Жду остальных' : '🃏 Пока всё!'}
              </button>
            )
          )}
        </div>
      )}

      {/* Ошибка правил от сервера */}
      {visibleError && !visibleError.fatal && (
        <div
          style={{
            position: 'absolute',
            bottom: isMobile ? 140 : 168,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '9px 16px',
            borderRadius: 10,
            background: 'rgba(140,31,40,0.94)',
            border: '1px solid #E06A6A',
            color: '#FFE3E0',
            fontSize: 12.5,
            fontFamily: "'Inter', sans-serif",
            maxWidth: '90%',
            textAlign: 'center',
            pointerEvents: 'none',
          }}
        >
          {visibleError.message}
        </div>
      )}

      {/* Показанный козырь — видят все игроки */}
      {shownTrumpCard && (
        <div
          style={{
            position: 'absolute',
            top: '38%',
            left: '50%',
            transform: 'translate(-50%,-50%)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
            padding: '16px 22px',
            borderRadius: 14,
            background: 'rgba(26,20,16,0.9)',
            border: `2px solid ${C.gold}`,
            fontFamily: "'Inter', sans-serif",
            pointerEvents: 'none',
          }}
        >
          <span style={{ color: C.parchment, fontSize: 12, fontWeight: 600 }}>Показан козырь — перевод</span>
          <div
            style={{
              width: 62,
              height: 88,
              borderRadius: 7,
              background: '#FFFFFF',
              border: `3px solid ${shownTrumpCard.red ? '#E00023' : '#000000'}`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              color: shownTrumpCard.red ? '#E00023' : '#000000',
              fontFamily: "'Arial Black', Arial, sans-serif",
            }}
          >
            <span style={{ fontSize: 28, lineHeight: 1 }}>{shownTrumpCard.rank}</span>
            <span style={{ fontSize: 26, lineHeight: 1 }}>{shownTrumpCard.suit}</span>
          </div>
        </div>
      )}

      {/* Встать/сесть — приподнять точку обзора над столом */}
      {!finished && (
        <button
          onClick={toggleStand}
          style={{
            position: 'absolute',
            right: isMobile ? 8 : 14,
            top: isMobile ? '42%' : '50%',
            transform: 'translateY(-50%)',
            padding: isMobile ? '9px 7px' : '12px 10px',
            borderRadius: 12,
            border: `1px solid rgba(201,162,39,0.5)`,
            background: standing ? `linear-gradient(145deg, ${C.goldLight}, ${C.gold})` : 'rgba(26,20,16,0.75)',
            color: standing ? C.ink : C.parchment,
            fontSize: isMobile ? 10.5 : 12,
            fontWeight: 600,
            fontFamily: "'Inter', sans-serif",
            cursor: 'pointer',
            textAlign: 'center',
            lineHeight: 1.3,
            whiteSpace: 'pre-line',
            zIndex: 26,
          }}
        >
          {standing ? '⬇️\nСесть' : '⬆️\nВстать'}
        </button>
      )}

      {/* Рука игрока — 2D оверлей поверх 3D-сцены */}
      <HandOverlay
        hand={orderedHand}
        selectedIndex={selectedIndex}
        hoverIndex={hoverIndex}
        onCardPointerDown={onCardPointerDown}
        cardRefs={cardRefs}
        disabled={standing || paused || finished || resultPending || iAmOut}
        legalKeys={legalKeys}
        canThrowIn={iCanThrowIn}
        iAmDefender={iAmDefender}
        isMobile={isMobile}
        trumpSuit={game.trump_suit}
      />
    </div>
  );
}

const actionPill = {
  padding: '9px 15px',
  borderRadius: 999,
  background: 'rgba(26,20,16,0.82)',
  color: C.parchment,
  border: `1.5px solid ${C.gold}`,
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: "'Inter', sans-serif",
  whiteSpace: 'nowrap',
};

// на телефоне кнопки должны быть меньше, но всё ещё удобными для пальца
const mobileActionPill = {
  ...actionPill,
  padding: '8px 11px',
  fontSize: 11.5,
};

const hudPill = {
  padding: '9px 16px',
  whiteSpace: 'nowrap',
  borderRadius: 999,
  background: 'rgba(26,20,16,0.7)',
  color: C.parchment,
  border: `1px solid rgba(201,162,39,0.5)`,
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
};

function HandOverlay({
  hand,
  selectedIndex,
  hoverIndex,
  onCardPointerDown,
  cardRefs,
  disabled,
  legalKeys,
  canThrowIn,
  iAmDefender,
  isMobile,
  trumpSuit,
}) {
  // На телефоне рука должна помещаться по ширине даже при 8+ картах,
  // поэтому карты сжимаются и накладываются друг на друга веером.
  // Если карт стало МНОГО (взял вместо отбоя), фиксированного сжатия мало —
  // карты за краем экрана были попросту недоступны. Добавляем горизонтальную
  // прокрутку как страховку сверху сжатия.
  const count = Math.max(hand.length, 1);
  const cardW = isMobile ? Math.max(30, Math.min(48, Math.floor((window.innerWidth - 40) / count) - 2)) : 52;
  const cardH = Math.round(cardW * 1.42);
  const overlap = isMobile && count > 6 ? -8 : isMobile ? 3 : 8;
  const needsScroll = isMobile && count > 11; // сжатие уже упёрлось в минимум
  return (
    <div
      style={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        display: 'flex',
        justifyContent: needsScroll ? 'flex-start' : 'center',
        overflowX: needsScroll ? 'auto' : 'visible',
        overflowY: 'hidden',
        WebkitOverflowScrolling: 'touch',
        gap: overlap,
        padding: isMobile
          ? '10px calc(8px + env(safe-area-inset-right)) calc(12px + env(safe-area-inset-bottom)) calc(8px + env(safe-area-inset-left))'
          : '18px 12px 22px',
        background: 'linear-gradient(0deg, rgba(0,0,0,0.6), transparent)',
        // 'none' полностью запрещал бы браузерный скролл — при большой руке
        // разрешаем горизонтальный пан, вертикальный свайп-бросок это не ломает,
        // потому что распознаётся он по вертикальному движению.
        touchAction: needsScroll ? 'pan-x' : 'none',
        opacity: disabled ? 0.4 : 1,
        pointerEvents: disabled ? 'none' : 'auto',
        filter: disabled ? 'grayscale(0.6)' : 'none',
        transition: 'opacity 0.2s ease',
      }}
    >
      {hand.map((card, i) => {
        const selected = i === selectedIndex;
        const hovered = i === hoverIndex;
        const fan = (i - (hand.length - 1) / 2) * 4;
        // Защищающийся бьёт чем угодно (сервер проверит старшинство),
        // а вот подкидывать можно только тем, что сервер разрешил.
        // Раньше пустой список разрешённых карт означал "можно всё" — и в
        // парном режиме команда, которой ход не принадлежит, видела всю руку
        // активной, хотя сервер эти карты не принимает.
        const playable = iAmDefender
          ? true
          : canThrowIn && !!legalKeys && legalKeys.has(`${card.rank}${card.suit}`);
        const isTrump = card.suit === trumpSuit;
        return (
          <div
            key={card.id}
            ref={(el) => (cardRefs.current[i] = el)}
            onPointerDown={(e) => onCardPointerDown(i, e)}
            style={{
              position: 'relative',
              width: cardW,
              height: cardH,
              borderRadius: 6,
              opacity: playable ? 1 : 0.42,
              filter: playable ? 'none' : 'grayscale(0.8)',
              background: hovered ? '#FFF7E0' : isTrump ? '#FFF9E3' : '#FBFAF5',
              border: hovered
                ? `2.5px solid ${C.goldLight}`
                : isTrump
                ? `2.5px solid ${C.gold}`
                : `1.5px solid ${card.red ? '#4C6FA5' : '#3A3A3A'}`,
              boxShadow: selected
                ? '0 14px 26px rgba(0,0,0,0.65)'
                : hovered
                ? `0 6px 14px rgba(0,0,0,0.5), 0 0 14px ${C.goldLight}`
                : '0 6px 14px rgba(0,0,0,0.5)',
              fontFamily: "'Georgia', serif",
              fontWeight: 700,
              color: card.red ? '#B01E2E' : '#171310',
              transform: selected
                ? `translateY(${Math.abs(i - 2.5) * 4 - 34}px) rotate(0deg) scale(1.12)`
                : hovered
                ? `translateY(${Math.abs(i - 2.5) * 4 - 8}px) rotate(${fan}deg) scale(1.05)`
                : `translateY(${Math.abs(i - 2.5) * 4}px) rotate(${fan}deg)`,
              outline: selected ? `2px solid ${C.goldLight}` : 'none',
              transition: 'transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease',
              flexShrink: 0,
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            <span style={{ position: 'absolute', top: 2, left: 4, fontSize: Math.round(cardW * 0.23), lineHeight: 1.1 }}>
              {card.rank}
              <br />
              {card.suit}
            </span>
            <span
              style={{
                position: 'absolute',
                bottom: 2,
                right: 4,
                fontSize: Math.round(cardW * 0.23),
                lineHeight: 1.1,
                transform: 'rotate(180deg)',
              }}
            >
              {card.rank}
              <br />
              {card.suit}
            </span>
            <span
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%,-50%)',
                fontSize: Math.round(cardW * 0.42),
              }}
            >
              {card.suit}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ============ ВСПОМОГАТЕЛЬНЫЕ: ТЕКСТУРЫ ============
function makeTextSprite(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(26,20,16,0.75)';
  roundRect(ctx, 4, 4, 248, 56, 14);
  ctx.fill();
  ctx.strokeStyle = C.gold;
  ctx.lineWidth = 2;
  roundRect(ctx, 4, 4, 248, 56, 14);
  ctx.stroke();
  ctx.fillStyle = C.parchment;
  ctx.font = '600 28px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 34);

  const texture = new THREE.CanvasTexture(canvas);
  const mat = new THREE.SpriteMaterial({ map: texture, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.9, 0.22, 1);
  return sprite;
}

// ---- Рубашка карты: крупный контрастный узор, читаемый на реальном экранном размере ----
function makeCardBackTexture() {
  const W = 512, H = 716;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const navy = '#16386B';

  // белое поле
  ctx.fillStyle = '#F7F4EC';
  roundRect(ctx, 0, 0, W, H, 30);
  ctx.fill();

  // сплошная синяя заливка внутри с белым полем по краю
  const m = 34;
  ctx.fillStyle = navy;
  roundRect(ctx, m, m, W - m * 2, H - m * 2, 18);
  ctx.fill();

  // крупная диагональная решётка поверх — узор виден даже когда карта мелкая
  ctx.save();
  ctx.beginPath();
  roundRect(ctx, m, m, W - m * 2, H - m * 2, 18);
  ctx.clip();
  ctx.strokeStyle = 'rgba(255,255,255,0.32)';
  ctx.lineWidth = 6;
  for (let i = -H; i < W + H; i += 46) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + H, H);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + H, 0);
    ctx.lineTo(i, H);
    ctx.stroke();
  }
  ctx.restore();

  // центральный медальон
  const cx = W / 2, cy = H / 2;
  ctx.fillStyle = '#F7F4EC';
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = navy;
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.stroke();

  // звезда-розетка внутри медальона
  ctx.fillStyle = navy;
  const rays = 16;
  ctx.beginPath();
  for (let i = 0; i < rays * 2; i++) {
    const a = (i / (rays * 2)) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 === 0 ? 82 : 38;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

// ---- Масти рисуем векторными фигурами, а не символами шрифта — так они гарантированно видны на любой системе ----
function drawSuitShape(ctx, suit, x, y, size, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  const s = size;
  if (suit === '♦') {
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.55);
    ctx.lineTo(s * 0.36, 0);
    ctx.lineTo(0, s * 0.55);
    ctx.lineTo(-s * 0.36, 0);
    ctx.closePath();
    ctx.fill();
  } else if (suit === '♥') {
    ctx.beginPath();
    ctx.moveTo(0, s * 0.15);
    ctx.bezierCurveTo(-s * 0.5, -s * 0.35, -s * 0.5, s * 0.05, 0, s * 0.5);
    ctx.bezierCurveTo(s * 0.5, s * 0.05, s * 0.5, -s * 0.35, 0, s * 0.15);
    ctx.fill();
  } else if (suit === '♠') {
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.5);
    ctx.bezierCurveTo(s * 0.5, -s * 0.05, s * 0.5, s * 0.35, 0, s * 0.14);
    ctx.bezierCurveTo(-s * 0.5, s * 0.35, -s * 0.5, -s * 0.05, 0, -s * 0.5);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-s * 0.12, s * 0.14);
    ctx.lineTo(s * 0.12, s * 0.14);
    ctx.lineTo(s * 0.06, s * 0.5);
    ctx.lineTo(-s * 0.06, s * 0.5);
    ctx.closePath();
    ctx.fill();
  } else {
    const r = s * 0.22;
    ctx.beginPath();
    ctx.arc(0, -r * 1.1, r, 0, Math.PI * 2);
    ctx.arc(-r * 1.1, r * 0.45, r, 0, Math.PI * 2);
    ctx.arc(r * 1.1, r * 0.45, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-s * 0.1, s * 0.14);
    ctx.lineTo(s * 0.1, s * 0.14);
    ctx.lineTo(s * 0.05, s * 0.5);
    ctx.lineTo(-s * 0.05, s * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// ---- Лицевая сторона карты: крупная читаемая метка, рассчитанная на просмотр под углом и издалека ----
function makeCardFaceTexture(rank, suit) {
  const W = 512, H = 716; // высокое разрешение — иначе детали рассыпаются под углом
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const isRed = suit === '♥' || suit === '♦';
  const suitColor = isRed ? '#E00023' : '#000000';

  // фон
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 0, 0, W, H, 30);
  ctx.fill();

  // жирная цветная рамка — сразу читается масть даже если карта далеко
  ctx.strokeStyle = suitColor;
  ctx.lineWidth = 16;
  roundRect(ctx, 12, 12, W - 24, H - 24, 24);
  ctx.stroke();

  // крупный ранг по центру верхней части
  ctx.fillStyle = suitColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${rank === '10' ? 230 : 265}px Arial Black, Arial, sans-serif`;
  ctx.fillText(rank, W / 2, H * 0.35);

  // крупная масть под рангом
  drawSuitShape(ctx, suit, W / 2, H * 0.71, 235, suitColor);

  // зеркальные индексы в углах — карта читается и в перевёрнутом положении
  const drawCornerIndex = (flip) => {
    ctx.save();
    ctx.translate(W / 2, H / 2);
    if (flip) ctx.rotate(Math.PI);
    ctx.translate(-W / 2, -H / 2);
    ctx.fillStyle = suitColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${rank === '10' ? 62 : 72}px Arial Black, Arial, sans-serif`;
    ctx.fillText(rank, 62, 72);
    drawSuitShape(ctx, suit, 62, 148, 62, suitColor);
    ctx.restore();
  };
  drawCornerIndex(false);
  drawCornerIndex(true);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ============ КОМНАТА: ПОЛ, СТЕНЫ, КАРТИНЫ, БАР, ЛАМПА ============
