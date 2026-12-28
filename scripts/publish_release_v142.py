"""Publish the FishFlow v1.4.1 + v1.4.2 GitHub releases (tags + notes + assets).

v1.4.1 was never published when it shipped, so this publishes it first
(installer only - its portable build is gone), then v1.4.2 (installer +
portable) which becomes the latest release.

Token via env: GH_RELEASE_PAT. Usage:
  python scripts/publish_release_v142.py
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

REPO = "dikkyzzz/fishflow"
RELEASES = [
    {
        "tag": "v1.4.1",
        "name": "FishFlow v1.4.1 - Perbaikan Peran, Catatan & Badge Chat",
        "target": "9ca6a9b1ba06dbd3ba6ff87328ed2a8df25cd963",
        "notes": r"C:\Users\nayos\AppData\Local\Temp\opencode\release-notes-v141.md",
        "assets": [
            ("FishFlow_1.4.1_x64-setup.exe", r"src-tauri\target\release\bundle\nsis\FishFlow_1.4.1_x64-setup.exe", "application/octet-stream"),
        ],
    },
    {
        "tag": "v1.4.2",
        "name": "FishFlow v1.4.2 - Laporan & Arsip Task Selesai",
        "target": "fb64bd21b9e5e63d5e32e9e277ec2eb8e84b994d",
        "notes": r"C:\Users\nayos\AppData\Local\Temp\opencode\release-notes-v142.md",
        "assets": [
            ("FishFlow_1.4.2_x64-setup.exe", r"src-tauri\target\release\bundle\nsis\FishFlow_1.4.2_x64-setup.exe", "application/octet-stream"),
            ("fishflow-portable.exe", r"fishflow-portable.exe", "application/octet-stream"),
        ],
    },
]
BYPASS = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def call(url: str, method: str = "GET", data=None, content_type: str = "application/json"):
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {os.environ['GH_RELEASE_PAT']}")
    req.add_header("User-Agent", "fishflow-release")
    req.add_header("Accept", "application/vnd.github+json")
    if content_type:
        req.add_header("Content-Type", content_type)
    return BYPASS.open(req, timeout=180)


def publish(rel: dict) -> None:
    tag = rel["tag"]
    with open(rel["notes"], encoding="utf-8") as f:
        body = f.read()

    # Skip the create step if the release already exists; update its body instead.
    try:
        with call(f"https://api.github.com/repos/{REPO}/releases/tags/{tag}") as resp:
            existing = json.loads(resp.read().decode())
        print(f"Release {tag} already exists (id {existing['id']}) — updating body instead")
        release_id = existing["id"]
        with call(
            f"https://api.github.com/repos/{REPO}/releases/{release_id}",
            method="PATCH",
            data=json.dumps({"name": rel["name"], "body": body, "target_commitish": rel["target"]}).encode(),
        ) as resp:
            json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        payload = json.dumps({"tag_name": tag, "target_commitish": rel["target"], "name": rel["name"], "body": body}).encode()
        with call(f"https://api.github.com/repos/{REPO}/releases", method="POST", data=payload) as resp:
            release = json.loads(resp.read().decode())
        release_id = release["id"]
        print(f"Created release {tag} (id {release_id}) targeting {rel['target']}")

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    upload_base = f"https://uploads.github.com/repos/{REPO}/releases/{release_id}/assets"
    for asset_name, rel_path, ctype in rel["assets"]:
        path = os.path.join(here, rel_path)
        with open(path, "rb") as f:
            blob = f.read()
        with call(f"https://api.github.com/repos/{REPO}/releases/{release_id}/assets") as resp:
            existing_names = [a["name"] for a in json.loads(resp.read().decode())]
        if asset_name in existing_names:
            print(f"   asset {asset_name} already present — skip")
            continue
        with call(f"{upload_base}?name={asset_name}", method="POST", data=blob, content_type=ctype) as resp:
            asset = json.loads(resp.read().decode())
        print(f"   uploaded {asset['name']} ({asset['size']} bytes) -> {asset['browser_download_url']}")


def main() -> int:
    for rel in RELEASES:
        publish(rel)
    # Make sure the newest release is the one GitHub surfaces as "Latest".
    latest_tag = RELEASES[-1]["tag"]
    with call(f"https://api.github.com/repos/{REPO}/releases/tags/{latest_tag}") as resp:
        latest = json.loads(resp.read().decode())
    with call(
        f"https://api.github.com/repos/{REPO}/releases/{latest['id']}",
        method="PATCH",
        data=json.dumps({"make_latest": "true"}).encode(),
    ) as resp:
        json.loads(resp.read().decode())
    print(f"Marked {latest_tag} as the latest release")

    print("\nRELEASES PUBLISHED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
