"""
WebSocket-слой.

Важно: состояние рассылается КАЖДОМУ ИГРОКУ ПЕРСОНАЛЬНО, потому что рука
видна только своему владельцу. Поэтому вместо одного broadcast'а на группу
мы шлём индивидуальный пакет в канал каждого игрока.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time

from channels.generic.websocket import AsyncWebsocketConsumer

# Балансировщики и прокси рвут соединения без активности.
# При игре между странами трафик всегда идёт через них, поэтому
# держим канал живым регулярными пингами.
KEEPALIVE_SECONDS = 25

# Сколько секунд последние карты лежат на столе, прежде чем показать итог.
# Без этой паузы финальная карта пропадала одновременно с появлением экрана
# результата — игроки просто не успевали увидеть, чем всё закончилось.
RESULT_DELAY_SECONDS = 5
ROOM_CLOSED_CODE = 4010

from .durak_engine import IllegalMove, Phase
from .rooms import parse_card, registry

logger = logging.getLogger(__name__)


class RoomConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        self.code = self.scope["url_route"]["kwargs"]["code"].upper()
        self.group = f"room_{self.code}"
        await self.accept()
        self._hello_timer = asyncio.create_task(self._close_without_hello())

    async def _close_without_hello(self):
        await asyncio.sleep(10)
        await self.close(code=4001)

    async def join_room(self, data):
        token = data.get("token")
        name = data.get("name")
        char_id = data.get("char", "jack")
        max_players = data.get("max", 4)
        mode = data.get("mode")
        if (not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token)
                or not isinstance(name, str) or not name.strip()
                or not isinstance(char_id, str) or not isinstance(max_players, int)
                or not 2 <= max_players <= 6 or mode not in ("create", "join", "resume")):
            raise IllegalMove("Проверьте данные для входа в комнату")

        name = name.strip()[:20]
        key = hashlib.sha256(token.encode("ascii")).hexdigest()
        room = registry.find(self.code)
        if room is None:
            if mode == "resume":
                await self.notify_room_closed()
                return
            if mode != "create":
                raise IllegalMove("Комната не найдена")
            room = registry.get_or_create(
                self.code, name, max_players, data.get("translatable") is not False,
                data.get("pair") is True,
            )
        elif mode == "create" and room.seats and not any(s.resume_key == key for s in room.seats):
            raise IllegalMove("Код уже занят. Создайте новый код комнаты")

        with registry.change(room):
            seat = room.join(name, char_id[:20], self.channel_name, key, resume_only=mode == "resume")

        self._hello_timer.cancel()
        self.pid = seat.pid
        self.player_name = seat.name
        self._last_pong = time.monotonic()
        await self.channel_layer.group_add(self.group, self.channel_name)
        self._keepalive = asyncio.create_task(self._keepalive_loop())
        self._schedule_result(room)
        await self.broadcast_state()

    async def _keepalive_loop(self):
        try:
            while True:
                await asyncio.sleep(KEEPALIVE_SECONDS)
                if time.monotonic() - self._last_pong >= 3 * KEEPALIVE_SECONDS:
                    await self.close(code=4008)
                    return
                await self.send_json({"type": "ping", "t": int(time.time() * 1000)})
        except asyncio.CancelledError:
            pass
        except Exception:  # noqa: BLE001
            pass

    async def disconnect(self, code):
        for task in (getattr(self, "_hello_timer", None), getattr(self, "_keepalive", None)):
            if task:
                task.cancel()
        if not hasattr(self, "pid"):
            return
        room = registry.get(self.code)
        await self.channel_layer.group_discard(self.group, self.channel_name)
        if not self._owns_seat(room):
            return
        try:
            with registry.change(room):
                room.leave(self.pid)
        except Exception:
            logger.exception("Could not save room disconnect")
            return
        await self.broadcast_state()
        registry.evict_if_idle(self.code)

    def _owns_seat(self, room):
        seat = room.seat_by_pid(getattr(self, "pid", "")) if room else None
        return seat is not None and seat.channel == self.channel_name

    # ---------- Приём действий ----------

    async def receive(self, text_data=None, bytes_data=None):
        try:
            data = json.loads(text_data or "{}")
        except json.JSONDecodeError:
            await self.send_json({"type": "error", "message": "Некорректный запрос"})
            return
        if not isinstance(data, dict):
            await self.send_json({"type": "error", "message": "Некорректный запрос"})
            return

        action = data.get("action")
        if not hasattr(self, "pid"):
            try:
                if action != "join":
                    raise IllegalMove("Сначала подключитесь к комнате")
                await self.join_room(data)
            except IllegalMove as e:
                await self.send_json({"type": "error", "message": str(e), "fatal": True})
                await self.close(code=4002)
            except Exception:
                logger.exception("Could not open room")
                await self.close(code=1011)
            return

        room = registry.get(self.code)
        if not self._owns_seat(room):
            await self.close_unowned_socket(room)
            return
        if action == "pong":
            self._last_pong = time.monotonic()
            sent = data.get("t")
            if isinstance(sent, int):
                await self.send_json({"type": "latency", "ms": int(time.time() * 1000) - sent})
            return

        try:
            command = data.get("command_id")
            if not isinstance(command, str) or not re.fullmatch(r"[0-9a-f]{32}", command):
                raise IllegalMove("Некорректный идентификатор действия")
            recent = room.recent_commands.get(self.pid, [])
            if command in recent:
                await self.send_json(room.state_for(self.pid))
                return
            game_id = room.game.game_id if room.game else None
            if "game_id" in data and data["game_id"] != game_id:
                raise IllegalMove("Партия уже сменилась")
            if action == "close_room":
                registry.close(room, self.pid)
            else:
                self.apply_command(room, action, data, recent, command)
        except IllegalMove as e:
            # Ошибка правил — личное сообщение только этому игроку,
            # остальным незачем видеть чужие неудачные попытки.
            await self.send_json({"type": "error", "message": str(e)})
            return
        except Exception:
            logger.exception("Could not save room action")
            self._schedule_result(room)
            await self.send_json({"type": "error", "message": "Действие не сохранено. Попробуйте ещё раз."})
            return

        if action == "close_room":
            await self.channel_layer.group_send(self.group, {
                "type": "room_closed", "players": [seat.pid for seat in room.seats],
            })
            return
        if action == "leave":
            await self.channel_layer.group_discard(self.group, self.channel_name)
        await self.broadcast_state()
        if action == "leave":
            await self.close(code=1000)
            registry.evict_if_idle(self.code)
            return
        self._schedule_result(room)

    def apply_command(self, room, action, data, recent, command):
        with registry.change(room):
            if action == "leave":
                room.leave(self.pid, release_lobby_seat=True)
                room.last_event = {"kind": "leave", "name": self.player_name}
                return
            self.handle_action(room, action, data)
            if action in ("attack", "defend", "translate", "show_trump", "take"):
                room.motion_event = {"id": room.revision + 1, "kind": action, "pid": self.pid}
            elif action in ("start", "restart"):
                room.motion_event = None
                room.recent_commands.clear()
                recent = []
            room.recent_commands[self.pid] = [*recent, command]
            if room.pending_result and not room.result_revealed and room.result_reveal_at is None:
                room.result_reveal_at = time.time() + RESULT_DELAY_SECONDS

    def _schedule_result(self, room):
        if room.pending_result and not room.result_revealed and room.reveal_task is None:
            room.reveal_task = asyncio.create_task(self._reveal_result_later(room))

    async def _reveal_result_later(self, room) -> None:
        """Держит последний стол RESULT_DELAY_SECONDS, потом публикует итог партии."""
        me = asyncio.current_task()
        try:
            await asyncio.sleep(max(0, (room.result_reveal_at or time.time()) - time.time()))
            with registry.change(room):
                room.result_revealed = True
                room.last_event = {"kind": "game_over", **(room.pending_result or {})}
            await self.broadcast_state()
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.exception("Could not publish game result")
        finally:
            if room.reveal_task is me:
                room.reveal_task = None
            registry.evict_if_idle(self.code)

    def handle_action(self, room, action: str, data: dict) -> None:
        if action == "start":
            room.start_game(self.pid)
            room.last_event = {"kind": "start"}
            return

        if action == "restart":
            room.restart_game()
            room.last_event = {"kind": "restart"}
            return

        if action == "set_char":
            room.set_character(self.pid, (data.get("char") or "")[:20])
            room.last_event = {"kind": "char", "name": self.player_name}
            return

        game = room.game
        if game is None:
            raise IllegalMove("Партия ещё не началась")

        if action == "attack":
            card = parse_card(data.get("card"))
            game.attack_with(self.pid, card)
            room.last_event = {"kind": "attack", "by": self.player_name, "card": card.to_dict()}

        elif action == "defend":
            card = parse_card(data.get("card"))
            slot_index = int(data.get("slot", 0))
            game.defend_with(self.pid, slot_index, card)
            room.last_event = {"kind": "defend", "by": self.player_name, "card": card.to_dict()}

        elif action == "translate":
            card = parse_card(data.get("card"))
            game.translate(self.pid, card)
            room.last_event = {"kind": "translate", "by": self.player_name, "card": card.to_dict()}

        elif action == "show_trump":
            card = parse_card(data.get("card"))
            shown = game.show_trump_translate(self.pid, card)
            room.last_event = {
                "kind": "show_trump",
                "by": self.player_name,
                "card": shown["card"],
            }

        elif action == "take":
            game.take(self.pid)
            room.last_event = {"kind": "take", "by": self.player_name}

        elif action == "ready":
            game.pass_turn(self.pid)
            room.last_event = {"kind": "ready", "by": self.player_name}

        elif action == "unready":
            game.unpass(self.pid)
            room.last_event = {"kind": "unready", "by": self.player_name}

        elif action == "resolve":
            game.resolve_bout()
            room.last_event = {"kind": "resolve"}

        else:
            raise IllegalMove(f"Неизвестное действие: {action}")

        self.maybe_auto_resolve(room)

    def maybe_auto_resolve(self, room) -> None:
        """
        Заход закрывается сам, когда:
          * защищающийся взял карты, и подкидывать больше некому/нечего, либо
          * всё отбито и все включили движок готовности.
        """
        game = room.game
        if game is None or game.phase is not Phase.ATTACK or not game.table:
            return

        if game.defender_took:
            if game.everyone_passed() or not any(
                game.legal_throw_ins(p.pid) for p in game.throwers()
            ):
                taker = game.defender.pid
                taker_name = game.defender.name
                game.resolve_bout()
                room.last_event = {
                    "kind": "bout_over",
                    "took": True,
                    "taker": taker,
                    "taker_name": taker_name,
                }
                # результат не публикуем сразу — придержим его в pending
                result = room.record_result()
                if result:
                    room.pending_result = result
                    room.result_revealed = False
            return

        if game.all_beaten() and game.everyone_passed():
            took = game.defender_took
            taker = game.defender.pid
            taker_name = game.defender.name
            game.resolve_bout()
            room.last_event = {
                "kind": "bout_over",
                "took": took,
                "taker": taker if took else None,
                "taker_name": taker_name if took else None,
            }

        # исход мог стать очевидным ещё до конца захода — не заставляем ждать
        if game.phase is Phase.ATTACK:
            forced = game.force_finish()
            if forced:
                room.last_event = {"kind": "forced_end", "loser": forced.name}

        # партия могла завершиться — фиксируем результат, но показываем
        # его только через RESULT_DELAY_SECONDS (см. _reveal_result_later)
        result = room.record_result()
        if result:
            room.pending_result = result
            room.result_revealed = False

    # ---------- Рассылка ----------

    async def broadcast_state(self) -> None:
        """Просим каждого участника группы отправить себе свой личный срез состояния."""
        await self.channel_layer.group_send(self.group, {"type": "push_state"})

    async def push_state(self, event) -> None:
        room = registry.get(self.code)
        if not self._owns_seat(room):
            await self.close_unowned_socket(room)
            return
        await self.send_json(room.state_for(self.pid))

    async def room_closed(self, event) -> None:
        if self.pid in event["players"]:
            await self.notify_room_closed()

    async def close_unowned_socket(self, room) -> None:
        if room is None:
            await self.notify_room_closed()
        else:
            await self.close(code=4009)

    async def notify_room_closed(self) -> None:
        await self.send_json({"type": "room_closed"})
        await self.close(code=ROOM_CLOSED_CODE)

    async def send_json(self, payload: dict) -> None:
        await self.send(text_data=json.dumps(payload, ensure_ascii=False))
