"""FastAPI application factory.

Run with: uvicorn aikg.main:create_app --factory --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .api import admin as admin_api
from .api import auth as auth_api
from .api import events as events_api
from .api import graph as graph_api
from .api import inbox
from .api import atlas
from .api import organize, generate
from .api import notes as notes_api
from .api import views_router
from .auth import LoginThrottle
from .config import Settings, resolve_secret
from .git_sync import GitSync
from .index import Index
from .vault import Vault, VaultError
from .watcher import EventBus, VaultWatcher

log = logging.getLogger("aikg")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    settings.check()

    secret = resolve_secret(settings)
    vault = Vault(settings.vault_dir)
    vault.init_layout()
    index = Index(Path(settings.data_dir) / "index.sqlite").open()
    bus = EventBus()
    throttle = LoginThrottle(
        max_failures=settings.login_max_failures,
        window_seconds=settings.login_window_seconds,
    )
    git = GitSync(
        vault.root,
        enabled=settings.git_enabled,
        interval_seconds=settings.git_interval_seconds,
        author_name=settings.git_author_name,
        author_email=settings.git_author_email,
    )
    watcher = VaultWatcher(
        vault,
        index,
        bus,
        force_polling=settings.watch_force_polling,
        debounce_ms=settings.watch_debounce_ms,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        stats = index.sync(vault)
        log.info(
            "vault ready at %s (%s notes, %s indexed)",
            vault.root,
            stats["total"],
            stats["upserted"],
        )
        await _ensure_repo(git)
        await watcher.start()
        await git.start()
        try:
            yield
        finally:
            await watcher.stop()
            await git.stop()
            index.close()

    app = FastAPI(
        title="aikg",
        version=__version__,
        lifespan=lifespan,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )

    app.state.settings = settings
    app.state.secret = secret
    app.state.vault = vault
    app.state.index = index
    app.state.bus = bus
    app.state.throttle = throttle
    app.state.git = git
    app.state.watcher = watcher

    @app.exception_handler(VaultError)
    async def vault_error_handler(_: Request, exc: VaultError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})

    @app.get("/api/health")
    def health(request: Request) -> dict[str, object]:
        stats = request.app.state.index.stats()
        return {
            "status": "ok",
            "version": __version__,
            "notes": stats["notes"],
            "links": stats["links"],
            "git": settings.git_enabled,
        }

    app.include_router(auth_api.router)
    app.include_router(notes_api.router)
    app.include_router(views_router)
    app.include_router(graph_api.router)
    app.include_router(inbox.router)
    app.include_router(atlas.router)
    app.include_router(organize.router)
    app.include_router(generate.router)
    app.include_router(admin_api.router)
    app.include_router(events_api.router)

    dist = Path(settings.web_dist) if settings.web_dist else None
    if dist and (dist / "index.html").exists():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    else:
        @app.get("/", include_in_schema=False)
        def placeholder() -> dict[str, str]:
            return {
                "service": "aikg",
                "hint": "前端未构建：先运行 npm run build，或设置 WEB_DIST",
            }

    return app


async def _ensure_repo(git: GitSync) -> None:
    await asyncio.to_thread(git.ensure_repo)
