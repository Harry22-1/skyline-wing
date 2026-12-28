import sqlite3
import json
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title="Skyline Wing Multiplayer & Leaderboard API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

DB_PATH = "scores.db"

def init_db() -> None:
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS leaderboard (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                nickname TEXT NOT NULL,
                craft TEXT NOT NULL,
                score INTEGER NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )

init_db()

class ScoreInput(BaseModel):
    nickname: str
    craft: str
    score: int

@app.get("/api/leaderboard")
def get_top_scores() -> list[dict]:
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT nickname, craft, score
            FROM leaderboard
            ORDER BY score DESC, created_at ASC
            LIMIT 10
            """
        ).fetchall()
    return [dict(row) for row in rows]

@app.post("/api/score")
def submit_score(entry: ScoreInput) -> dict:
    clean_name = entry.nickname.strip()[:15] or "Pilot"
    clean_craft = entry.craft.strip().upper()[:10] or "JET"
    safe_score = max(0, entry.score)

    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            "INSERT INTO leaderboard (nickname, craft, score) VALUES (?, ?, ?)",
            (clean_name, clean_craft, safe_score),
        )

    return {"status": "saved", "leaderboard": get_top_scores()}

# --- REAL-TIME MULTIPLAYER WEBSOCKET MANAGER ---
class ConnectionManager:
    def __init__(self) -> None:
        self.active_connections: dict[str, WebSocket] = {}

    async def connect(self, client_id: str, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections[client_id] = websocket

    def disconnect(self, client_id: str) -> None:
        self.active_connections.pop(client_id, None)

    async def broadcast(self, sender_id: str, message: str) -> None:
        disconnected = []
        for cid, ws in self.active_connections.items():
            if cid != sender_id:
                try:
                    await ws.send_text(message)
                except Exception:
                    disconnected.append(cid)
        for cid in disconnected:
            self.disconnect(cid)

manager = ConnectionManager()

@app.websocket("/ws/{client_id}")
async def websocket_endpoint(websocket: WebSocket, client_id: str) -> None:
    await manager.connect(client_id, websocket)
    try:
        while True:
            data = await websocket.receive_text()
            await manager.broadcast(client_id, data)
    except WebSocketDisconnect:
        manager.disconnect(client_id)
        await manager.broadcast(client_id, json.dumps({"type": "leave", "id": client_id}))