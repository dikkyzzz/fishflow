"""Render FishFlow app icons (PNG sizes + Windows .ico) from assets/logo.svg.

Uses headless Microsoft Edge to rasterize the vector SVG crisply, then Pillow
to downsample with Lanczos resampling and pack a multi-resolution icon.ico.
"""
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "assets" / "logo.svg"
OUT_DIR = ROOT / "src-tauri" / "icons"
OUT_DIR.mkdir(parents=True, exist_ok=True)

EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


def find_edge() -> str:
    for candidate in EDGE_CANDIDATES:
        if Path(candidate).exists():
            return candidate
    raise FileNotFoundError("msedge.exe not found for SVG rasterization")


def render_master(size: int = 1024) -> Image.Image:
    edge = find_edge()
    with tempfile.TemporaryDirectory(prefix="fishflow-icon-") as tmp:
        tmp_path = Path(tmp)
        svg_markup = SVG.read_text(encoding="utf-8")
        html = (
            "<!doctype html><html><head><meta charset='utf-8'>"
            "<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}"
            "svg{display:block;width:100vw;height:100vh;}</style></head>"
            f"<body>{svg_markup}</body></html>"
        )
        html_file = tmp_path / "icon.html"
        html_file.write_text(html, encoding="utf-8")
        png_file = tmp_path / "master.png"
        cmd = [
            edge,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            f"--window-size={size},{size}",
            "--default-background-color=00000000",
            f"--user-data-dir={tmp_path / 'profile'}",
            f"--screenshot={png_file}",
            html_file.as_uri(),
        ]
        subprocess.run(cmd, check=True, capture_output=True, timeout=60)
        img = Image.open(png_file).convert("RGBA")
        if img.size != (size, size):
            img = img.resize((size, size), Image.Resampling.LANCZOS)
        return img


def build_ico(pngs: dict[int, bytes]) -> bytes:
    sizes = sorted(s for s in pngs if s <= 256)
    header = bytearray(struct.pack("<HHH", 0, 1, len(sizes)))
    offset = 6 + 16 * len(sizes)
    entries = bytearray()
    payload = bytearray()
    for sz in sizes:
        data = pngs[sz]
        dim_byte = 0 if sz == 256 else sz
        entries.extend(struct.pack("<BBBBHHII", dim_byte, dim_byte, 0, 0, 1, 32, len(data), offset))
        payload.extend(data)
        offset += len(data)
    return bytes(header + entries + payload)


def main() -> None:
    master = render_master(1024)
    master.save(OUT_DIR / "app-icon-master.png")

    sizes = [16, 32, 48, 64, 128, 256, 512]
    pngs: dict[int, bytes] = {}
    for sz in sizes:
        img = master.resize((sz, sz), Image.Resampling.LANCZOS)
        dest = OUT_DIR / f"{sz}x{sz}.png"
        img.save(dest, format="PNG")
        pngs[sz] = dest.read_bytes()

    # Tauri standard icon names
    shutil.copyfile(OUT_DIR / "256x256.png", OUT_DIR / "128x128@2x.png")
    shutil.copyfile(OUT_DIR / "512x512.png", OUT_DIR / "icon.png")
    (OUT_DIR / "icon.ico").write_bytes(build_ico(pngs))
    print(f"Generated FishFlow icons in {OUT_DIR}")


if __name__ == "__main__":
    main()
