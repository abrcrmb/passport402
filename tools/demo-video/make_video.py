#!/usr/bin/env python3
"""Render the 90-second neo-brutalist Passport 402 demo video.

Frames are drawn with Pillow and piped to ffmpeg (imageio-ffmpeg).
The numbers, hashes and timings on screen are the recorded values from the
2026-12-23 hosted smoke test (see docs/evidence.md). No network calls are made.

Setup:  pip install -r tools/demo-video/requirements.txt
Usage:
  python tools/demo-video/make_video.py all               -> data/video/demo.mp4 (full 90 s video)
  python tools/demo-video/make_video.py still <scene> <t> -> data/video/still_<scene>_<t>.png
  python tools/demo-video/make_video.py scene <n>         -> data/video/seg_<n>.mp4
  python tools/demo-video/make_video.py concat            -> data/video/demo.mp4
Set VIDEO_OUT_DIR to write somewhere other than data/video. Copy the result
to docs/demo.mp4 when it is ready.
"""
import math
import os
import subprocess
import sys

import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H = 1920, 1080
FPS = 30
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.environ.get("VIDEO_OUT_DIR") or os.path.join(ROOT, "data", "video")
FONT_DIR = os.path.expanduser("~/.fonts")

CREAM = (244, 238, 224)
GRID = (231, 223, 206)
INK = (17, 17, 17)
WHITE = (255, 255, 255)
YELLOW = (255, 212, 59)
PINK = (255, 111, 181)
CYAN = (69, 217, 245)
GREEN = (184, 248, 75)
ORANGE = (255, 138, 61)
RED = (255, 77, 77)
GRAY = (110, 104, 94)
TERM_GREEN = (149, 255, 120)
TERM_YELLOW = (255, 220, 90)
TERM_CYAN = (110, 230, 255)
TERM_PINK = (255, 130, 190)
TERM_ORANGE = (255, 160, 90)

FONT_FILES = {
    "bold": "DejaVuSans-Bold.ttf",
    "sans": "LiberationSans-Bold.ttf",
    "sansr": "LiberationSans-Regular.ttf",
    "mono": "DejaVuSansMono.ttf",
    "monob": "DejaVuSansMono-Bold.ttf",
}
_fonts = {}


def font(kind, size):
    key = (kind, int(size))
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(os.path.join(FONT_DIR, FONT_FILES[kind]), int(size))
    return _fonts[key]


def clamp(v, a=0.0, b=1.0):
    return max(a, min(b, v))


def ease_out(p):
    p = clamp(p)
    return 1 - (1 - p) ** 3


def ease_in_out(p):
    p = clamp(p)
    return 0.5 - 0.5 * math.cos(math.pi * p)


def pop(p):
    p = clamp(p)
    c1 = 1.70158
    c3 = c1 + 1
    return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2


def lerp(a, b, p):
    return a + (b - a) * p


def progress(t, start, dur):
    return clamp((t - start) / dur)


def fit(kind, size, text, maxw):
    while size > 10:
        f = font(kind, size)
        if f.getlength(text) <= maxw:
            return f
        size -= 2
    return font(kind, size)


# --------------------------------------------------------------------------- shapes


def box(d, x, y, w, h, fill=WHITE, shadow=10, border=6, radius=0):
    x, y, w, h = int(x), int(y), int(w), int(h)
    if shadow:
        d.rectangle([x + shadow, y + shadow, x + w + shadow, y + h + shadow], fill=INK)
    if radius:
        d.rounded_rectangle([x, y, x + w, y + h], radius=radius, fill=fill, outline=INK, width=border)
    else:
        d.rectangle([x, y, x + w, y + h], fill=fill, outline=INK, width=border)


def text(d, x, y, s, f, fill=INK, anchor="lt", stroke=0, stroke_fill=INK):
    d.text((x, y), s, font=f, fill=fill, anchor=anchor, stroke_width=stroke, stroke_fill=stroke_fill)


def measure_chip(s, kind, size, padx=18, pady=10):
    f = font(kind, size)
    b = f.getbbox(s)
    return b[2] - b[0] + 2 * padx, b[3] - b[1] + 2 * pady, b, f


def chip(d, x, y, s, fill, kind="bold", size=28, padx=18, pady=10, border=4, shadow=6, color=INK, anchor="lt"):
    w, h, b, f = measure_chip(s, kind, size, padx, pady)
    d.rectangle([x + shadow, y + shadow, x + w + shadow, y + h + shadow], fill=INK)
    d.rectangle([x, y, x + w, y + h], fill=fill, outline=INK, width=border)
    d.text((x + padx - b[0], y + pady - b[1]), s, font=f, fill=color)
    return w, h


def chip_centered(d, cx, y, s, fill, kind="bold", size=28, padx=18, pady=10, border=4, shadow=6, color=INK):
    w, h, _, _ = measure_chip(s, kind, size, padx, pady)
    x = int(cx - w / 2)
    chip(d, x, y, s, fill, kind, size, padx, pady, border, shadow, color)
    return x, w, h


_stickers = {}


def sticker_tile(s, fill, kind, size, angle, color, padx, pady, border, shadow):
    key = (s, fill, kind, size, angle, color, padx, pady, border, shadow)
    if key in _stickers:
        return _stickers[key]
    f = font(kind, size)
    b = f.getbbox(s)
    tw, th = b[2] - b[0], b[3] - b[1]
    bw, bh = tw + 2 * padx, th + 2 * pady
    tile = Image.new("RGBA", (bw + shadow + 10, bh + shadow + 10), (0, 0, 0, 0))
    td = ImageDraw.Draw(tile)
    ox, oy = 5, 5
    td.rectangle([ox + shadow, oy + shadow, ox + bw + shadow, oy + bh + shadow], fill=INK + (255,))
    td.rectangle([ox, oy, ox + bw, oy + bh], fill=fill + (255,), outline=INK + (255,), width=border)
    td.text((ox + padx - b[0], oy + pady - b[1]), s, font=f, fill=color + (255,))
    if angle:
        tile = tile.rotate(angle, expand=True, resample=Image.BICUBIC)
    _stickers[key] = tile
    return tile


def sticker(base, cx, cy, s, fill, kind="bold", size=34, angle=-4, color=INK, padx=24, pady=12, border=6, shadow=8, p=1.0):
    if p <= 0:
        return
    tile = sticker_tile(s, fill, kind, size, angle, color, padx, pady, border, shadow)
    if p < 1:
        sc = 0.6 + 0.4 * pop(p)
        tile = tile.resize((max(1, int(tile.width * sc)), max(1, int(tile.height * sc))), Image.BICUBIC)
    base.paste(tile, (int(cx - tile.width / 2), int(cy - tile.height / 2)), tile)


def draw_check(d, x, y, size=34, color=INK):
    d.line([(x + size * 0.2, y + size * 0.52), (x + size * 0.42, y + size * 0.74), (x + size * 0.82, y + size * 0.24)], fill=color, width=max(4, size // 5), joint="curve")


def wrap_text(s, f, maxw):
    words = s.split()
    lines = []
    cur = ""
    for word in words:
        cand = (cur + " " + word).strip()
        if f.getlength(cand) <= maxw or not cur:
            cur = cand
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def wrapped(d, x, y, s, f, maxw, fill=INK, lh=None, anchor="lt"):
    lines = wrap_text(s, f, maxw)
    lh = lh or int(f.size * 1.28)
    for i, line in enumerate(lines):
        d.text((x, y + i * lh), line, font=f, fill=fill, anchor=anchor)
    return len(lines)


# --------------------------------------------------------------------------- background + chrome

BG = Image.new("RGB", (W, H), CREAM)
_bd = ImageDraw.Draw(BG)
for gx in range(0, W, 96):
    _bd.line([(gx, 0), (gx, H)], fill=GRID, width=2)
for gy in range(0, H, 96):
    _bd.line([(0, gy), (W, gy)], fill=GRID, width=2)

DATA = {
    "host": "web-production-809eb8a8.up.railway.app",
    "invoice": "0x604ee77490b5ddd1070086c83699f0e8633589ea5ebda6910521d8e1d5753701",
    "invoice_short": "0x604ee774…d5753701",
    "arb_tx": "0xdc8a5af19bd46db3e3842ff6850915b82f32a66a4b861ba31bbb16a4551ec879",
    "arb_short": "0xdc8a5af1…1ec879",
    "stellar_tx": "98f5dd45d8ad8ceddfae03603967b64a063143937e207c4f062f1636e32218e0",
    "stellar_short": "98f5dd45…32218e0",
    "lz_guid": "0x0069769f2fed90f7a4b236cca927f3d310e0cea219ae26c4fee1ea4462e155d7",
    "seller": "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
    "seller_short": "GD6VVZJ2…SJJ26",
    "router": "0xe2C21C28542aEF3709C57f18D4286b492a42B0AD",
    "settlement": "CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4",
    "agent": "0x449FE2D2c2f40223Ca2F9AF1e181b58D7307bD1c",
    "usdc_arb": "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
}


def draw_chrome(d, scene_idx, elapsed, total, scene):
    # top-left brand badge
    chip(d, 40, 30, "PASSPORT 402", INK, "bold", 30, padx=18, pady=8, border=4, shadow=6, color=YELLOW)
    # scene tag
    tw, _, _, _ = measure_chip(scene["tag"], "bold", 24, padx=16, pady=8)
    chip(d, 40 + 260 + 18, 30, scene["tag"], WHITE, "bold", 24, padx=16, pady=8, border=4, shadow=5)
    # top-right testnet badge
    s = "TESTNET ONLY · TEST USDC"
    tw, th, _, _ = measure_chip(s, "bold", 26, padx=18, pady=8)
    chip(d, W - 40 - tw, 30, s, YELLOW, "bold", 26, padx=18, pady=8, border=4, shadow=6)

    # progress bar
    n = len(SCENES)
    x0, x1, y, h = 40, W - 40, 1030, 18
    gap = 8
    segw = (x1 - x0 - gap * (n - 1)) / n
    for i, sc in enumerate(SCENES):
        sx = x0 + i * (segw + gap)
        d.rectangle([sx, y, sx + segw, y + h], fill=WHITE)
        if i < scene_idx:
            fillw = segw
            col = INK
        elif i == scene_idx:
            fillw = segw * clamp(elapsed / sc["dur"])
            col = sc["color"]
        else:
            fillw = 0
            col = WHITE
        if fillw > 1:
            d.rectangle([sx, y, sx + fillw, y + h], fill=col)
        d.rectangle([sx, y, sx + segw, y + h], outline=INK, width=4)
    # time code
    mins = int(elapsed) // 60
    secs = int(elapsed) % 60
    tmins = int(total) // 60
    tsecs = int(total) % 60
    d.text((W - 40, y - 26), f"{mins}:{secs:02d} / {tmins}:{tsecs:02d}", font=font("monob", 20), fill=INK, anchor="rt")


# --------------------------------------------------------------------------- scene 1: title


def draw_title(img, d, t, dur):
    off = int((1 - ease_out(progress(t, 0, 0.6))) * 90)
    box(d, 90, 150 + off, 1740, 790, WHITE, shadow=18, border=8)

    p = pop(progress(t, 0.15, 0.35))
    if p > 0:
        chip_centered(d, 960, 196 + off, "STELLAR HACKS: FULL ORBIT · 90-SECOND DEMO", YELLOW, "bold", 28, padx=20, pady=10)

    # PASSPORT
    p = ease_out(progress(t, 0.3, 0.45))
    if p > 0:
        y = 270 + off + int((1 - p) * 60)
        f = font("bold", 190)
        d.text((960 + 10, y + 10), "PASSPORT", font=f, fill=PINK, anchor="mt")
        d.text((960, y), "PASSPORT", font=f, fill=INK, anchor="mt")

    # 402 block
    p = pop(progress(t, 0.55, 0.4))
    if p > 0:
        bx, by, bw, bh = 660, 490 + off + int((1 - p) * 50), 600, 210
        d.rectangle([bx + 16, by + 16, bx + bw + 16, by + bh + 16], fill=PINK)
        d.rectangle([bx + 16, by + 16, bx + bw + 16, by + bh + 16], fill=INK)
        d.rectangle([bx, by, bx + bw, by + bh], fill=YELLOW, outline=INK, width=8)
        d.text((960 + 8, by + bh / 2 + 8), "402", font=font("bold", 195), fill=INK, anchor="mm")
        d.text((960 - 8, by + bh / 2 - 8), "402", font=font("bold", 195), fill=INK, anchor="mm")

    p = ease_out(progress(t, 0.75, 0.4))
    if p > 0:
        y = 735 + off + int((1 - p) * 30)
        d.text((960, y), "Pay for a Stellar API with one HTTP 402.", font=font("bold", 46), fill=INK, anchor="mt")

    # chain chips
    p = progress(t, 0.95, 0.5)
    if p > 0:
        labels = [("ARBITRUM SEPOLIA", CYAN), ("LAYERZERO", WHITE), ("STELLAR TESTNET", PINK)]
        widths = [measure_chip(s, "bold", 28, padx=18, pady=9)[0] for s, _ in labels]
        arrow_w = 56
        total = sum(widths) + 4 * arrow_w
        x = (W - total) / 2
        y = 805 + off
        for i, (s, col) in enumerate(labels):
            w, h, _, _ = measure_chip(s, "bold", 28, padx=18, pady=9)
            chip(d, int(x), int(y), s, col, "bold", 28, padx=18, pady=9)
            x += w
            if i < len(labels) - 1:
                d.text((x + arrow_w / 2, y + h / 2), "→", font=font("bold", 40), fill=INK, anchor="mm")
                x += arrow_w

    p = ease_out(progress(t, 1.2, 0.4))
    if p > 0:
        line = "AI agent pays test USDC · LayerZero settles it · seller checks is_paid() and serves 200"
        d.text((960, 880 + off), line, font=fit("sans", 30, line, 1560), fill=(70, 64, 56), anchor="mt")

    sticker(img, 1625, 595, "NO WALLET NEEDED", CYAN, "bold", 32, angle=5, p=pop(progress(t, 1.45, 0.35)))
    sticker(img, 300, 925, "REAL TXS · REAL FEES", PINK, "bold", 30, angle=-4, p=pop(progress(t, 1.65, 0.35)))


# --------------------------------------------------------------------------- scene 2: hosted flow


def draw_flow(img, d, t, dur):
    # left card
    p = ease_out(progress(t, 0, 0.5))
    lx, ly, lw, lh = 60, 150 + int((1 - p) * 120), 680, 800
    box(d, lx, ly, lw, lh, WHITE, shadow=14, border=8)
    d.rectangle([lx, ly, lx + lw, ly + 72], fill=INK, outline=INK, width=8)
    d.text((lx + 28, ly + 36), "HOSTED DEMO · NO WALLET", font=font("monob", 28), fill=YELLOW, anchor="lm")

    chip(d, lx + 32, ly + 108, "OPEN THIS URL", YELLOW, "bold", 26, padx=14, pady=8)
    box(d, lx + 32, ly + 172, lw - 64, 150, WHITE, shadow=8, border=6)
    d.text((lx + 56, ly + 198), "web-production-809eb8a8", font=font("monob", 38), fill=INK, anchor="lt")
    d.text((lx + 56, ly + 252), ".up.railway.app", font=font("monob", 38), fill=INK, anchor="lt")

    rows = [
        "Open the dashboard in any browser.",
        "Click “Run paid request →”.",
        "Watch the pipeline and 3 explorer links.",
        "The server demo agent pays 0.25 test USDC.",
    ]
    for i, s in enumerate(rows):
        rp = ease_out(progress(t, 0.45 + i * 0.28, 0.35))
        if rp <= 0:
            continue
        y = ly + 372 + i * 80 + int((1 - rp) * 24)
        d.rectangle([lx + 36, y, lx + 66, y + 30], fill=GREEN, outline=INK, width=4)
        draw_check(d, lx + 36, y, 30)
        wrapped(d, lx + 84, y - 2, s, font("sans", 30), lw - 124, lh=36)

    sticker(img, lx + 340, ly + 728, "TRY IT YOURSELF", GREEN, "bold", 34, angle=-4, p=pop(progress(t, 1.5, 0.35)))

    # right flow steps
    steps = [
        (YELLOW, "402 challenged", "GET /api/premium/asset-report → PAYMENT-REQUIRED header · scheme \"passport\" · 0.25 USDC"),
        (CYAN, "paid on Arbitrum", "PassportRouter.pay(invoiceId, stellarSeller, amount6) on Arbitrum Sepolia"),
        (WHITE, "LayerZero message", "Fixed 62-byte (+ seller) payload · EIDs 40231 → 40600 · fee from the router ETH float"),
        (PINK, "settled on Stellar", "PassportSettlement checks peer, cap and seller · pays 0.25 USDC to the seller from the vault"),
        (GREEN, "200 OK served", "Seller reads is_paid(invoiceId) and get_payment(invoiceId) from Stellar before it serves"),
    ]
    sx, sw, sh, gap = 800, 1060, 146, 18
    y = 150
    for i, (col, title, desc) in enumerate(steps):
        sp = pop(progress(t, 0.25 + i * 0.38, 0.42))
        if sp > 0:
            x = sx + int((1 - clamp(sp)) * 140)
            box(d, x, y, sw, sh, col, shadow=10, border=6)
            d.rectangle([x + 20, y + 36, x + 94, y + 110], fill=INK, outline=INK, width=4)
            d.text((x + 57, y + 73), str(i + 1), font=font("bold", 44), fill=YELLOW, anchor="mm")
            d.text((x + 122, y + 24), title, font=font("bold", 38), fill=INK, anchor="lt")
            wrapped(d, x + 122, y + 80, desc, font("sans", 26), sw - 160, fill=INK, lh=34)
        y += sh + gap

    cap = "Testnet only · test USDC · not audited · not mainnet ready"
    d.text((W / 2, 990), cap, font=font("bold", 24), fill=(80, 74, 64), anchor="mt")


# --------------------------------------------------------------------------- scene 3: dashboard run


def draw_dashboard(img, d, t, dur):
    p = ease_out(progress(t, 0, 0.5))
    bx, by, bw, bh = 60, 130 + int((1 - p) * 60), 1800, 840
    box(d, bx, by, bw, bh, WHITE, shadow=16, border=8)
    # browser header
    d.rectangle([bx, by, bx + bw, by + 62], fill=INK, outline=INK, width=8)
    for i, col in enumerate([PINK, YELLOW, GREEN]):
        d.rectangle([bx + 22 + i * 34, by + 19, bx + 46 + i * 34, by + 43], fill=col, outline=WHITE, width=3)
    d.text((bx + 140, by + 31), DATA["host"] + "/dashboard", font=font("monob", 26), fill=YELLOW, anchor="lm")
    chip(d, bx + bw - 258, by + 12, "HOSTED", GREEN, "bold", 22, padx=14, pady=6, shadow=4)

    # health cards
    health = [
        ("ROUTER ETH FLOAT", "0.101 ETH", YELLOW),
        ("SETTLEMENT VAULT", "10 USDC", CYAN),
        ("DEMO AGENT", "14.75 USDC", PINK),
        ("PEERS", "LINKED", GREEN),
    ]
    hx, hy, hw, hh, hgap = 95, 215, 412, 122, 19
    for i, (label, value, col) in enumerate(health):
        hp = pop(progress(t, 0.15 + i * 0.12, 0.35))
        if hp <= 0:
            continue
        x = hx + i * (hw + hgap)
        y = hy + int((1 - clamp(hp)) * 30)
        box(d, x, y, hw, hh, WHITE, shadow=8, border=6)
        d.rectangle([x + 16, y + 14, x + 28, y + hh - 14], fill=col, outline=INK, width=3)
        d.text((x + 42, y + 14), label, font=font("monob", 19), fill=GRAY, anchor="lt")
        d.text((x + 42, y + 46), value, font=font("bold", 40), fill=INK, anchor="lt")
        chip(d, x + hw - 78, y + 12, "OK", GREEN, "bold", 18, padx=9, pady=4, shadow=3, border=3)

    t_click = 2.4
    t_cut0 = 9.5
    t_cut1 = 10.1
    running = t_click <= t < t_cut0
    after = t >= t_cut1

    # left run panel
    lx, ly, lw, lh = 95, 365, 860, 450
    box(d, lx, ly, lw, lh, WHITE, shadow=10, border=6)
    d.rectangle([lx, ly, lx + lw, ly + 54], fill=INK, outline=INK, width=6)
    d.text((lx + 20, ly + 27), "DEMO RUN · 402 → PAY → 202 → 200", font=font("monob", 22), fill=YELLOW, anchor="lm")
    d.text((lx + lw - 20, ly + 27), "0.25 USDC", font=font("monob", 22), fill=PINK, anchor="rm")
    wrapped(d, lx + 28, ly + 80, "This sends a real testnet payment through GET /api/premium/asset-report and returns a live Stellar asset report. It takes about 30 seconds.", font("sans", 26), lw - 56, lh=34)

    # button
    press = 0
    if t_click <= t < t_click + 0.18:
        press = 6
    btn_x, btn_y, btn_w, btn_h = lx + 28 + press, ly + 208 + press, lw - 56, 126
    if after:
        cd_left = max(1, 20 - int(max(0.0, t - 11.0)))
        bfill, blabel, bcol = YELLOW, f"Cooldown {cd_left} s", INK
    elif running:
        bfill, blabel, bcol = ORANGE, "Running paid call… (≈ 30 s)", INK
    else:
        bfill, blabel, bcol = YELLOW, "Run paid request →", INK
    shadow = 12 - press
    d.rectangle([btn_x + shadow, btn_y + shadow, btn_x + btn_w + shadow, btn_y + btn_h + shadow], fill=INK)
    d.rectangle([btn_x, btn_y, btn_x + btn_w, btn_y + btn_h], fill=bfill, outline=INK, width=8)
    if running:
        # spinner
        cx, cy, r = btn_x + 66, btn_y + btn_h / 2, 26
        start = int((t * 300) % 360)
        d.arc([cx - r, cy - r, cx + r, cy + r], start=start, end=start + 250, fill=INK, width=10)
        d.text((cx + 50, btn_y + btn_h / 2), blabel, font=fit("bold", 42, blabel, btn_w - 150), fill=bcol, anchor="lm")
    else:
        d.text((btn_x + btn_w / 2, btn_y + btn_h / 2), blabel, font=fit("bold", 48, blabel, btn_w - 60), fill=bcol, anchor="mm")

    # cursor moving to the button
    if 1.2 <= t < 3.05:
        cp = ease_in_out(progress(t, 1.2, 1.15))
        tx, ty = lerp(280, btn_x + btn_w - 170, cp), lerp(925, btn_y + 70, cp)
        if t >= t_click:
            tx, ty = btn_x + btn_w - 170, btn_y + 70
        pts = [(0, 0), (0, 40), (11, 30), (19, 48), (27, 44), (19, 26), (33, 26)]
        s = 1.5
        poly = [(tx + px * s, ty + py * s) for px, py in pts]
        d.polygon(poly, fill=WHITE, outline=INK)
        d.line(poly + [poly[0]], fill=INK, width=4)
        if t_click <= t < t_click + 0.5:
            rr = int(20 + (t - t_click) * 150)
            d.ellipse([tx - rr, ty - rr, tx + rr, ty + rr], outline=INK, width=5)

    # hint line under button
    if after:
        d.text((lx + 28, ly + 352), "Done · 26.7 s challenge → 200", font=font("bold", 28), fill=INK, anchor="lt")
        d.text((lx + 28, ly + 394), "gas 0.000007486 ETH · LZ fee 0.00647384 ETH", font=font("monob", 21), fill=GRAY, anchor="lt")
        d.text((lx + 28, ly + 422), "Stellar fee 0.5553 XLM · paid 0.25 test USDC", font=font("monob", 21), fill=GRAY, anchor="lt")
    elif running:
        dots = "." * (1 + int((t * 3) % 4))
        msg = "402 challenged ✓ → paid on Arbitrum ✓ → waiting" + dots
        d.text((lx + 28, ly + 360), msg, font=fit("monob", 25, msg, lw - 56), fill=INK, anchor="lt")
        d.text((lx + 28, ly + 402), "1 run at a time · 20 s cooldown · daily cap 100", font=font("monob", 20), fill=GRAY, anchor="lt")
    else:
        d.text((lx + 28, ly + 360), "server demo agent pays · no wallet needed", font=font("monob", 24), fill=INK, anchor="lt")
        d.text((lx + 28, ly + 402), "1 run at a time · 20 s cooldown · daily cap 100", font=font("monob", 20), fill=GRAY, anchor="lt")

    # right panel
    rx, ry, rw, rh = 990, 365, 840, 450
    if not after:
        box(d, rx, ry, rw, rh, WHITE, shadow=10, border=6)
        d.rectangle([rx, ry, rx + rw, ry + 54], fill=INK, outline=INK, width=6)
        d.text((rx + 20, ry + 27), "PIPELINE", font=font("monob", 24), fill=YELLOW, anchor="lm")
        d.text((rx + rw - 20, ry + 27), "0.25 test USDC", font=font("monob", 22), fill=CYAN, anchor="rm")
        steps = ["402 challenged", "paid on Arbitrum", "message delivered", "settled on Stellar", "200 OK served"]
        if running:
            thresholds = [2.7, 3.6, 5.2, 6.8, 8.4]
        else:
            thresholds = [99] * 5
        for i, s in enumerate(steps):
            done = running and t >= thresholds[i]
            y = ry + 78 + i * 62
            d.rectangle([rx + 26, y, rx + 60, y + 34], fill=GREEN if done else WHITE, outline=INK, width=4)
            if done:
                draw_check(d, rx + 26, y, 34)
            d.text((rx + 78, y + 17), s, font=font("sans", 30), fill=INK, anchor="lm")
            if done:
                chip(d, rx + rw - 112, y - 2, "done", GREEN, "bold", 18, padx=10, pady=4, shadow=3, border=3)
            elif running and i == sum(1 for th in thresholds if t >= th):
                d.text((rx + rw - 30, y + 17), "…", font=font("bold", 34), fill=INK, anchor="rm")
        # progress bar
        pfrac = clamp((t - t_click) / (thresholds[4] - t_click)) if running else 0
        bx0, bx1, pyy = rx + 26, rx + rw - 26, ry + rh - 52
        d.rectangle([bx0, pyy, bx1, pyy + 22], fill=WHITE, outline=INK, width=4)
        if pfrac > 0:
            d.rectangle([bx0 + 3, pyy + 3, bx0 + 3 + (bx1 - bx0 - 6) * pfrac, pyy + 19], fill=CYAN)
        note = "wait for delivery…" if running else "click Run paid request →"
        d.text((rx + rw / 2, pyy - 18), note, font=font("monob", 20), fill=GRAY, anchor="mb")
    else:
        rp = pop(progress(t, t_cut1, 0.4))
        oy = int((1 - clamp(rp)) * 30)
        box(d, rx, ry + oy, rw, rh, WHITE, shadow=12, border=8)
        d.rectangle([rx, ry + oy, rx + rw, ry + oy + 78], fill=GREEN, outline=INK, width=8)
        d.text((rx + 30, ry + oy + 39), "PAID AND SERVED", font=font("bold", 42), fill=INK, anchor="lm")
        draw_check(d, rx + rw - 76, ry + oy + 22, 34)

        chip(d, rx + 500, ry + oy + 16, "26.7 s", ORANGE, "bold", 28, padx=14, pady=8, shadow=5)

        chips = [
            ("402 challenged", YELLOW),
            ("paid on Arbitrum", CYAN),
            ("settled on Stellar", PINK),
            ("200 OK", GREEN),
        ]
        positions = [(rx + 30, ry + oy + 110), (rx + 430, ry + oy + 110), (rx + 30, ry + oy + 182), (rx + 430, ry + oy + 182)]
        for i, ((s, col), (cxp, cyp)) in enumerate(zip(chips, positions)):
            cp = pop(progress(t, t_cut1 + 0.1 + i * 0.14, 0.3))
            if cp > 0:
                w, h, _, _ = measure_chip(s + " ✓", "bold", 30, padx=16, pady=10)
                dx = int((1 - clamp(cp)) * 26)
                chip(d, cxp + dx, cyp, s + " ✓", col, "bold", 30, padx=16, pady=10, shadow=6)

        d.text((rx + 30, ry + oy + 268), f"Invoice: {DATA['invoice_short']}   Arb tx: {DATA['arb_short']}", font=font("monob", 21), fill=GRAY, anchor="lt")

        links = [("Arbiscan ↗", WHITE), ("LayerZero Scan ↗", WHITE), ("Receipt →", YELLOW)]
        x = rx + 30
        for i, (s, col) in enumerate(links):
            lp = pop(progress(t, t_cut1 + 0.7 + i * 0.16, 0.3))
            if lp > 0:
                w, h, _, _ = measure_chip(s, "bold", 24, padx=12, pady=8)
                yy = ry + oy + 326 + int((1 - clamp(lp)) * 20)
                chip(d, int(x), yy, s, col, "bold", 24, padx=12, pady=8, shadow=5)
                x += w + 22

    # cut wipe
    if t_cut0 <= t < t_cut1:
        cp = ease_in_out((t - t_cut0) / (t_cut1 - t_cut0))
        # bars cover the content, sweep left on second half
        xoff = 0 if cp < 0.5 else int(-W * (cp - 0.5) * 2)
        for (col, y0, hh) in [(YELLOW, 100, 290), (INK, 390, 300), (PINK, 690, 300)]:
            d.rectangle([xoff, y0, xoff + W, y0 + hh], fill=col, outline=INK, width=6)
        d.text((xoff + W / 2, 540), "WAIT CUT", font=font("bold", 150), fill=YELLOW, anchor="mm")
        d.text((xoff + W / 2, 660), "REAL RUN WAS 26.7 s", font=font("monob", 44), fill=WHITE, anchor="mm")

    # recent calls strip after the result
    if after:
        rc = ease_out(progress(t, 13.8, 0.45))
        if rc > 0:
            ry0 = 845 + int((1 - rc) * 60)
            box(d, 95, ry0, 1735, 96, WHITE, shadow=8, border=6)
            d.text((117, ry0 + 16), "RECENT CALLS", font=font("monob", 19), fill=GRAY, anchor="lt")
            chip(d, 117, ry0 + 46, "served", GREEN, "bold", 24, padx=12, pady=6, shadow=4)
            d.text((290, ry0 + 56), DATA["invoice_short"], font=font("monob", 26), fill=INK, anchor="lt")
            x = 700
            for s, col in [("Receipt →", YELLOW), ("Arbiscan ↗", WHITE), ("LZ Scan ↗", WHITE)]:
                w, h, _, _ = measure_chip(s, "bold", 24, padx=12, pady=7)
                chip(d, int(x), ry0 + 40, s, col, "bold", 24, padx=12, pady=7, shadow=4)
                x += w + 18
            d.text((1690, ry0 + 58), "3 explorer links", font=font("monob", 20), fill=GRAY, anchor="rm")


# --------------------------------------------------------------------------- scene 4: receipt


def draw_receipt(img, d, t, dur):
    p = ease_out(progress(t, 0, 0.5))
    bx, by, bw, bh = 60, 130 + int((1 - p) * 60), 1800, 840
    box(d, bx, by, bw, bh, WHITE, shadow=16, border=8)
    d.rectangle([bx, by, bx + bw, by + 62], fill=INK, outline=INK, width=8)
    for i, col in enumerate([PINK, YELLOW, GREEN]):
        d.rectangle([bx + 22 + i * 34, by + 19, bx + 46 + i * 34, by + 43], fill=col, outline=WHITE, width=3)
    d.text((bx + 140, by + 31), DATA["host"] + "/receipt/" + DATA["invoice_short"], font=font("monob", 25), fill=YELLOW, anchor="lm")
    chip(d, bx + bw - 252, by + 12, "PUBLIC", GREEN, "bold", 22, padx=14, pady=6, shadow=4)

    # left receipt card
    lp = ease_out(progress(t, 0.15, 0.45))
    lx, ly, lw, lh = 100, 222 + int((1 - lp) * 40), 890, 700
    box(d, lx, ly, lw, lh, WHITE, shadow=10, border=6)
    d.rectangle([lx, ly, lx + lw, ly + 60], fill=INK, outline=INK, width=6)
    d.text((lx + 24, ly + 30), "RECEIPT", font=font("monob", 28), fill=YELLOW, anchor="lm")
    d.text((lx + lw - 24, ly + 30), "status: served", font=font("monob", 24), fill=GREEN, anchor="rm")

    rows = [
        ("RESOURCE", "/api/premium/asset-report"),
        ("AMOUNT", "0.25 USDC · 250000 (6 dp) · 2500000 (7 dp)"),
        ("SELLER", DATA["seller_short"]),
        ("INVOICE", DATA["invoice_short"]),
        ("BASE TX", DATA["arb_short"]),
        ("STELLAR TX", DATA["stellar_short"]),
    ]
    for i, (k, v) in enumerate(rows):
        rp = ease_out(progress(t, 0.45 + i * 0.16, 0.3))
        if rp <= 0:
            continue
        y = ly + 86 + i * 82
        d.text((lx + 28, y), k, font=font("monob", 20), fill=GRAY, anchor="lt")
        d.text((lx + 28, y + 26), v, font=fit("monob", 27, v, lw - 56), fill=INK, anchor="lt")

    # links chips
    lp2 = pop(progress(t, 1.55, 0.35))
    if lp2 > 0:
        x = lx + 28
        for s, col in [("Arbiscan ↗", CYAN), ("LayerZero Scan ↗", PINK), ("Stellar Expert ↗", YELLOW)]:
            w, h, _, _ = measure_chip(s, "bold", 23, padx=13, pady=8)
            chip(d, int(x), ly + lh - 86, s, col, "bold", 23, padx=13, pady=8, shadow=5)
            x += w + 16

    # served stamp
    sp = pop(progress(t, 2.0, 0.35))
    if sp > 0:
        sticker(img, lx + lw - 140, ly + lh - 150, "SERVED", GREEN, "bold", 56, angle=-8, p=sp, padx=20, pady=8, border=8)

    # right JSON card
    rp = ease_out(progress(t, 0.3, 0.45))
    rx, ry, rw, rh = 1020, 222 + int((1 - rp) * 40), 800, 700
    box(d, rx, ry, rw, rh, INK, shadow=10, border=6)
    d.text((rx + 26, ry + 18), "GET /api/passport/receipt/" + DATA["invoice_short"], font=font("monob", 20), fill=YELLOW, anchor="lt")
    json_lines = [
        ("{", WHITE),
        (f'  "invoiceId": "{DATA["invoice_short"]}",', TERM_CYAN),
        ('  "status": "served",', TERM_GREEN),
        ('  "amount6": "250000",', WHITE),
        (f'  "seller": "{DATA["seller_short"]}",', WHITE),
        ('  "resource": "/api/premium/asset-report",', WHITE),
        (f'  "baseTx": "{DATA["arb_short"]}",', WHITE),
        (f'  "stellarTx": "{DATA["stellar_short"]}",', WHITE),
        ('  "links": {', WHITE),
        ('    "base": "sepolia.arbiscan.io/tx/…",', TERM_YELLOW),
        ('    "lzScan": "testnet.layerzeroscan.com/tx/…",', TERM_YELLOW),
        ('    "stellar": "stellar.expert/explorer/testnet/tx/…"', TERM_YELLOW),
        ("  },", WHITE),
        ('  "payload": {', WHITE),
        ('    "asset": "USDC:GBBD47IF…ZLLFLA5",', TERM_CYAN),
        ('    "network": "testnet",', WHITE),
        ('    "source": "horizon-testnet.stellar.org",', WHITE),
        ('    "exists": true', TERM_GREEN),
        ("  }", WHITE),
        ("}", WHITE),
    ]
    for i, (line, col) in enumerate(json_lines):
        shown = t >= 0.75 + i * 0.09
        if shown:
            d.text((rx + 26, ry + 60 + i * 30), line, font=font("monob", 21), fill=col, anchor="lt")


# --------------------------------------------------------------------------- scene 5: explorers


def draw_explorers(img, d, t, dur):
    cards = [
        {
            "title": "ARBISCAN",
            "color": CYAN,
            "chip": "SUCCESS",
            "hash": ["0xdc8a5af19bd46db3e3842ff6850915b8", "2f32a66a4b861ba31bbb16a4551ec879"],
            "rows": ["Arbitrum Sepolia · chain 421614", "Gas fee: 0.000007486 ETH", "Paid: 0.25 USDC"],
            "t0": 0.1,
        },
        {
            "title": "LAYERZERO SCAN",
            "color": PINK,
            "chip": "DELIVERED",
            "hash": ["0x0069769f2fed90f7a4b236cca927f3d3", "10e0cea219ae26c4fee1ea4462e155d7"],
            "rows": ["destination: SUCCEEDED", "Route: EID 40231 → 40600", "Stellar tx: 98f5dd45…32218e0"],
            "t0": 0.35,
        },
        {
            "title": "STELLAR EXPERT",
            "color": YELLOW,
            "chip": "SUCCESSFUL",
            "hash": ["98f5dd45d8ad8ceddfae03603967b64a", "063143937e207c4f062f1636e32218e0"],
            "rows": ["Ledger: 6406959", "Fee: 5,553,968 stroops", "Seller: +0.25 USDC"],
            "t0": 0.6,
        },
    ]
    xs = [60, 680, 1300]
    cw, ch, cy = 560, 770, 150
    for i, c in enumerate(cards):
        p = pop(progress(t, c["t0"], 0.45))
        if p <= 0:
            continue
        x = xs[i]
        y = cy + int((1 - clamp(p)) * 100)
        box(d, x, y, cw, ch, WHITE, shadow=14, border=8)
        d.rectangle([x, y, x + cw, y + 74], fill=INK, outline=INK, width=8)
        d.text((x + 26, y + 37), c["title"], font=font("monob", 30), fill=c["color"], anchor="lm")
        # big status chip
        cp = pop(progress(t, c["t0"] + 0.55, 0.35))
        if cp > 0:
            w, h, _, _ = measure_chip(c["chip"], "bold", 42, padx=22, pady=10)
            chip(d, x + 28, y + 104 + int((1 - clamp(cp)) * 20), c["chip"], GREEN, "bold", 42, padx=22, pady=10, shadow=8, border=6)
        # hash
        hp = ease_out(progress(t, c["t0"] + 0.85, 0.4))
        if hp > 0:
            d.text((x + 28, y + 196), "TX HASH" if i != 1 else "GUID", font=font("monob", 20), fill=GRAY, anchor="lt")
            for j, line in enumerate(c["hash"]):
                d.text((x + 28, y + 226 + j * 32), line, font=font("monob", 24), fill=INK, anchor="lt")
            d.text((x + 28, y + 300), "… (shortened on screen)", font=font("monob", 17), fill=GRAY, anchor="lt")
        # divider
        d.line([(x + 28, y + 348), (x + cw - 28, y + 348)], fill=INK, width=5)
        for j, row in enumerate(c["rows"]):
            rp = ease_out(progress(t, c["t0"] + 1.2 + j * 0.3, 0.35))
            if rp <= 0:
                continue
            yy = y + 378 + j * 88 + int((1 - rp) * 18)
            d.rectangle([x + 28, yy + 8, x + 46, yy + 26], fill=c["color"], outline=INK, width=4)
            d.text((x + 62, yy), row, font=fit("sans", 29, row, cw - 96), fill=INK, anchor="lt")

    # caption
    p = ease_out(progress(t, 2.6, 0.4))
    if p > 0:
        d.text((W / 2, 946 + int((1 - p) * 20)), "All three links are on the receipt · no login · no wallet", font=font("bold", 34), fill=INK, anchor="mt")
    sticker(img, 1640, 810, "VERIFY YOURSELF", CYAN, "bold", 28, angle=-3, p=pop(progress(t, 3.2, 0.35)))


# --------------------------------------------------------------------------- scene 6: CLI


def draw_cli(img, d, t, dur):
    p = ease_out(progress(t, 0, 0.5))
    tx, ty, tw, th = 60, 140 + int((1 - p) * 60), 1370, 820
    box(d, tx, ty, tw, th, INK, shadow=16, border=8)
    d.rectangle([tx, ty, tx + tw, ty + 66], fill=WHITE, outline=INK, width=8)
    for i, col in enumerate([PINK, YELLOW, GREEN]):
        d.rectangle([tx + 22 + i * 34, ty + 21, tx + 46 + i * 34, ty + 45], fill=col, outline=INK, width=3)
    d.text((tx + 150, ty + 33), "passport-fetch — npm run", font=font("monob", 26), fill=INK, anchor="lm")
    chip(d, tx + tw - 176, ty + 13, "SDK CLI", YELLOW, "bold", 22, padx=14, pady=6, shadow=4)

    lines = [
        (0.25, 2.2, "typed", "$ npm run passport-fetch -- \\", TERM_YELLOW),
        (0.25, 2.2, "typed", "  https://web-production-809eb8a8.up.railway.app/api/premium/asset-report", TERM_YELLOW),
        (2.4, 0.25, "type", "Invoice: " + DATA["invoice"], WHITE),
        (3.1, 0.25, "type", "Arbitrum tx: https://sepolia.arbiscan.io/tx/0xdc8a5af1…1ec879", TERM_CYAN),
        (4.0, 0.5, "blink", "Waiting for LayerZero delivery and Stellar settlement...", TERM_ORANGE),
        (6.4, 0.3, "type", "Payment settled. Response:", TERM_GREEN),
        (6.9, 0.05, "type", "{", WHITE),
        (7.0, 0.05, "type", '  "asset": "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",', TERM_CYAN),
        (7.1, 0.05, "type", '  "network": "testnet",', WHITE),
        (7.2, 0.05, "type", '  "source": "horizon-testnet.stellar.org",', WHITE),
        (7.3, 0.05, "type", '  "exists": true', TERM_GREEN),
        (7.4, 0.05, "type", "}", WHITE),
        (9.6, 0.25, "type", "Arbiscan: https://sepolia.arbiscan.io/tx/0xdc8a5af1…", TERM_CYAN),
        (10.1, 0.25, "type", "LayerZero Scan: https://testnet.layerzeroscan.com/tx/0xdc8a5af1…", TERM_CYAN),
        (10.6, 0.25, "type", "Stellar Expert: https://stellar.expert/explorer/testnet/tx/98f5dd45…", TERM_CYAN),
        (11.1, 0.25, "type", "Receipt: https://web-production-809eb8a8.up.railway.app/receipt/…", TERM_CYAN),
    ]
    x0, y0, lh = tx + 30, ty + 96, 41
    last_cursor = None
    for i, (t0, td, mode, s, col) in enumerate(lines):
        y = y0 + i * lh
        if mode == "typed":
            # both command lines type together character by character
            if t < t0:
                continue
            total_chars = sum(len(ls[3]) for ls in lines[:2])
            shown = int(clamp((t - t0) / td) * total_chars)
            first_len = len(lines[0][3])
            if i == 0:
                vis = s[: min(len(s), shown)]
            else:
                vis = s[: max(0, shown - first_len)]
            if vis:
                d.text((x0, y), vis, font=font("monob", 24), fill=col, anchor="lt")
            if shown < total_chars:
                last_cursor = (x0 + font("monob", 24).getlength(vis) + 2, y)
                break
            else:
                last_cursor = None
            continue
        if t < t0:
            break
        vis = s
        if mode == "type":
            frac = clamp((t - t0) / td)
            vis = s[: max(1, int(len(s) * frac))] if frac < 1 else s
        elif mode == "blink":
            pass
        d.text((x0, y), vis, font=font("monob", 24), fill=col, anchor="lt")
        last_cursor = (x0 + font("monob", 24).getlength(vis) + 2, y)
        if mode == "type" and clamp((t - t0) / td) < 1:
            break
    if last_cursor and (int(t * 2.5) % 2 == 0):
        cx, cy = last_cursor
        d.rectangle([cx, cy + 3, cx + 13, cy + 30], fill=TERM_YELLOW)

    # right column
    rp = ease_out(progress(t, 0.4, 0.4))
    if rp > 0:
        rx, ry, rw = 1470, 140 + int((1 - rp) * 40), 390
        box(d, rx, ry, rw, 244, WHITE, shadow=10, border=6)
        d.text((rx + 20, ry + 16), "THE CLIENT", font=font("monob", 24), fill=INK, anchor="lt")
        d.rectangle([rx + 20, ry + 50, rx + rw - 20, ry + 54], fill=INK)
        items = ["402 → pay → 202 → 200", "approve USDC once", "poll every 2 s · up to 120 s", "timeout: exit 1 with receipt URL"]
        for j, s in enumerate(items):
            d.rectangle([rx + 20, ry + 76 + j * 40, rx + 32, ry + 88 + j * 40], fill=PINK, outline=INK, width=3)
            d.text((rx + 46, ry + 68 + j * 40), s, font=fit("sans", 24, s, rw - 70), fill=INK, anchor="lt")

    rp = ease_out(progress(t, 0.7, 0.4))
    if rp > 0:
        rx, ry, rw = 1470, 420 + int((1 - rp) * 40), 390
        box(d, rx, ry, rw, 268, YELLOW, shadow=10, border=6)
        d.text((rx + 20, ry + 16), "WHAT IT SHOWS", font=font("monob", 24), fill=INK, anchor="lt")
        d.line([(rx + 20, ry + 50), (rx + rw - 20, ry + 50)], fill=INK, width=4)
        wrapped(d, rx + 20, ry + 68, "The seller serves only after Stellar is_paid() is true. The proof header is only a hint.", font("sans", 26), rw - 40, lh=34)

    sticker(img, 1665, 765, "ANY AGENT CAN CALL", CYAN, "bold", 27, angle=4, p=pop(progress(t, 1.4, 0.35)))

    if t >= 1.0:
        d.text((1470, 850), "Values from the 2026-12-23", font=font("monob", 19), fill=GRAY, anchor="lt")
        d.text((1470, 880), "hosted smoke test.", font=font("monob", 19), fill=GRAY, anchor="lt")
        d.text((1470, 910), "Hashes shortened on screen.", font=font("monob", 19), fill=GRAY, anchor="lt")


# --------------------------------------------------------------------------- scene 7: duplicate


def draw_duplicate(img, d, t, dur):
    p = ease_out(progress(t, 0, 0.5))
    cx, cy, cw, ch = 60, 150 + int((1 - p) * 60), 1800, 840
    box(d, cx, cy, cw, ch, WHITE, shadow=16, border=8)

    chip(d, cx + 36, cy + 34, "DUPLICATE CHECK · READ-ONLY SIMULATION", PINK, "bold", 26, padx=16, pady=8)
    d.text((cx + 36, cy + 100), "ONE INVOICE = ONE PAYMENT", font=font("bold", 68), fill=INK, anchor="lt")

    # command card
    box(d, cx + 36, cy + 206, cw - 72, 326, INK, shadow=8, border=6)
    cmd = [
        ("$ cast call 0xe2C21C28542aEF3709C57f18D4286b492a42B0AD \\", TERM_YELLOW),
        ('    "pay(bytes32,string,uint64)" \\', WHITE),
        (f"    {DATA['invoice']} \\", TERM_CYAN),
        (f"    {DATA['seller']} 250000 \\", WHITE),
        (f"    --from {DATA['agent']} \\", WHITE),
        ("    --rpc-url https://sepolia-rollup.arbitrum.io/rpc", WHITE),
    ]
    total = sum(len(s) for s, _ in cmd)
    shown = int(clamp((t - 0.2) / 2.6) * total)
    for i, (s, col) in enumerate(cmd):
        if shown <= 0:
            break
        n = min(len(s), shown)
        shown -= len(s)
        d.text((cx + 64, cy + 232 + i * 45), s[:n], font=font("monob", 25), fill=col, anchor="lt")

    # result card
    rp = pop(progress(t, 3.1, 0.4))
    if rp > 0:
        oy = int((1 - clamp(rp)) * 40)
        rx, ry, rw, rh = cx + 36, cy + 556 + oy, cw - 72, 150
        d.rectangle([rx + 12, ry + 12, rx + rw + 12, ry + rh + 12], fill=INK)
        d.rectangle([rx, ry, rx + rw, ry + rh], fill=RED, outline=INK, width=8)
        d.text((rx + 32, ry + 30), "Error: execution reverted: InvoiceUsed()", font=font("monob", 44), fill=INK, anchor="lt")
        d.text((rx + 32, ry + 96), f"used({DATA['invoice_short']}) = true", font=font("monob", 26), fill=INK, anchor="lt")

    # info boxes
    boxes = [
        (0.4, cx + 36, "E2E DUPLICATE CHECK", "A read-only simulation, then used(invoice) = true. No new payment."),
        (0.55, cx + 932, "STELLAR SIDE TOO", "payment[invoiceId] is single-use: a second settle reverts AlreadyPaid."),
    ]
    for delay, bx, title, body in boxes:
        bp = ease_out(progress(t, 4.0 + delay, 0.4))
        if bp <= 0:
            continue
        by = cy + 736 + int((1 - bp) * 20)
        box(d, bx, by, 860, 88, WHITE, shadow=8, border=6)
        d.rectangle([bx + 16, by + 14, bx + 28, by + 74], fill=GREEN, outline=INK, width=3)
        d.text((bx + 42, by + 12), title, font=font("monob", 22), fill=INK, anchor="lt")
        d.text((bx + 42, by + 48), body, font=fit("sans", 23, body, 800), fill=(70, 64, 56), anchor="lt")

    sticker(img, cx + cw - 210, cy + 76, "NO DOUBLE PAY", PINK, "bold", 36, angle=5, p=pop(progress(t, 3.5, 0.35)))


# --------------------------------------------------------------------------- scene 8: end card


def draw_end(img, d, t, dur):
    p = ease_out(progress(t, 0, 0.5))
    cx, cy, cw, ch = 80, 145 + int((1 - p) * 70), 1760, 835
    box(d, cx, cy, cw, ch, WHITE, shadow=18, border=8)

    hp = pop(progress(t, 0.2, 0.4))
    if hp > 0:
        y = cy + 50 + int((1 - clamp(hp)) * 50)
        d.text((cx + cw / 2 + 10, y + 10), "PASSPORT 402", font=font("bold", 168), fill=PINK, anchor="mt")
        d.text((cx + cw / 2, y), "PASSPORT 402", font=font("bold", 168), fill=INK, anchor="mt")

    p = ease_out(progress(t, 0.45, 0.4))
    if p > 0:
        d.text((cx + cw / 2, cy + 290), "Pay for a Stellar API with one HTTP 402.", font=font("bold", 44), fill=INK, anchor="mt")

    # three boxes
    boxes = [
        (YELLOW, "TRY THE DEMO", ["web-production-809eb8a8", ".up.railway.app"]),
        (CYAN, "CODE · MIT LICENSE", ["github.com/abrcrmb/", "passport402"]),
        (PINK, "TRUST MODEL & LIMITS", ["docs/security.md", "no audit · testnet only"]),
    ]
    for i, (col, label, vals) in enumerate(boxes):
        bp = pop(progress(t, 0.7 + i * 0.18, 0.4))
        if bp <= 0:
            continue
        bx = 115 + i * 575
        by = cy + 372 + int((1 - clamp(bp)) * 30)
        box(d, bx, by, 540, 140, col, shadow=10, border=6)
        d.text((bx + 24, by + 18), label, font=font("monob", 22), fill=INK, anchor="lt")
        for j, v in enumerate(vals):
            d.text((bx + 24, by + 60 + j * 34), v, font=fit("monob", 28, v, 490), fill=INK, anchor="lt")

    p = ease_out(progress(t, 1.25, 0.4))
    if p > 0:
        line = "TESTNET ONLY · TEST USDC · NOT AUDITED · NOT MAINNET READY"
        d.text((cx + cw / 2, cy + 548), line, font=fit("bold", 36, line, 1560), fill=INK, anchor="mt")
        sub = "Operator-funded vault and ETH float · owner powers · custom passport scheme"
        d.text((cx + cw / 2, cy + 608), sub, font=fit("sans", 28, sub, 1560), fill=(70, 64, 56), anchor="mt")

    sticker(img, 320, cy + 735, "0.25 test USDC", CYAN, "bold", 34, angle=-4, p=pop(progress(t, 1.55, 0.35)))
    sticker(img, 900, cy + 748, "26.7 s end-to-end", GREEN, "bold", 34, angle=3, p=pop(progress(t, 1.7, 0.35)))
    sticker(img, 1500, cy + 735, "0.00647 ETH LZ fee", ORANGE, "bold", 34, angle=-3, p=pop(progress(t, 1.85, 0.35)))

    p = ease_out(progress(t, 2.0, 0.4))
    if p > 0:
        d.text((cx + cw / 2, cy + 790), "Stellar Hacks: Full Orbit · 2026 · github.com/abrcrmb/passport402", font=font("monob", 21), fill=GRAY, anchor="mt")


SCENES = [
    {"key": "title", "tag": "01 · TITLE", "dur": 6.0, "color": YELLOW, "draw": draw_title},
    {"key": "flow", "tag": "02 · THE FLOW", "dur": 7.0, "color": CYAN, "draw": draw_flow},
    {"key": "dashboard", "tag": "03 · HOSTED DASHBOARD", "dur": 27.0, "color": ORANGE, "draw": draw_dashboard},
    {"key": "receipt", "tag": "04 · RECEIPT", "dur": 7.0, "color": GREEN, "draw": draw_receipt},
    {"key": "explorers", "tag": "05 · EXPLORERS", "dur": 11.0, "color": PINK, "draw": draw_explorers},
    {"key": "cli", "tag": "06 · SDK CLI", "dur": 16.0, "color": CYAN, "draw": draw_cli},
    {"key": "duplicate", "tag": "07 · DUPLICATE CHECK", "dur": 9.0, "color": RED, "draw": draw_duplicate},
    {"key": "end", "tag": "08 · TRY IT", "dur": 7.0, "color": YELLOW, "draw": draw_end},
]
TOTAL = sum(s["dur"] for s in SCENES)


def scene_start(idx):
    return sum(s["dur"] for s in SCENES[:idx])


def render_frame(idx, t):
    sc = SCENES[idx]
    img = BG.copy()
    d = ImageDraw.Draw(img)
    sc["draw"](img, d, t, sc["dur"])
    draw_chrome(d, idx, scene_start(idx) + t, TOTAL, sc)
    return img


def render_still(idx, t):
    img = render_frame(idx, t)
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, f"still_{idx}_{str(t).replace('.', '_')}.png")
    img.save(path)
    print(path)


def render_scene(idx):
    sc = SCENES[idx]
    n = int(round(sc["dur"] * FPS))
    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, f"seg_{idx}.mp4")
    gen = imageio_ffmpeg.write_frames(
        out,
        (W, H),
        pix_fmt_in="rgb24",
        pix_fmt_out="yuv420p",
        fps=FPS,
        codec="libx264",
        macro_block_size=1,
        quality=None,
        output_params=["-crf", "19", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
        ffmpeg_log_level="error",
    )
    gen.send(None)
    for f in range(n):
        t = f / FPS
        img = render_frame(idx, t)
        gen.send(img.tobytes())
        if f % 150 == 0:
            print(f"scene {idx} {sc['key']}: frame {f}/{n}", flush=True)
    gen.close()
    print(f"wrote {out}", flush=True)


def concat():
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    os.makedirs(OUT_DIR, exist_ok=True)
    lst = os.path.join(OUT_DIR, "list.txt")
    with open(lst, "w") as fh:
        for i in range(len(SCENES)):
            fh.write(f"file '{os.path.join(OUT_DIR, f'seg_{i}.mp4')}'\n")
    out = os.path.join(OUT_DIR, "demo.mp4")
    subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", "-movflags", "+faststart", out], check=True)
    print(f"wrote {out}", flush=True)


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "still":
        render_still(int(sys.argv[2]), float(sys.argv[3]))
    elif cmd == "scene":
        render_scene(int(sys.argv[2]))
    elif cmd == "concat":
        concat()
    elif cmd == "all":
        for i in range(len(SCENES)):
            render_scene(i)
        concat()
    else:
        raise SystemExit("unknown command")
