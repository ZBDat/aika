"""Small maintenance CLI: `aikg hash-password`, `aikg rebuild`, `aikg sync`."""

from __future__ import annotations

import argparse
import getpass
import json
import sys
from pathlib import Path

from .auth import hash_password
from .config import Settings
from .index import Index
from .vault import Vault


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="aikg")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("hash-password", help="生成 argon2id 密码哈希，写入 ADMIN_PASSWORD_HASH")
    sub.add_parser("rebuild", help="删除并重建索引")
    sub.add_parser("sync", help="增量同步索引")
    args = parser.parse_args(argv)

    if args.command == "hash-password":
        password = getpass.getpass("密码: ")
        if len(password) < 8:
            print("密码至少 8 位", file=sys.stderr)
            return 2
        if password != getpass.getpass("再输一次: "):
            print("两次输入不一致", file=sys.stderr)
            return 2
        print(hash_password(password))
        return 0

    settings = Settings()
    vault = Vault(settings.vault_dir)
    vault.init_layout()
    index = Index(Path(settings.data_dir) / "index.sqlite").open()
    try:
        stats = index.rebuild(vault) if args.command == "rebuild" else index.sync(vault)
    finally:
        index.close()
    print(json.dumps(stats, ensure_ascii=False))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
