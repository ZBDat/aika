from __future__ import annotations

from fastapi import Request

from ..config import Settings
from ..git_sync import GitSync
from ..index import Index
from ..vault import Vault
from ..watcher import EventBus


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_vault(request: Request) -> Vault:
    return request.app.state.vault


def get_index(request: Request) -> Index:
    return request.app.state.index


def get_bus(request: Request) -> EventBus:
    return request.app.state.bus


def get_git(request: Request) -> GitSync:
    return request.app.state.git
