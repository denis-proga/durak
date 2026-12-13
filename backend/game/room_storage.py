"""Server-only snapshots for the single-process room registry."""

import json
import random
import sqlite3
import time
from contextlib import closing
from dataclasses import asdict, fields
from pathlib import Path

from .durak_engine import Card, DurakGame, Phase, Player, Slot


def game_snapshot(game):
    state = vars(game).copy()
    state.update(
        rng=game.rng.getstate(),
        players=[asdict(player) for player in game.players],
        deck=[card.to_dict() for card in game.deck],
        discard=[card.to_dict() for card in game.discard],
        trump_card=game.trump_card.to_dict(),
        table=[slot.to_dict() for slot in game.table],
        final_table=[slot.to_dict() for slot in game.final_table],
        passed=sorted(game.passed),
        trump_shown_by=sorted(game.trump_shown_by),
        loser=game.loser.pid if game.loser else None,
        last_taken=(game.last_taken[0], [card.to_dict() for card in game.last_taken[1]])
        if game.last_taken else None,
    )
    return state


def restore_game(state):
    def cards(values):
        return [Card(**value) for value in values]

    def slots(values):
        return [Slot(Card(**value["attack"]), Card(**value["defense"]) if value["defense"] else None)
                for value in values]

    players = [Player(**{**player, "hand": cards(player["hand"])}) for player in state["players"]]
    rng = random.Random()
    version, internal, gaussian = state["rng"]
    rng.setstate((version, tuple(internal), gaussian))
    taken = state["last_taken"]
    game = DurakGame.__new__(DurakGame)
    vars(game).update(
        state,
        rng=rng,
        players=players,
        deck=cards(state["deck"]),
        discard=cards(state["discard"]),
        trump_card=Card(**state["trump_card"]),
        table=slots(state["table"]),
        final_table=slots(state["final_table"]),
        passed=set(state["passed"]),
        trump_shown_by=set(state["trump_shown_by"]),
        phase=Phase(state["phase"]),
        loser=next((player for player in players if player.pid == state["loser"]), None),
        last_taken=(taken[0], cards(taken[1])) if taken else None,
    )
    return game


def encode_room(room):
    state = {item.name: getattr(room, item.name) for item in fields(room)
             if item.name not in {"game", "seats", "reveal_task"}}
    state["seats"] = [{**asdict(seat), "channel": None} for seat in room.seats]
    state["game"] = game_snapshot(room.game) if room.game else None
    return json.dumps({"version": 1, "room": state}, ensure_ascii=False, separators=(",", ":"))


def decode_room(payload):
    from .rooms import Room, Seat

    snapshot = json.loads(payload)
    if snapshot["version"] != 1:
        raise ValueError("Unsupported room snapshot version")
    state = snapshot["room"]
    state["seats"] = [Seat(**seat) for seat in state["seats"]]
    state["game"] = restore_game(state["game"]) if state["game"] else None
    return Room(**state)


class RoomStorage:
    def __init__(self, path, database_url=""):
        self.path = Path(path)
        self.database_url = database_url
        self._postgres = None
        self._table = "durak_rooms" if database_url else "rooms"
        self._placeholder = "%s" if database_url else "?"
        self._execute(f"""
            CREATE TABLE IF NOT EXISTS {self._table} (
                code TEXT PRIMARY KEY,
                snapshot TEXT NOT NULL,
                updated_at DOUBLE PRECISION NOT NULL
            )
        """)

    def _execute(self, sql, params=(), *, fetch=False):
        if not self.database_url:
            with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
                cursor = db.execute(sql, params)
                return cursor.fetchone() if fetch else None

        import psycopg

        for attempt in range(2):
            try:
                if self._postgres is None or self._postgres.closed:
                    self._postgres = psycopg.connect(
                        self.database_url, autocommit=True, connect_timeout=5,
                        prepare_threshold=None,
                    )
                with self._postgres.cursor() as cursor:
                    cursor.execute(sql, params)
                    return cursor.fetchone() if fetch else None
            except psycopg.OperationalError:
                if self._postgres is not None:
                    self._postgres.close()
                    self._postgres = None
                if attempt:
                    raise

    def load(self, code):
        row = self._execute(
            f"SELECT snapshot FROM {self._table} WHERE code = {self._placeholder}", (code,), fetch=True,
        )
        if row is None:
            return None
        room = decode_room(row[0])
        now = time.time()
        for seat in room.seats:
            seat.connected = False
            seat.disconnected_at = seat.disconnected_at or now
            if room.game:
                room.game.set_connected(seat.pid, False)
        return room

    def delete(self, code):
        self._execute(f"DELETE FROM {self._table} WHERE code = {self._placeholder}", (code,))

    def save(self, room):
        if not room.seats:
            self.delete(room.code)
            return
        placeholders = ", ".join([self._placeholder] * 3)
        self._execute(f"""
            INSERT INTO {self._table} (code, snapshot, updated_at) VALUES ({placeholders})
            ON CONFLICT(code) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at
        """, (room.code, encode_room(room), time.time()))
