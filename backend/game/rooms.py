"""
Реестр комнат в памяти процесса.

Несколько компаний могут играть одновременно: каждая комната — отдельный объект
со своим состоянием игры, полностью изолированный от остальных.

Переподключение сделано ПО ИМЕНИ: если человек потерял связь и зашёл снова
с тем же ником, он занимает своё старое место со своими картами.
"""

from __future__ import annotations

import threading
import uuid
from contextlib import contextmanager
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .durak_engine import Card, DurakGame, IllegalMove

# ============ ПОГОНЫ ============
# Правила (как играют вживую):
#   * погон цепляется ТОЛЬКО в финале партии, и только один за партию;
#   * получает его тот, кто ЗАБРАЛ последние карты и остался дураком;
#   * лестница строгая: 6 → 7 → 8 → 9 → 10 → В → Д → К → Т → дама пик.
#     В обычном режиме она ПЕРСОНАЛЬНАЯ: подцепил 6 — тебе нужна 7, а
#     остальным всё ещё 6. В ПАРНОМ режиме лестница ОБЩАЯ НА КОМАНДУ:
#     проиграли двое вместе, значит и следующую ступень может подцепить
#     любой из напарников;
#   * положили не ту ступень — ничего не происходит;
#   * полный комплект из четырёх карт нужной ступени пропускает следующую;
#   * одной козырной карты мало — нужна хотя бы одна некозырная того же достоинства.

LADDER = ["6", "7", "8", "9", "10", "J", "Q", "K", "A"]
QUEEN_OF_SPADES = ("Q", "♠")

# Персонажи за столом. Список должен совпадать с CHARACTERS в App.jsx —
# сервер следит, чтобы двое не сели под одним и тем же лицом.
CHARACTER_IDS = ["amir", "mei", "oksana", "jack", "lukas", "lucia"]

RANK_TITLES = [
    "Чистый погон",      # 0
    "Ефрейтор",          # 1 — 6
    "Младший сержант",   # 2 — 7
    "Сержант",           # 3 — 8
    "Старший сержант",   # 4 — 9
    "Старшина",          # 5 — 10
    "Прапорщик",         # 6 — В
    "Лейтенант",         # 7 — Д
    "Капитан",           # 8 — К
    "Полковник",         # 9 — Т
    "Генерал",           # 10 — дама пик, выше некуда
]
MAX_LEVEL = 10


def needed_step(level: int) -> Optional[str]:
    """Какую карту игроку нужно подцепить следующей."""
    if level >= MAX_LEVEL:
        return None
    if level == len(LADDER):  # все ступени пройдены — остаётся дама пик
        return "Q♠"
    return LADDER[level]


def epaulette_for(level: int) -> dict:
    """Описание текущего звания игрока."""
    level = max(0, min(level, MAX_LEVEL))
    if level == 0:
        card = None
    elif level == MAX_LEVEL:
        card = "Q♠"
    else:
        card = LADDER[level - 1]
    return {
        "level": level,
        "card": card,
        "rank": RANK_TITLES[level],
        "next": needed_step(level),
    }


def evaluate_epaulette(level: int, taken: list, trump_suit: str) -> Optional[dict]:
    """
    Смотрит, заслужил ли проигравший погон этими картами.
    Возвращает описание нового звания либо None, если ступень не совпала.
    """
    if level >= MAX_LEVEL:
        return None

    # Финальная ступень — нужна именно дама пик, козырное правило тут не действует
    if level == len(LADDER):
        if any(c.rank == QUEEN_OF_SPADES[0] and c.suit == QUEEN_OF_SPADES[1] for c in taken):
            return {"new_level": MAX_LEVEL, "matched": ["Q♠"], "skipped": False}
        return None

    need = LADDER[level]
    matching = [c for c in taken if c.rank == need]
    if not matching:
        return None

    # Одной козырной мало — нужна хотя бы одна обычная того же достоинства
    if not any(c.suit != trump_suit for c in matching):
        return None

    # Полный комплект из четырёх пропускает следующую ступень
    full_set = len(matching) >= 4
    new_level = level + (2 if full_set else 1)
    new_level = min(new_level, len(LADDER))

    return {
        "new_level": new_level,
        "matched": [str(c) for c in matching],
        "skipped": full_set,
    }


@dataclass
class Seat:
    pid: str          # стабильный идентификатор места
    name: str         # ник игрока
    char_id: str      # выбранный персонаж
    resume_key: str = field(default="", repr=False)
    connected: bool = True
    channel: Optional[str] = None  # имя канала WebSocket
    disconnected_at: Optional[float] = None  # когда пропала связь


@dataclass
class Room:
    code: str
    host_name: str
    host_pid: Optional[str] = None
    max_players: int = 4
    translatable: bool = True
    pair_defense: bool = False
    seats: list[Seat] = field(default_factory=list)
    game: Optional[DurakGame] = None
    last_event: Optional[dict] = None
    motion_event: Optional[dict] = None
    # Статистика сессии. Ключи — стабильные идентификаторы мест.
    losses: dict[str, int] = field(default_factory=dict)
    # Ступень лестницы погонов. Ключ — игрок или состав команды.
    levels: dict[str, int] = field(default_factory=dict)
    games_played: int = 0
    result_recorded: bool = False
    # Проигравший прошлой партии — по правилам следующую он открывает сам.
    last_loser_pid: Optional[str] = None
    # Итог посчитан, но ещё не показан: несколько секунд держим карты на столе,
    # чтобы последний ход не исчезал одновременно с появлением экрана результата.
    pending_result: Optional[dict] = None
    result_revealed: bool = False
    result_reveal_at: Optional[float] = None
    reveal_task: Any = field(default=None, repr=False, compare=False)
    revision: int = 0
    recent_commands: dict[str, list[str]] = field(default_factory=dict)

    # ---------- Лобби ----------

    def seat_by_pid(self, pid: str) -> Optional[Seat]:
        return next((s for s in self.seats if s.pid == pid), None)

    def _free_char(self, wanted: str, exclude_pid: Optional[str] = None) -> str:
        """Желаемый персонаж, если он свободен, иначе первый незанятый."""
        taken = {s.char_id for s in self.seats if s.pid != exclude_pid}
        if wanted and wanted in CHARACTER_IDS and wanted not in taken:
            return wanted
        for cid in CHARACTER_IDS:
            if cid not in taken:
                return cid
        return wanted or CHARACTER_IDS[0]

    def set_character(self, pid: str, char_id: str) -> None:
        """Смена персонажа в лобби. Занятого взять нельзя."""
        if self.game is not None:
            raise IllegalMove("Персонажа можно менять только до начала партии")
        if char_id not in CHARACTER_IDS:
            raise IllegalMove("Неизвестный персонаж")
        seat = self.seat_by_pid(pid)
        if not seat:
            return
        if any(s.char_id == char_id for s in self.seats if s.pid != pid):
            raise IllegalMove("Этого персонажа уже взяли")
        seat.char_id = char_id

    def join(self, name: str, char_id: str, channel: str, resume_key: str, *, resume_only: bool = False) -> Seat:
        """Занять место или вернуться на своё после обрыва связи."""
        existing = next((s for s in self.seats if s.resume_key == resume_key), None)
        if existing:
            existing.connected = True
            existing.channel = channel
            existing.disconnected_at = None
            if self.game:
                self.game.set_connected(existing.pid, True)
            return existing

        if resume_only:
            raise IllegalMove("Сохранённое место недоступно")
        if self.game is not None:
            raise IllegalMove("Партия уже идёт — дождитесь её окончания")
        if len(self.seats) >= self.max_players:
            raise IllegalMove("В комнате нет свободных мест")

        # Персонаж при коллизии подменяется молча — человек не виноват, что
        # кто-то успел раньше, а поменять его он сможет в лобби.
        seat = Seat(
            pid=uuid.uuid4().hex,
            name=name,
            char_id=self._free_char(char_id),
            resume_key=resume_key,
            channel=channel,
        )
        self.seats.append(seat)
        if self.host_pid is None:
            self.host_pid = seat.pid
            self.host_name = seat.name
        return seat

    def leave(self, pid: str, *, release_lobby_seat: bool = False) -> None:
        seat = self.seat_by_pid(pid)
        if not seat:
            return
        seat.connected = False
        seat.channel = None
        seat.disconnected_at = time.time()
        if self.game:
            # партия ставится на паузу — место сохраняется за игроком
            self.game.set_connected(pid, False)
        elif release_lobby_seat:
            self.seats = [s for s in self.seats if s.pid != pid]
            if self.host_pid == pid:
                host = next((s for s in self.seats if s.connected), self.seats[0] if self.seats else None)
                self.host_pid = host.pid if host else None
                self.host_name = host.name if host else ""

    @property
    def is_empty(self) -> bool:
        return not any(s.connected for s in self.seats)

    @property
    def can_start(self) -> bool:
        count = len(self.seats)
        return (self.game is None and 2 <= count <= 6 and (not self.pair_defense or count in (4, 6))
                and all(s.connected for s in self.seats))

    # ---------- Команды (парный режим) ----------

    def _pairs_active(self) -> bool:
        """Парный режим реально работает только при 4 или 6 игроках — как в движке."""
        return self.pair_defense and len(self.seats) in (4, 6)

    def team_seats(self, pid: str) -> list[Seat]:
        """
        Все ники команды игрока. Партнёры сидят через одного, поэтому команда —
        это места одной чётности. В обычном режиме команда состоит из него одного.
        """
        idx = next(
            (i for i, s in enumerate(self.seats) if s.pid == pid),
            None,
        )
        if idx is None:
            return []
        if not self._pairs_active():
            return [self.seats[idx]]
        return [s for i, s in enumerate(self.seats) if i % 2 == idx % 2]

    def _level_key(self, pid: str) -> str:
        """
        Ключ лестницы погонов: личный в обычном режиме, ОБЩИЙ НА КОМАНДУ в парном.
        Благодаря общему ключу следующую ступень может подцепить любой из
        напарников — лестница у пары одна на двоих.
        """
        return "|".join(sorted(s.pid for s in self.team_seats(pid)))

    # ---------- Партия ----------

    def _cancel_reveal(self) -> None:
        """Снимает отложенный показ результата — например, при старте новой партии."""
        task = self.reveal_task
        self.reveal_task = None
        if task is not None:
            try:
                task.cancel()
            except Exception:  # noqa: BLE001
                pass

    def start_game(self, by_pid: str) -> None:
        if self.game is not None:
            raise IllegalMove("Партия уже начата")
        if by_pid != self.host_pid:
            raise IllegalMove("Начать партию может только создатель комнаты")
        if len(self.seats) < 2:
            raise IllegalMove("Нужно минимум 2 игрока")
        if any(not s.connected for s in self.seats):
            raise IllegalMove("Дождитесь подключения всех игроков")
        # Пары сидят через одного, поэтому состав может быть только 4 или 6.
        # Раньше движок молча откатывался в обычный режим, и никто не понимал,
        # почему включённая парная отбивка не работает.
        if self.pair_defense and len(self.seats) not in (4, 6):
            raise IllegalMove("Парная отбивка возможна только вчетвером или вшестером")

        self._cancel_reveal()
        self.result_recorded = False
        self.pending_result = None
        self.result_revealed = False
        self.result_reveal_at = None
        self.game = DurakGame(
            players=[(s.pid, s.name) for s in self.seats],
            translatable=self.translatable,
            pair_defense=self.pair_defense,
            forced_first_defender=self._resolve_forced_defender(),
        )

    def restart_game(self) -> None:
        """Новая партия тем же составом — например, если кто-то ушёл насовсем."""
        alive = [s for s in self.seats if s.connected]
        if len(alive) < 2:
            raise IllegalMove("Для новой партии нужно минимум 2 игрока на связи")
        if self.pair_defense and len(alive) not in (4, 6):
            raise IllegalMove(
                "Для парной игры нужно ровно 4 или 6 человек на связи"
            )
        self.seats = alive
        self._cancel_reveal()
        self.result_recorded = False
        self.pending_result = None
        self.result_revealed = False
        self.result_reveal_at = None
        self.game = DurakGame(
            players=[(s.pid, s.name) for s in self.seats],
            translatable=self.translatable,
            pair_defense=self.pair_defense,
            forced_first_defender=self._resolve_forced_defender(),
        )

    def _resolve_forced_defender(self) -> Optional[str]:
        """
        pid проигравшего прошлую партию — по правилам он «ходит на дурака»,
        то есть ЗАЩИЩАЕТСЯ первым в новой партии. Если его уже нет за столом,
        играем обычным порядком (младший козырь).
        """
        if not self.last_loser_pid:
            return None
        seat = self.seat_by_pid(self.last_loser_pid)
        return seat.pid if seat else None

    # ---------- Статистика и погоны ----------

    def record_result(self) -> Optional[dict]:
        """
        Итог партии. Проигрыш засчитывается всей команде проигравшего,
        а погон — только если забранные в финале карты совпали с нужной
        ступенью лестницы (в парном режиме — общей ступенью команды).
        """
        if self.game is None or self.result_recorded:
            return None
        if self.game.phase.value != "finished":
            return None

        self.result_recorded = True
        self.games_played += 1

        loser = self.game.loser
        if loser is None:
            return {"draw": True}

        seat = self.seat_by_pid(loser.pid)
        name = seat.name if seat else loser.name

        # Проигрывает вся команда: либо двое выиграли, либо двое проиграли.
        team = self.team_seats(loser.pid)
        for member in team:
            self.losses[member.pid] = self.losses.get(member.pid, 0) + 1
        self.last_loser_pid = loser.pid
        key = self._level_key(loser.pid)

        result = {
            "loser": name,
            "losers": [s.name for s in team],
            "loser_pids": [s.pid for s in team],
            "losses": self.losses[loser.pid],
            "epaulette_awarded": False,
        }

        # Погон вешается только на того, кто ЗАБРАЛ последние карты
        taken_info = self.game.last_taken
        if not taken_info or taken_info[0] != loser.pid:
            result["reason"] = "Погон не засчитан — карты в финале не были забраны"
            result.update(epaulette_for(self.levels.get(key, 0)))
            return result

        # Заход должен быть "чистым": если проигравший уже успел что-то
        # отбить в этом же заходе (в т.ч. собственным козырем), а потом
        # добрал остаток — это смешанный заход. Правило по-дворовому:
        # твоя удачная защита не должна задним числом стать погоном,
        # даже если карта физически вернулась к тебе в руку при взятии.
        if not self.game.last_taken_clean:
            level = self.levels.get(key, 0)
            result["reason"] = (
                "Погон не засчитан — в этом заходе ты уже успел отбиться, "
                "а взял лишь остаток (например, вернул свой же козырь)"
            )
            result.update(epaulette_for(level))
            return result

        level = self.levels.get(key, 0)
        outcome = evaluate_epaulette(level, taken_info[1], self.game.trump_suit)

        if outcome is None:
            need = needed_step(level)
            result["reason"] = (
                f"Погон не засчитан — нужна была карта {need}"
                if need
                else "Выше генерала звания нет"
            )
            result.update(epaulette_for(level))
            return result

        self.levels[key] = outcome["new_level"]
        result["epaulette_awarded"] = True
        result["matched"] = outcome["matched"]
        result["skipped"] = outcome["skipped"]
        result.update(epaulette_for(outcome["new_level"]))
        return result

    def standings(self) -> list[dict]:
        """Таблица сессии: звание каждого и что ему нужно подцепить дальше."""
        pairs = self._pairs_active()
        rows = []
        for i, s in enumerate(self.seats):
            # в парном режиме ступень читается по КОМАНДНОМУ ключу,
            # поэтому у обоих напарников отображается одно звание
            level = self.levels.get(self._level_key(s.pid), 0)
            rows.append(
                {
                    "pid": s.pid,
                    "name": s.name,
                    "char_id": s.char_id,
                    "connected": s.connected,
                    "team": (i % 2) if pairs else None,
                    "losses": self.losses.get(s.pid, 0),
                    **epaulette_for(level),
                }
            )
        # выше по таблице — те, кто меньше «дослужился»
        rows.sort(key=lambda r: (r["level"], r["losses"]))
        return rows

    def waiting_info(self) -> Optional[dict]:
        """
        Сколько ещё ждём отключившихся. При игре между странами связь рвётся
        регулярно, поэтому важно показывать таймер, а не висеть бесконечно.
        """
        gone = [s for s in self.seats if not s.connected and s.disconnected_at]
        if not gone:
            return None
        grace = 120
        try:
            from django.conf import settings as dj_settings

            grace = getattr(dj_settings, "RECONNECT_GRACE_SECONDS", 120)
        except Exception:  # noqa: BLE001
            pass

        oldest = min(s.disconnected_at for s in gone)
        elapsed = time.time() - oldest
        return {
            "names": [s.name for s in gone],
            "seconds_left": max(0, int(grace - elapsed)),
            "expired": elapsed >= grace,
        }

    # ---------- Состояние для клиента ----------

    def state_for(self, pid: Optional[str]) -> dict:
        lobby = {
            "code": self.code,
            "host": self.host_name,
            "host_pid": self.host_pid,
            "max_players": self.max_players,
            "started": self.game is not None,
            "can_start": self.can_start,
            "rules": {
                "translatable": self.translatable,
                "pair_defense": self.pair_defense,
            },
            "seats": [
                {
                    "pid": s.pid,
                    "name": s.name,
                    "char_id": s.char_id,
                    "connected": s.connected,
                }
                for s in self.seats
            ],
            "standings": self.standings(),
            "games_played": self.games_played,
            "waiting": self.waiting_info(),
        }

        if self.game is None:
            return {"type": "state", "in_lobby": True, "lobby": lobby, "game": None, "me": pid,
                    "revision": self.revision}

        game_state = self.game.state_for(pid)
        # подмешиваем выбранных персонажей к игрокам
        char_by_pid = {s.pid: s.char_id for s in self.seats}
        for p in game_state["players"]:
            p["char_id"] = char_by_pid.get(p["pid"], "jack")

        # Партия окончена, но результат ещё придерживаем: подсовываем клиенту
        # финальный стол вместо уже очищенного и прячем проигравшего, чтобы
        # экран итогов не выпрыгнул раньше, чем игроки увидят последний ход.
        if self.pending_result and not self.result_revealed:
            game_state["table"] = game_state.get("final_table", [])
            game_state["loser"] = None
            game_state["result_pending"] = True

        return {
            "type": "state",
            "in_lobby": False,
            "lobby": lobby,
            "game": game_state,
            "me": pid,
            "last_event": self.last_event,
            "motion_event": self.motion_event,
            "revision": self.revision,
        }


class RoomRegistry:
    """Потокобезопасный реестр всех активных комнат."""

    def __init__(self) -> None:
        self._rooms: dict[str, Room] = {}
        self._lock = threading.RLock()
        self._storage = None

    @property
    def storage(self):
        if self._storage is None:
            from django.conf import settings
            from .room_storage import RoomStorage

            self._storage = RoomStorage(settings.ROOM_STORAGE_PATH, settings.ROOM_DATABASE_URL)
        return self._storage

    @contextmanager
    def change(self, room):
        from .room_storage import decode_room, encode_room

        previous = encode_room(room)
        channels = {seat.pid: seat.channel for seat in room.seats}
        task = room.reveal_task
        try:
            yield
            room.revision += 1
            self.storage.save(room)
        except Exception:
            restored = decode_room(previous)
            for seat in restored.seats:
                seat.channel = channels[seat.pid]
            if task and not task.done() and not task.cancelling():
                restored.reveal_task = task
            vars(room).update(vars(restored))
            raise

    def find(self, code: str) -> Optional[Room]:
        with self._lock:
            room = self._rooms.get(code)
            if room is None:
                room = self.storage.load(code)
                if room is not None:
                    self._rooms[code] = room
            return room

    def get_or_create(
        self,
        code: str,
        host_name: str,
        max_players: int = 4,
        translatable: bool = True,
        pair_defense: bool = False,
    ) -> Room:
        with self._lock:
            room = self.find(code)
            if room is None:
                room = Room(
                    code=code,
                    host_name=host_name,
                    max_players=max_players,
                    translatable=translatable,
                    pair_defense=pair_defense,
                )
                self._rooms[code] = room
            return room

    def get(self, code: str) -> Optional[Room]:
        with self._lock:
            return self._rooms.get(code)

    def close(self, room: Room, by_pid: str) -> None:
        with self._lock:
            if self._rooms.get(room.code) is not room or room.host_pid != by_pid:
                raise IllegalMove("Только хозяин может закрыть комнату")
            self.storage.delete(room.code)
            del self._rooms[room.code]
            if room.reveal_task is not None:
                room.reveal_task.cancel()

    def evict_if_idle(self, code: str) -> None:
        with self._lock:
            room = self._rooms.get(code)
            if room and room.is_empty and room.reveal_task is None:
                del self._rooms[code]

    def stats(self) -> dict:
        with self._lock:
            return {
                "rooms": len(self._rooms),
                "players": sum(len(r.seats) for r in self._rooms.values()),
            }


registry = RoomRegistry()


def parse_card(data: dict) -> Card:
    """Превращает {'rank': '10', 'suit': '♥'} в объект Card с проверкой."""
    if not isinstance(data, dict):
        raise IllegalMove("Неверный формат карты")
    rank = data.get("rank")
    suit = data.get("suit")
    if not rank or not suit:
        raise IllegalMove("В карте не указаны достоинство или масть")
    return Card(rank=str(rank), suit=str(suit))
