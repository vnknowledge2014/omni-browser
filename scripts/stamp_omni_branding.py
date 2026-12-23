#!/usr/bin/env python3
"""Stamp Omni Browser vector icons, PNG logos, WebUI SVGs, and macOS .icns into brave-core."""

import glob
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

RE_ARC_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MASTER_PNG = os.path.join(RE_ARC_ROOT, "app", "assets", "omni-icon-master.png")
MASTER_ICNS = os.path.join(RE_ARC_ROOT, "app", "assets", "OmniBrowser.icns")

OMNI_COLOR_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
  <defs>
    <linearGradient id="omni-g" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#6E6BFF"/>
      <stop offset="55%" stop-color="#5B5BD6"/>
      <stop offset="100%" stop-color="#3F3DB8"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#omni-g)"/>
  <path fill="#FFFFFF" d="M12 5.2L13.75 10.25L18.8 12L13.75 13.75L12 18.8L10.25 13.75L5.2 12L10.25 10.25L12 5.2Z"/>
  <circle cx="12" cy="12" r="1.4" fill="#5B5BD6"/>
</svg>
"""

OMNI_MONO_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
  <path fill-rule="evenodd" clip-rule="evenodd" d="M7.5 2h9A5.5 5.5 0 0 1 22 7.5v9a5.5 5.5 0 0 1-5.5 5.5h-9A5.5 5.5 0 0 1 2 16.5v-9A5.5 5.5 0 0 1 7.5 2Zm4.5 3.4L10.35 10.35 5.4 12l4.95 1.65L12 18.6l1.65-4.95L18.6 12l-4.95-1.65L12 5.4Z"/>
</svg>
"""

def build_vector_icon(dim: int) -> str:
  s = dim / 24.0
  f = lambda v: f"{v * s:.2f}f"
  return f"""// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

CANVAS_DIMENSIONS, {dim},
PATH_COLOR_ARGB, 0xFF, 0x5B, 0x5B, 0xD6,
MOVE_TO, {f(7.5)}, {f(2.0)},
LINE_TO, {f(16.5)}, {f(2.0)},
CUBIC_TO, {f(19.54)}, {f(2.0)}, {f(22.0)}, {f(4.46)}, {f(22.0)}, {f(7.5)},
LINE_TO, {f(22.0)}, {f(16.5)},
CUBIC_TO, {f(22.0)}, {f(19.54)}, {f(19.54)}, {f(22.0)}, {f(16.5)}, {f(22.0)},
LINE_TO, {f(7.5)}, {f(22.0)},
CUBIC_TO, {f(4.46)}, {f(22.0)}, {f(2.0)}, {f(19.54)}, {f(2.0)}, {f(16.5)},
LINE_TO, {f(2.0)}, {f(7.5)},
CUBIC_TO, {f(2.0)}, {f(4.46)}, {f(4.46)}, {f(2.0)}, {f(7.5)}, {f(2.0)},
CLOSE,
NEW_PATH,
PATH_COLOR_ARGB, 0xFF, 0xFF, 0xFF, 0xFF,
MOVE_TO, {f(12.0)}, {f(5.4)},
LINE_TO, {f(13.65)}, {f(10.35)},
LINE_TO, {f(18.6)}, {f(12.0)},
LINE_TO, {f(13.65)}, {f(13.65)},
LINE_TO, {f(12.0)}, {f(18.6)},
LINE_TO, {f(10.35)}, {f(13.65)},
LINE_TO, {f(5.4)}, {f(12.0)},
LINE_TO, {f(10.35)}, {f(10.35)},
CLOSE,
"""


def read_png_rgba(path: str):
  with open(path, "rb") as f:
    raw = f.read()
  if raw[:8] != b"\x89PNG\r\n\x1a\n":
    raise ValueError(f"Not a PNG: {path}")
  pos = 8
  w = h = ctype = depth = 0
  idats = []
  plte = b""
  trns = b""
  while pos < len(raw):
    length = struct.unpack(">I", raw[pos : pos + 4])[0]
    ctype_chunk = raw[pos + 4 : pos + 8]
    data = raw[pos + 8 : pos + 8 + length]
    if ctype_chunk == b"IHDR":
      w, h, depth, ctype = struct.unpack(">IIBB", data[:10])
    elif ctype_chunk == b"IDAT":
      idats.append(data)
    elif ctype_chunk == b"PLTE":
      plte = data
    elif ctype_chunk == b"tRNS":
      trns = data
    elif ctype_chunk == b"IEND":
      break
    pos += 12 + length

  if depth != 8:
    return w, h, None
  bpp = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(ctype)
  if not bpp:
    return w, h, None
  inflated = zlib.decompress(b"".join(idats))
  stride = w * bpp + 1
  recon = bytearray(h * w * bpp)
  for y in range(h):
    ftype = inflated[y * stride]
    row_in = inflated[y * stride + 1 : y * stride + 1 + w * bpp]
    row_off = y * w * bpp
    for x in range(w * bpp):
      val = row_in[x]
      a = recon[row_off + x - bpp] if x >= bpp else 0
      b = recon[row_off - w * bpp + x] if y > 0 else 0
      c = recon[row_off - w * bpp + x - bpp] if (x >= bpp and y > 0) else 0
      if ftype == 1:
        val = (val + a) & 255
      elif ftype == 2:
        val = (val + b) & 255
      elif ftype == 3:
        val = (val + ((a + b) >> 1)) & 255
      elif ftype == 4:
        p = a + b - c
        pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
        pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
        val = (val + pr) & 255
      recon[row_off + x] = val

  if ctype == 6:
    return w, h, bytes(recon)
  rgba = bytearray(w * h * 4)
  for i in range(w * h):
    if ctype == 2:
      rgba[i * 4 : i * 4 + 4] = bytes([recon[i * 3], recon[i * 3 + 1], recon[i * 3 + 2], 255])
    elif ctype == 3:
      idx = recon[i]
      r, g, b = plte[idx * 3 : idx * 3 + 3] if (idx * 3 + 2) < len(plte) else (0, 0, 0)
      a = trns[idx] if idx < len(trns) else 255
      rgba[i * 4 : i * 4 + 4] = bytes([r, g, b, a])
    elif ctype == 4:
      v, a = recon[i * 2], recon[i * 2 + 1]
      rgba[i * 4 : i * 4 + 4] = bytes([v, v, v, a])
    elif ctype == 0:
      v = recon[i]
      rgba[i * 4 : i * 4 + 4] = bytes([v, v, v, 255])
  return w, h, bytes(rgba)


def write_png_rgba(path: str, w: int, h: int, rgba: bytes) -> None:
  def chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

  raw = bytearray()
  stride = w * 4
  for y in range(h):
    raw.append(0)
    raw.extend(rgba[y * stride : (y + 1) * stride])
  ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
  png = (
      b"\x89PNG\r\n\x1a\n"
      + chunk(b"IHDR", ihdr)
      + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
      + chunk(b"IEND", b"")
  )
  with open(path, "wb") as f:
    f.write(png)


def png_dims(path: str):
  with open(path, "rb") as f:
    hdr = f.read(24)
  if len(hdr) >= 24 and hdr[:8] == b"\x89PNG\r\n\x1a\n":
    return struct.unpack(">II", hdr[16:24])
  return None


def main():
  if len(sys.argv) < 2:
    print("Usage: stamp_omni_branding.py <brave_src_dir>", file=sys.stderr)
    sys.exit(2)
  brave_dir = os.path.abspath(sys.argv[1])
  if not os.path.isdir(brave_dir):
    print(f"ERROR: Not a directory: {brave_dir}", file=sys.stderr)
    sys.exit(1)

  # 1. Replace Skia .icon files
  icon_targets = {
      os.path.join(brave_dir, "components/vector_icons/brave/product.icon"): 24,
      os.path.join(brave_dir, "components/vector_icons/brave/product_refresh.icon"): 24,
      os.path.join(brave_dir, "components/omnibox/browser/vector_icons/brave/product.icon"): 32,
      os.path.join(brave_dir, "components/omnibox/browser/vector_icons/brave/product_chrome_refresh.icon"): 32,
  }
  for p, dim in icon_targets.items():
    if os.path.exists(p):
      with open(p, "w", encoding="utf-8") as f:
        f.write(build_vector_icon(dim))

  # 2. Replace macOS .icns & remove Assets.car in brave/app/theme
  if os.path.isfile(MASTER_ICNS):
    for p in glob.glob(os.path.join(brave_dir, "app/theme/**/app.icns"), recursive=True):
      shutil.copy2(MASTER_ICNS, p)
    for p in glob.glob(os.path.join(brave_dir, "app/theme/**/Assets.car"), recursive=True):
      os.remove(p)

  # 3. Replace WebUI & Leo SVGs
  color_svgs = [
      os.path.join(brave_dir, "app/theme/brave/product_logo.svg"),
      os.path.join(brave_dir, "app/theme/brave/product_logo_animation.svg"),
  ]
  leo_dir = os.path.join(brave_dir, "node_modules/@brave/leo/icons")
  if os.path.isdir(leo_dir):
    for name in (
        "brave-icon-beta-color.svg",
        "brave-icon-dev-color.svg",
        "brave-icon-nightly-color.svg",
        "brave-icon-release-color.svg",
        "brave-origin-beta-color.svg",
        "brave-origin-dev-color.svg",
        "brave-origin-nightly-color.svg",
        "brave-origin-release-color.svg",
        "brave-search-big-color.svg",
        "product-brave-leo.svg",
        "product-brave-news.svg",
        "product-brave-talk.svg",
        "product-brave-wallet.svg",
    ):
      color_svgs.append(os.path.join(leo_dir, name))
    for name in (
        "brave-icon-monochrome.svg",
        "brave-icon-only-face.svg",
        "brave-icon-only-face-disabled.svg",
        "brave-icon-outline.svg",
        "brave-icon-search.svg",
        "brave-icon-search-color.svg",
    ):
      p = os.path.join(leo_dir, name)
      if os.path.exists(p):
        with open(p, "w", encoding="utf-8") as f:
          f.write(OMNI_MONO_SVG if "color" not in name else OMNI_COLOR_SVG)

  for p in color_svgs:
    if os.path.exists(p):
      with open(p, "w", encoding="utf-8") as f:
        f.write(OMNI_COLOR_SVG)

  # 4. Replace PNG brand logos preserving exact WxH pixel geometry
  if os.path.isfile(MASTER_PNG):
    tmp_dir = tempfile.mkdtemp(prefix="omni_stamp_")
    scaled_cache = {}
    try:
      def get_square_rgba(sz: int) -> bytes:
        if sz in scaled_cache:
          return scaled_cache[sz]
        out_png = os.path.join(tmp_dir, f"sq_{sz}.png")
        subprocess.run(
            ["sips", "-z", str(sz), str(sz), MASTER_PNG, "--out", out_png],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        _, _, rgba = read_png_rgba(out_png)
        scaled_cache[sz] = rgba
        return rgba

      png_count = 0
      for p in sorted(glob.glob(os.path.join(brave_dir, "app/theme/**/*.png"), recursive=True)):
        base = os.path.basename(p)
        if not (
            base.startswith("product_logo")
            or base == "fre_product_logo.png"
            or base == "product_brave_leo.png"
            or base == "favicon_password_manager.png"
            or base == "brave_web_discovery_infobar_icon.png"
            or base == "brave_search_logo_in_search_promotion.png"
            or base == "brave_search_conversion_button_brave_search_icon.png"
        ):
          continue
        dims = png_dims(p)
        if not dims:
          continue
        w, h = dims
        if w <= 0 or h <= 0:
          continue
        if w == h:
          sq = get_square_rgba(w)
          if sq:
            write_png_rgba(p, w, h, sq)
            png_count += 1
        else:
          # Wide banner (e.g. product_logo_name_48.png, product_logo_white.png):
          # center square Omni icon horizontally so aspect distortion never occurs.
          sq_size = min(w, h)
          sq = get_square_rgba(sq_size)
          if sq:
            canvas = bytearray(w * h * 4)
            x_off = (w - sq_size) // 2
            y_off = (h - sq_size) // 2
            for row in range(sq_size):
              src_start = row * sq_size * 4
              dst_start = ((y_off + row) * w + x_off) * 4
              canvas[dst_start : dst_start + sq_size * 4] = sq[src_start : src_start + sq_size * 4]
            write_png_rgba(p, w, h, bytes(canvas))
            png_count += 1
      print(f"[STAMP] Stamped Omni branding cleanly ({png_count} PNGs, {len(icon_targets)} .icon, WebUI SVGs, .icns).")
    finally:
      shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
  main()
