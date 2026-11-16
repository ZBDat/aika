from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..auth import read_token

router = APIRouter(tags=["events"])

PING_INTERVAL = 25


@router.websocket("/api/events")
async def events(websocket: WebSocket) -> None:
    settings = websocket.app.state.settings
    token = websocket.cookies.get(settings.cookie_name)
    if not token or read_token(settings, websocket.app.state.secret, token) is None:
        await websocket.close(code=1008, reason="unauthorized")
        return

    bus = websocket.app.state.bus
    await websocket.accept()
    queue = bus.subscribe()
    try:
        await websocket.send_json(
            {"type": "hello", "at": datetime.now(timezone.utc).isoformat()}
        )
        while True:
            try:
                message = await asyncio.wait_for(queue.get(), timeout=PING_INTERVAL)
            except asyncio.TimeoutError:
                await websocket.send_json({"type": "ping"})
                continue
            await websocket.send_json(message)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        bus.unsubscribe(queue)
