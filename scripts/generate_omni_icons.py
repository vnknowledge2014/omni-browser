#!/usr/bin/env python3
"""Generate unified Omni Browser app icons from app/assets/omni-icon-master.png."""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
MASTER_PATH = ROOT / "app" / "assets" / "omni-icon-master.png"
BG_HEX = (9, 11, 22, 255)  # #090B16

ANDROID_RES = ROOT / "mobile" / "android" / "app" / "src" / "main" / "res"
IOS_APPICON = (
    ROOT
    / "mobile"
    / "ios"
    / "OmniBrowserMobile"
    / "Assets.xcassets"
    / "AppIcon.appiconset"
)
SITE_ICON = ROOT / "site" / "images" / "omni-icon.png"


def trim_alpha(img: Image.Image, threshold: int = 12) -> Image.Image:
    rgba = img.convert("RGBA")
    alpha = rgba.split()[3]
    mask = alpha.point(lambda a: 255 if a > threshold else 0)
    bbox = mask.getbbox()
    return rgba.crop(bbox) if bbox else rgba


def make_square_contain(img: Image.Image, size: int, scale: float = 1.0) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = max(1, int(round(size * scale)))
    w, h = img.size
    ratio = min(inner / w, inner / h)
    nw, nh = max(1, int(round(w * ratio))), max(1, int(round(h * ratio)))
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas.paste(resized, ((size - nw) // 2, (size - nh) // 2), resized)
    return canvas


def extract_inner_ring_artwork(trimmed: Image.Image) -> Image.Image:
    """Extract centered circular prism-star + glass-ring motif cleanly for adaptive icons."""
    w, h = trimmed.size
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    sq = trimmed.crop((left, top, left + side, top + side))

    # Zoom slightly past the outer squircle bevel so only the luminous ring & star appear
    inset = int(round(side * 0.095))
    cropped = sq.crop((inset, inset, side - inset, side - inset))
    cw, ch = cropped.size

    # Soft circular alpha mask around the outer glass ring so no square seam shows
    mask = Image.new("L", (cw * 2, ch * 2), 0)
    draw = ImageDraw.Draw(mask)
    pad = int(cw * 0.04)
    draw.ellipse((pad, pad, cw * 2 - pad, ch * 2 - pad), fill=255)
    mask = mask.resize((cw, ch), Image.Resampling.LANCZOS)

    out = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    out.paste(cropped, (0, 0), mask)
    return out


def main() -> None:
    if not MASTER_PATH.exists():
        raise FileNotFoundError(f"Missing master icon: {MASTER_PATH}")

    master = Image.open(MASTER_PATH).convert("RGBA")
    trimmed = trim_alpha(master)
    inner_ring = extract_inner_ring_artwork(trimmed)

    # 1. Android adaptive foreground (432x432, safe-zone ~66% so circular/squircle masks never clip)
    nodpi_dir = ANDROID_RES / "drawable-nodpi"
    nodpi_dir.mkdir(parents=True, exist_ok=True)
    fg = make_square_contain(inner_ring, 432, scale=0.68)
    fg.save(nodpi_dir / "ic_launcher_foreground.png", "PNG", optimize=True)

    # 2. Android in-app brand mark (Start Page & Tab Switcher)
    brand_mark = make_square_contain(trimmed, 192, scale=1.0)
    brand_mark.save(nodpi_dir / "omni_brand_mark.png", "PNG", optimize=True)

    # 3. Android legacy mipmaps (normal + round)
    densities = {
        "mipmap-mdpi": 48,
        "mipmap-hdpi": 72,
        "mipmap-xhdpi": 96,
        "mipmap-xxhdpi": 144,
        "mipmap-xxxhdpi": 192,
    }
    for folder, px in densities.items():
        d = ANDROID_RES / folder
        d.mkdir(parents=True, exist_ok=True)
        legacy = make_square_contain(trimmed, px, scale=1.0)
        legacy.save(d / "ic_launcher.png", "PNG", optimize=True)

        # Round icon: opaque #090B16 circle with centered prism-star ring
        round_canvas = Image.new("RGBA", (px * 2, px * 2), (0, 0, 0, 0))
        rdraw = ImageDraw.Draw(round_canvas)
        rdraw.ellipse((0, 0, px * 2 - 1, px * 2 - 1), fill=BG_HEX)
        ring_scaled = make_square_contain(inner_ring, px * 2, scale=0.84)
        round_canvas.alpha_composite(ring_scaled)
        round_canvas.resize((px, px), Image.Resampling.LANCZOS).save(
            d / "ic_launcher_round.png", "PNG", optimize=True
        )

    # 4. iOS AppIcon 1024x1024 opaque RGB (no alpha channel allowed by App Store)
    IOS_APPICON.mkdir(parents=True, exist_ok=True)
    ios_bg = Image.new("RGBA", (1024, 1024), BG_HEX)
    ios_fg = make_square_contain(inner_ring, 1024, scale=0.82)
    ios_bg.alpha_composite(ios_fg)
    ios_bg.convert("RGB").save(IOS_APPICON / "AppIcon-1024.png", "PNG", optimize=True)

    # 5. Website 256x256 PNG (apple-touch-icon & header brand-icon)
    SITE_ICON.parent.mkdir(parents=True, exist_ok=True)
    site_png = make_square_contain(trimmed, 256, scale=1.0)
    site_png.save(SITE_ICON, "PNG", optimize=True)

    print("Generated unified Omni Browser icons successfully:")
    print(f"  - {nodpi_dir / 'ic_launcher_foreground.png'}")
    print(f"  - {nodpi_dir / 'omni_brand_mark.png'}")
    print(f"  - {ANDROID_RES}/mipmap-*/ic_launcher{{,_round}}.png")
    print(f"  - {IOS_APPICON / 'AppIcon-1024.png'}")
    print(f"  - {SITE_ICON}")


if __name__ == "__main__":
    main()
