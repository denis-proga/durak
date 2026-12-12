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
    def __init__(self, path):
        self.path = Path(path)
        with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS rooms (
                    code TEXT PRIMARY KEY,
                    snapshot TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
            """)

    def load(self, code):
        with closing(sqlite3.connect(self.path, timeout=1)) as db:
            row = db.execute("SELECT snapshot FROM rooms WHERE code = ?", (code,)).fetchone()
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

    def save(self, room):
        with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
            if not room.seats:
                db.execute("DELETE FROM rooms WHERE code = ?", (room.code,))
                return
            db.execute("""
                INSERT INTO rooms (code, snapshot, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(code) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at
            """, (room.code, encode_room(room), time.time()))
