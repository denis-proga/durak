"""
Интеграционный тест: две настоящие WebSocket-сессии играют партию.
Проверяет весь стек — consumer, реестр комнат, движок, приватность рук.
"""

import asyncio
import json
import os
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "durak_server.settings")
django.setup()

from channels.testing import WebsocketCommunicator  # noqa: E402
from django.test import override_settings  # noqa: E402

from durak_server.asgi import application  # noqa: E402
from game.consumers import registry  # noqa: E402

results = []


def check(name, ok):
    results.append((name, bool(ok)))
    print(f"{'✓' if ok else '✗'} {name}")


async def connect(code, name, char="jack", *, token=None, mode="join", **params):
    comm = WebsocketCommunicator(application, f"/ws/room/{code}/")
    connected, _ = await comm.connect()
    if connected:
        await send(comm, {"action": "join", "mode": mode, "token": token or secrets.token_hex(32),
                          "name": name, "char": char, **params})
    return comm, connected


async def recv(comm, timeout=3):
    raw = await asyncio.wait_for(comm.receive_from(), timeout=timeout)
    return json.loads(raw)


async def drain(comm, n=6):
    """Считывает накопившиеся пакеты, возвращает последний state."""
    last = None
    for _ in range(n):
        try:
            msg = await asyncio.wait_for(comm.receive_from(), timeout=0.35)
            data = json.loads(msg)
            if data.get("type") == "state":
                last = data
            elif data.get("type") == "error":
                print(f"    ! ошибка сервера: {data['message']}")
        except asyncio.TimeoutError:
            break
    return last


async def send(comm, payload):
    if payload.get("action") not in ("join", "pong") and "command_id" not in payload:
        payload = {**payload, "command_id": secrets.token_hex(16)}
    await comm.send_to(text_data=json.dumps(payload))


async def main():
    print("=== Подключение и лобби ===")
    a_key, b_key = secrets.token_hex(32), secrets.token_hex(32)
    a, ok_a = await connect("TEST01", "Денис", token=a_key, mode="create")
    check("первый игрок подключился", ok_a)
    st = await recv(a)
    check("пришло состояние лобби", st["in_lobby"] is True)
    check("создатель комнаты — первый вошедший", st["lobby"]["host"] == "Денис")

    b, ok_b = await connect("TEST01", "Максим", char="mei", token=b_key)
    check("второй игрок подключился", ok_b)
    await drain(a)
    st_b = await drain(b)
    check("в лобби двое", len(st_b["lobby"]["seats"]) == 2)
    check("можно начинать", st_b["lobby"]["can_start"] is True)

    print("\n=== Запрет старта не-хостом ===")
    await send(b, {"action": "start"})
    err = None
    for _ in range(4):
        try:
            msg = json.loads(await asyncio.wait_for(b.receive_from(), timeout=0.4))
            if msg.get("type") == "error":
                err = msg
                break
        except asyncio.TimeoutError:
            break
    check("не-хост не может начать партию", err is not None)

    print("\n=== Старт партии ===")
    await send(a, {"action": "start"})
    st_a = await drain(a)
    st_b = await drain(b)
    check("партия началась", st_a["in_lobby"] is False)
    check("каждому роздано 6 карт", len(st_a["game"]["my_hand"]) == 6)
    check("козырь определён", bool(st_a["game"]["trump_suit"]))
    check("в колоде осталось 24", st_a["game"]["deck_count"] == 24)

    print("\n=== Приватность рук ===")
    hand_a = {(c["rank"], c["suit"]) for c in st_a["game"]["my_hand"]}
    hand_b = {(c["rank"], c["suit"]) for c in st_b["game"]["my_hand"]}
    check("руки у игроков разные", hand_a != hand_b)
    check("чужие карты не раскрыты", all("hand" not in p for p in st_a["game"]["players"]))
    check("видно лишь количество чужих карт",
          all(p["card_count"] == 6 for p in st_a["game"]["players"]))

    print("\n=== Ход не в свою очередь ===")
    attacker_pid = st_a["game"]["attacker"]
    att_comm, att_state, def_comm = (
        (a, st_a, b) if attacker_pid == st_a["me"] else (b, st_b, a)
    )
    def_state = st_b if att_comm is a else st_a

    await send(def_comm, {"action": "attack", "card": def_state["game"]["my_hand"][0]})
    err = None
    for _ in range(4):
        try:
            msg = json.loads(await asyncio.wait_for(def_comm.receive_from(), timeout=0.4))
            if msg.get("type") == "error":
                err = msg
                break
        except asyncio.TimeoutError:
            break
    check("защищающийся не может атаковать первым", err is not None)

    print("\n=== Атака и защита ===")
    card = att_state["game"]["my_hand"][0]
    await send(att_comm, {"action": "attack", "card": card})
    s1 = await drain(att_comm)
    s2 = await drain(def_comm)
    check("карта появилась на столе", len(s1["game"]["table"]) == 1)
    check("оба видят стол", len(s2["game"]["table"]) == 1)
    check("у атакующего стало 5 карт", len(s1["game"]["my_hand"]) == 5)

    print("\n=== Недопустимое подкидывание ===")
    table_rank = s1["game"]["table"][0]["attack"]["rank"]
    wrong = next(
        (c for c in s1["game"]["my_hand"] if c["rank"] != table_rank), None
    )
    if wrong:
        await send(att_comm, {"action": "attack", "card": wrong})
        err = None
        for _ in range(4):
            try:
                msg = json.loads(await asyncio.wait_for(att_comm.receive_from(), timeout=0.4))
                if msg.get("type") == "error":
                    err = msg
                    break
            except asyncio.TimeoutError:
                break
        check("карту другого достоинства подкинуть нельзя", err is not None)

    print("\n=== Взятие карт и закрытие захода ===")
    before = len(s2["game"]["my_hand"])
    await send(def_comm, {"action": "take"})
    s_def = await drain(def_comm)
    s_att = await drain(att_comm)

    # Заход закроется сразу, если атакующему нечего подкинуть,
    # иначе он должен включить движок готовности.
    if s_def["game"]["table"]:
        check("пока есть чем подкидывать — стол не закрыт", s_def["game"]["defender_took"] is True)
        await send(att_comm, {"action": "ready"})
        s_att = await drain(att_comm)
        s_def = await drain(def_comm)
    else:
        check("нечего подкидывать — заход закрылся сам", True)

    check("стол очищен", len(s_att["game"]["table"]) == 0)
    check("защищающийся забрал карты со стола", len(s_def["game"]["my_hand"]) > before)
    check("колода уменьшилась после добора", s_att["game"]["deck_count"] < 24)

    print("\n=== Обрыв связи ставит партию на паузу ===")
    next_attacker, next_state = (
        (att_comm, s_att) if s_att["game"]["attacker"] == s_att["me"] else (def_comm, s_def)
    )
    attack_command = {"action": "attack", "card": next_state["game"]["my_hand"][0],
                      "command_id": secrets.token_hex(16), "game_id": next_state["game"]["game_id"]}
    await send(next_attacker, attack_command)
    await drain(a)
    before_disconnect = await drain(b)
    check("перед обрывом на столе есть сыгранная карта", len(before_disconnect["game"]["table"]) == 1)
    await b.disconnect()
    await asyncio.sleep(0.3)
    s_pause = await drain(a)
    if s_pause:
        check("партия на паузе", s_pause["game"]["paused"] is True)
        check("сервер называет отключившегося",
              s_pause["game"]["disconnected"][0]["name"] == "Максим")
    else:
        check("партия на паузе", False)
        check("сервер называет отключившегося", False)

    print("\n=== Возврат игрока на своё место ===")
    b2, ok_b2 = await connect("TEST01", "Максим", char="mei", token=b_key, mode="resume")
    check("игрок переподключился", ok_b2)
    s_back = await drain(b2)
    check("партия продолжается", s_back["game"]["paused"] is False)
    check("сохранена точная рука игрока",
          s_back["game"]["my_hand"] == before_disconnect["game"]["my_hand"])
    check("это то же самое место", s_back["me"] == st_b["me"])
    for field in ("game_id", "attacker", "defender", "deck_count", "trump_card", "table"):
        check(f"после возвращения сохранено поле {field}",
              s_back["game"][field] == before_disconnect["game"][field])
    check("выбранный персонаж сохранился",
          next(p["char_id"] for p in s_back["game"]["players"] if p["pid"] == s_back["me"]) == "mei")

    print("\n=== Все сокеты закрыты, состояние загружается с диска ===")
    original_deck = list(registry.get("TEST01").game.deck)
    await a.disconnect()
    await b2.disconnect()
    check("комната вытеснена из памяти", registry.get("TEST01") is None)
    registry._storage = None
    b3, _ = await connect("TEST01", "Максим", token=b_key, mode="resume")
    after_restart = await recv(b3)
    check("партия и место сохранились", after_restart["game"]["game_id"] == s_back["game"]["game_id"]
          and after_restart["me"] == s_back["me"])
    check("сохранена точная рука и карты на столе", after_restart["game"]["my_hand"] == s_back["game"]["my_hand"]
          and after_restart["game"]["table"] == s_back["game"]["table"])
    check("колода восстановлена в точном порядке", registry.get("TEST01").game.deck == original_deck)
    check("пауза сохраняется до возврата второго игрока", after_restart["game"]["paused"])
    a2, _ = await connect("TEST01", "Денис", token=a_key, mode="resume")
    s_a = await drain(a2)
    check("после возврата обоих партия продолжается", not s_a["game"]["paused"])
    await drain(b3)
    attack_socket = a2 if s_a["game"]["attacker"] == s_a["me"] else b3
    await send(attack_socket, attack_command)
    replay = await recv(attack_socket)
    check("повтор подтверждённой команды не применён", replay["game"]["table"] == s_a["game"]["table"]
          and replay["revision"] == s_a["revision"])

    wrong, _ = await connect("TEST01", "Максим", mode="resume")
    denied = await recv(wrong)
    check("одного имени недостаточно для восстановления", denied["type"] == "error" and denied["fatal"])
    await wrong.disconnect()

    a3, _ = await connect("TEST01", "Денис", token=a_key, mode="resume")
    replacement = await recv(a3)
    old_socket = await a2.receive_output(timeout=3)
    check("новая вкладка получила то же место", replacement["me"] == s_a["me"])
    check("предыдущий сокет закрыт", old_socket["type"] == "websocket.close" and old_socket["code"] == 4009)
    await a2.disconnect()
    check("закрытие старой вкладки не ставит партию на паузу", not (await drain(b3))["game"]["paused"])

    print("\n=== Изоляция комнат ===")
    c, _ = await connect("TEST02", "Оля", mode="create")
    st_c = await recv(c)
    check("новая комната пуста и независима", len(st_c["lobby"]["seats"]) == 1)
    check("код комнаты свой", st_c["lobby"]["code"] == "TEST02")
    d, _ = await connect("TEST02", "Оля", char="mei")
    twins = await recv(d)
    seats = twins["lobby"]["seats"]
    check("два одинаковых имени сохранены без суффиксов", [seat["name"] for seat in seats] == ["Оля", "Оля"])
    check("тёзки различаются местом и персонажем", len({seat["pid"] for seat in seats}) == 2
          and len({seat["char_id"] for seat in seats}) == 2)
    await send(d, {"action": "start"})
    check("тёзка хоста не наследует его права", (await recv(d))["type"] == "error")

    print("\n=== Шесть подключений в парной партии ===")
    pair_players = []
    for i, char in enumerate(("amir", "mei", "oksana", "jack", "lukas", "lucia")):
        conn, _ = await connect("TEST03", "Игрок", char=char, mode="create" if i == 0 else "join",
                                max=6, pair=True)
        await recv(conn)
        pair_players.append(conn)
    await send(pair_players[0], {"action": "start"})
    pair_states = await asyncio.gather(*(drain(conn, n=10) for conn in pair_players))
    paired = pair_states[0]["game"]["players"]
    check("парная партия запущена для всех шести игроков", all(state["game"]["rules"]["pair_defense"]
          for state in pair_states))
    check("команды по-прежнему сидят через одного", [p["team"] for p in paired] == [0, 1, 0, 1, 0, 1])
    check("имена не мешают выбору места и персонажа", len({p["pid"] for p in paired}) == 6
          and len({p["char_id"] for p in paired}) == 6)
    check("у шести игроков приватные непересекающиеся руки", len({(card["rank"], card["suit"])
          for state in pair_states for card in state["game"]["my_hand"]}) == 36)

    print("\n=== Закрытие комнаты ===")
    await drain(a3)
    await drain(b3)
    await send(b3, {"action": "close_room"})
    denied = await recv(b3)
    check("гость не может закрыть комнату", denied["type"] == "error" and registry.get("TEST01") is not None)

    await send(a3, {"action": "close_room"})
    notices = await asyncio.gather(recv(a3), recv(b3))
    closed = await asyncio.gather(a3.receive_output(), b3.receive_output())
    check("хозяин закрыл начатую партию для обоих игроков",
          all(notice["type"] == "room_closed" for notice in notices)
          and all(event["type"] == "websocket.close" and event["code"] == 4010 for event in closed))
    check("закрытая комната удалена из хранилища и памяти",
          registry.storage.load("TEST01") is None and registry.get("TEST01") is None)
    check("другая комната по-прежнему открыта", registry.get("TEST02") is not None)

    restored, _ = await connect("TEST01", "Денис", token=a_key, mode="resume")
    restored_notice = await recv(restored)
    restored_response = await restored.receive_output()
    check("закрытая партия не восстанавливается по старому токену",
          restored_notice["type"] == "room_closed" and restored_response["type"] == "websocket.close"
          and restored_response["code"] == 4010)
    old_code, _ = await connect("TEST01", "Новый игрок")
    not_found = await recv(old_code)
    check("в закрытую комнату нельзя войти по коду", not_found["type"] == "error" and not_found["fatal"])

    for comm in (a3, b3, restored, old_code, c, d, *pair_players):
        await comm.disconnect()

    passed = sum(1 for _, ok in results if ok)
    total = len(results)
    print(f"\n{'=' * 44}")
    print(f"Пройдено: {passed}/{total}")
    if passed < total:
        print("Провалились:")
        for name, ok in results:
            if not ok:
                print(f"  - {name}")
    return passed == total


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        with override_settings(
            ROOM_STORAGE_PATH=Path(directory) / "rooms.sqlite3",
            ROOM_DATABASE_URL=os.environ.get("DURAK_TEST_DATABASE_URL", ""),
        ):
            raise SystemExit(0 if asyncio.run(main()) else 1)
