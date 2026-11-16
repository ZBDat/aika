from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from aikg.config import Settings  # noqa: E402


@pytest.fixture()
def settings(tmp_path: Path) -> Settings:
    return Settings(
        vault_dir=tmp_path / "vault",
        data_dir=tmp_path / "data",
        admin_password="test-password",
        session_secret="test-secret-please-ignore",
        git_enabled=False,
        watch_force_polling=True,
        watch_debounce_ms=50,
        _env_file=None,
    )
