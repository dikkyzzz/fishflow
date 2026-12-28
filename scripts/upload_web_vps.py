"""Upload updated website HTML files to the production web VPS.

Reads host/user/password from env (FISHFLOW_VPS_HOST / FISHFLOW_VPS_USER /
FISHFLOW_VPS_PASSWORD). Only touches /home/exmine/fishflow-web/html/*.
"""

from __future__ import annotations

import os
import sys

import paramiko  # type: ignore

FILES = [
    (r"website\index.html", "/home/exmine/fishflow-web/html/index.html"),
    (r"website\join.html", "/home/exmine/fishflow-web/html/join.html"),
]


def main() -> int:
    host = os.environ["FISHFLOW_VPS_HOST"]
    user = os.environ["FISHFLOW_VPS_USER"]
    password = os.environ["FISHFLOW_VPS_PASSWORD"]

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(host, username=user, password=password, timeout=30)
    try:
        sftp = ssh.open_sftp()
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        for local_rel, remote in FILES:
            local = os.path.join(here, local_rel)
            sftp.put(local, remote)
            print(f"uploaded {local_rel} -> {remote}")
        sftp.close()
        # Sanity check: the live site must serve v1.4.2 links now.
        _, stdout, _ = ssh.exec_command("curl -s http://127.0.0.1:8088/ | grep -o 'v1\\.4\\.2' | head -1")
        body = stdout.read().decode().strip()
        print(f"live check: first v1.4.2 occurrence on / -> {body!r}")
        _, stdout, _ = ssh.exec_command("curl -s http://127.0.0.1:8088/join | grep -o 'v1\\.4\\.2' | head -1")
        body = stdout.read().decode().strip()
        print(f"live check: first v1.4.2 occurrence on /join -> {body!r}")
    finally:
        ssh.close()
    print("WEB UPLOAD OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
