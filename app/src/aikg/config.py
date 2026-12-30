"""Runtime configuration.

Everything comes from environment variables (or a local .env file). Defaults
target `docker compose up` on a LAN host: vault at /vault, data at /data.
"""

from __future__ import annotations

import secrets
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Storage
    vault_dir: Path = Path("./vault")
    data_dir: Path = Path("./data")
    web_dist: Path | None = None

    # Auth
    admin_password_hash: str = ""  # argon2id hash, preferred
    admin_password: str = ""  # plaintext fallback for local development only
    session_secret: str = ""  # empty -> generated once and stored in data_dir
    session_max_age: int = 60 * 60 * 24 * 14
    cookie_name: str = "aikg_session"
    cookie_secure: bool = False
    login_max_failures: int = 5
    login_window_seconds: int = 300

    # Git (vault is its own repository)
    git_enabled: bool = True
    git_interval_seconds: int = 300
    git_author_name: str = "aikg"
    git_author_email: str = "aikg@localhost"

    # File watching
    watch_force_polling: bool = True
    watch_debounce_ms: int = 300

    # Product knobs (unused in M0, defined so config stays stable)
    llm_enabled: bool = False
    deepseek_api_key: str = ""
    deepseek_model: str = "deepseek-chat"
    fade_after_days: int = 30
    max_generation_nodes: int = 200

    def check(self) -> None:
        if not self.admin_password_hash and not self.admin_password:
            raise RuntimeError(
                "未配置密码：请设置 ADMIN_PASSWORD_HASH（推荐，用 `aikg hash-password` 生成）"
                "或本地开发用的 ADMIN_PASSWORD。"
            )


def resolve_secret(settings: Settings) -> str:
    """Return the cookie-signing secret, generating and persisting one if absent."""
    if settings.session_secret:
        return settings.session_secret
    path = Path(settings.data_dir) / "session_secret"
    if path.exists():
        return path.read_text("utf-8").strip()
    path.parent.mkdir(parents=True, exist_ok=True)
    secret = secrets.token_urlsafe(48)
    path.write_text(secret + "\n", encoding="utf-8")
    try:
        path.chmod(0o600)
    except OSError:  # pragma: no cover - platform dependent
        pass
    return secret
