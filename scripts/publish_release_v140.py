"""Publish the FishFlow v1.4.0 GitHub release (tag + notes + 2 assets).

Token via env: GH_RELEASE_PAT. Usage:
  python scripts/publish_release_v140.py
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request

REPO = "dikkyzzz/fishflow"
TAG = "v1.4.0"
NAME = "FishFlow v1.4.0 - Multi-PIC, Ambil Task & Statistik Tim"
TARGET = "2efc84be8c4baf9953fd0b10851f1645c8f072f8"
ASSETS = [
    ("FishFlow_1.4.0_x64-setup.exe", r"src-tauri\target\release\bundle\nsis\FishFlow_1.4.0_x64-setup.exe", "application/octet-stream"),
    ("fishflow-portable.exe", r"fishflow-portable.exe", "application/octet-stream"),
]
NOTES = r"C:\Users\nayos\AppData\Local\Temp\opencode\release-notes-v140.md"
BYPASS = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def call(url: str, method: str = "GET", data=None, content_type: str = "application/json"):
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {os.environ['GH_RELEASE_PAT']}")
    req.add_header("User-Agent", "fishflow-release")
    req.add_header("Accept", "application/vnd.github+json")
    if content_type:
        req.add_header("Content-Type", content_type)
    return BYPASS.open(req, timeout=120)


def main() -> int:
    with open(NOTES, encoding="utf-8") as f:
        body = f.read()

    # Skip if the release already exists
    try:
        with call(f"https://api.github.com/repos/{REPO}/releases/tags/{TAG}") as resp:
            existing = json.loads(resp.read().decode())
        print(f"Release {TAG} already exists (id {existing['id']}) — updating body instead")
        release_id = existing["id"]
        with call(
            f"https://api.github.com/repos/{REPO}/releases/{release_id}",
            method="PATCH",
            data=json.dumps({"name": NAME, "body": body, "target_commitish": TARGET}).encode(),
        ) as resp:
            json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        payload = json.dumps({"tag_name": TAG, "target_commitish": TARGET, "name": NAME, "body": body}).encode()
        with call(f"https://api.github.com/repos/{REPO}/releases", method="POST", data=payload) as resp:
            release = json.loads(resp.read().decode())
        release_id = release["id"]
        print(f"Created release {TAG} (id {release_id}) targeting {TARGET}")

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    upload_base = f"https://uploads.github.com/repos/{REPO}/releases/{release_id}/assets"
    for asset_name, rel_path, ctype in ASSETS:
        path = os.path.join(here, rel_path)
        with open(path, "rb") as f:
            blob = f.read()
        existing_names = []
        with call(f"https://api.github.com/repos/{REPO}/releases/{release_id}/assets") as resp:
            existing_names = [a["name"] for a in json.loads(resp.read().decode())]
        if asset_name in existing_names:
            print(f"   asset {asset_name} already present — skip")
            continue
        with call(f"{upload_base}?name={asset_name}", method="POST", data=blob, content_type=ctype) as resp:
            asset = json.loads(resp.read().decode())
        print(f"   uploaded {asset['name']} ({asset['size']} bytes) -> {asset['browser_download_url']}")

    print("\nRELEASE PUBLISHED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
