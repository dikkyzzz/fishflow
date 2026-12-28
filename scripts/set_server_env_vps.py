"""Set/replace env keys in the FishFlow cloud server .env on the production VPS.

Values NEVER live in this file: each key's value is read from an environment
variable of the same name. The .env is never printed — only masked confirmations.

Usage:
  python scripts/set_server_env_vps.py --from-env GOOGLE_WEB_CLIENT_ID --from-env GOOGLE_WEB_CLIENT_SECRET --restart
"""

from __future__ import annotations

import argparse
import json
import os
import sys

import paramiko  # type: ignore

SERVER_DIR = "/home/exmine/fishflow-server"
ENV_PATH = f"{SERVER_DIR}/.env"


def mask(value: str) -> str:
    if len(value) <= 8:
        return "***"
    return f"{value[:6]}...{value[-4:]}"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--from-env",
        action="append",
        required=True,
        metavar="KEY",
        help="set KEY in the remote .env, value read from local env KEY",
    )
    parser.add_argument(
        "--restart",
        action="store_true",
        help="docker compose up -d afterwards so the container picks up the new env",
    )
    args = parser.parse_args()

    host = os.environ["FISHFLOW_VPS_HOST"]
    user = os.environ["FISHFLOW_VPS_USER"]
    password = os.environ["FISHFLOW_VPS_PASSWORD"]

    updates: list[tuple[str, str]] = []
    for key in args.from_env:
        value = os.environ.get(key, "")
        if not value:
            print(f"ERROR: local env {key} is not set — refusing to write an empty value", file=sys.stderr)
            return 1
        updates.append((key, value))

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(host, username=user, password=password, timeout=30, look_for_keys=False, allow_agent=False)
    try:
        sftp = ssh.open_sftp()
        with sftp.open(ENV_PATH, "r") as f:
            lines = f.read().decode("utf-8", "replace").splitlines()

        existing: dict[str, int] = {}
        for i, line in enumerate(lines):
            stripped = line.strip()
            if stripped and not stripped.startswith("#") and "=" in stripped:
                existing[stripped.split("=", 1)[0].strip()] = i

        for key, value in updates:
            entry = f"{key}={value}"
            if key in existing:
                lines[existing[key]] = entry
                print(f"updated {key} = {mask(value)} (existing line)")
            else:
                lines.append(entry)
                print(f"appended {key} = {mask(value)}")

        with sftp.open(ENV_PATH, "w") as f:
            f.write("\n".join(lines) + "\n")
        print(f".env written ({len(lines)} lines, permissions preserved)")
        sftp.close()

        if args.restart:
            _, stdout, stderr = ssh.exec_command(
                f"cd {SERVER_DIR} && docker compose up -d 2>&1", timeout=300
            )
            out = stdout.read().decode("utf-8", "replace").strip()
            code = stdout.channel.recv_exit_status()
            if code != 0:
                print(f"compose restart failed: {out[-600:]}", file=sys.stderr)
                return 1
            print(f"compose up -d OK: {out[-300:]}")

        # Confirm the keys are present without printing values
        cmd = (
            "grep -cE '^(GOOGLE_WEB_CLIENT_ID|GOOGLE_WEB_CLIENT_SECRET)=' "
            + json.dumps(ENV_PATH)
        )
        _, stdout, _ = ssh.exec_command(cmd, timeout=30)
        count = stdout.read().decode().strip()
        print(f"web oauth keys present in remote .env: {count}/2")
        return 0 if count == "2" else 1
    finally:
        ssh.close()


if __name__ == "__main__":
    sys.exit(main())
