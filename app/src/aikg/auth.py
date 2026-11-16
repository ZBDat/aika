"""Single-user session auth: argon2 password, signed cookie, login throttling."""

from __future__ import annotations

import hmac
import time
import threading
from dataclasses import dataclass, field

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import HTTPException, Request, status
from itsdangerous import BadSignature, URLSafeTimedSerializer

from .config import Settings

_hasher = PasswordHasher()

SESSION_SALT = "aikg-session"


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, settings: Settings) -> bool:
    if settings.admin_password_hash:
        try:
            return _hasher.verify(settings.admin_password_hash, password)
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            return False
    if settings.admin_password:
        return hmac.compare_digest(password, settings.admin_password)
    return False


def serializer(settings: Settings, secret: str) -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(secret, salt=SESSION_SALT)


def issue_token(settings: Settings, secret: str) -> str:
    return serializer(settings, secret).dumps({"sub": "admin"})


def read_token(settings: Settings, secret: str, token: str) -> dict[str, str] | None:
    try:
        data = serializer(settings, secret).loads(token, max_age=settings.session_max_age)
    except BadSignature:
        return None
    if not isinstance(data, dict) or data.get("sub") != "admin":
        return None
    return data


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",", 1)[0].strip()
    return request.client.host if request.client else "unknown"


@dataclass
class LoginThrottle:
    max_failures: int = 5
    window_seconds: int = 300
    _failures: dict[str, list[float]] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def _prune(self, key: str, now: float) -> list[float]:
        entries = [stamp for stamp in self._failures.get(key, []) if now - stamp < self.window_seconds]
        if entries:
            self._failures[key] = entries
        else:
            self._failures.pop(key, None)
        return entries

    def blocked(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            return len(self._prune(key, now)) >= self.max_failures

    def failure(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            entries = self._prune(key, now)
            entries.append(now)
            self._failures[key] = entries

    def reset(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)

    def retry_after(self, key: str) -> int:
        now = time.monotonic()
        with self._lock:
            entries = self._prune(key, now)
            if len(entries) < self.max_failures:
                return 0
            return max(1, int(self.window_seconds - (now - entries[0])))


def require_session(request: Request) -> str:
    settings: Settings = request.app.state.settings
    token = request.cookies.get(settings.cookie_name)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "未登录")
    data = read_token(settings, request.app.state.secret, token)
    if data is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "会话已失效")
    return data["sub"]
