#!/usr/bin/env python3
"""Stages Omni Browser UI assets from app/src into brave/components/omni_shell/resources/staged."""

from __future__ import annotations

import pathlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
RENDERER_DIR = ROOT / "app" / "src" / "renderer"
SRC_DIR = ROOT / "app" / "src"
STAGED_DIR = ROOT / "src" / "brave" / "components" / "omni_shell" / "resources" / "staged"

BRIDGE_TAG = '<script src="/chrome_omni_bridge.js"></script>'
BANG_TAG = '<script src="/bang_router.js"></script>'

HTML_FILES = [
    "index.html",
    "omni_start.html",
    "omni_private.html",
    "omni_workspace.html",
    "omni_player.html",
    "credential_bubble.html",
]

ASSET_FILES = [
    "app.js",
    "styles.css",
    "spatial_shell.css",
    "omni_player.js",
    "omni_player.css",
]


def patch_html(html: str, filename: str) -> str:
    # Ensure WebUI CSP meta (if any) also permits Chromium chrome:// subresources.
    html = re.sub(
        r'(<meta\s+http-equiv=["\']Content-Security-Policy["\']\s+content=["\'])([^"\']+)(["\'])',
        lambda m: (
            m.group(1)
            + m.group(2)
            .replace(
                "default-src 'none'",
                "default-src 'self'",
            )
            .replace(
                "default-src 'self'",
                "default-src 'self' chrome://resources chrome://theme chrome://favicon2 chrome://favicon",
            )
            .replace(
                "script-src 'unsafe-inline'",
                "script-src 'self' 'unsafe-inline'",
            )
            .replace(
                "img-src 'self'",
                "img-src 'self' chrome://resources chrome://theme chrome://favicon2 chrome://favicon",
            )
            + m.group(3)
        ),
        html,
        flags=re.IGNORECASE,
    )

    if filename in ("omni_private.html", "omni_workspace.html") and "data-shell-layer" not in html and "</head>" in html:
        layer_script = (
            "<script>if (new URLSearchParams(window.location.search).get('shellLayer') === 'top') "
            "{ document.documentElement.dataset.shellLayer = 'top'; }</script>"
        )
        html = html.replace("</head>", f"  {layer_script}\n</head>", 1)

    scripts = BRIDGE_TAG
    if filename in ("index.html", "omni_start.html", "omni_private.html", "omni_workspace.html"):
        scripts = f"{BANG_TAG}\n  {BRIDGE_TAG}"

    if BRIDGE_TAG not in html:
        if filename in ("omni_private.html", "omni_workspace.html") and "</head>" in html:
            html = html.replace("</head>", f"  {scripts}\n</head>", 1)
        elif "<script" in html:
            html = html.replace("<script", f"{scripts}\n  <script", 1)
        elif "</head>" in html:
            html = html.replace("</head>", f"  {scripts}\n</head>", 1)
        else:
            html = scripts + "\n" + html

    if filename == "index.html":
        # Fix relative CSS & script paths for WebUI root (and strip duplicate inline fallback)
        html = (
            html.replace('href="styles.css"', 'href="/styles.css"')
            .replace('src="../split_layout_engine.js"', 'src="/split_layout_engine.js"')
            .replace('src="app.js"', 'src="/app.js"')
        )
    elif filename in ("omni_private.html", "omni_workspace.html"):
        html = html.replace('href="./spatial_shell.css"', 'href="/spatial_shell.css"')
    elif filename == "omni_player.html":
        html = html.replace('href="omni_player.css"', 'href="/omni_player.css"').replace(
            'src="omni_player.js"', 'src="/omni_player.js"'
        )
    return html


def wrap_commonjs(source: str, global_name: str) -> str:
    # Strip Electron-only require() lines safely while keeping pure JS exports runnable in Chromium WebUI.
    lines = []
    for line in source.splitlines():
        if re.match(r"^\s*(?:const|let|var)\s+.*=\s*require\(['\"]electron['\"]\)", line):
            continue
        lines.append(line)
    body = "\n".join(lines)
    return (
        f"(function(globalScope) {{\n"
        f"  const module = {{ exports: {{}} }};\n"
        f"  const exports = module.exports;\n"
        f"{body}\n"
        f"  globalScope.{global_name} = module.exports;\n"
        f"}})(typeof globalThis !== 'undefined' ? globalThis : window);\n"
    )


def main() -> int:
    STAGED_DIR.mkdir(parents=True, exist_ok=True)
    for html_name in HTML_FILES:
        src = RENDERER_DIR / html_name
        dst = STAGED_DIR / html_name
        dst.write_text(patch_html(src.read_text(encoding="utf-8"), html_name), encoding="utf-8")

    for asset_name in ASSET_FILES:
        shutil.copy2(RENDERER_DIR / asset_name, STAGED_DIR / asset_name)

    (STAGED_DIR / "bang_router.js").write_text(
        wrap_commonjs((SRC_DIR / "bang_router.js").read_text(encoding="utf-8"), "__omniBangRouter"),
        encoding="utf-8",
    )
    (STAGED_DIR / "spatial_window_layout.js").write_text(
        wrap_commonjs(
            (SRC_DIR / "spatial_window_layout.js").read_text(encoding="utf-8"),
            "__omniSpatialWindowLayout",
        ),
        encoding="utf-8",
    )
    shutil.copy2(SRC_DIR / "split_layout_engine.js", STAGED_DIR / "split_layout_engine.js")
    print(f"Staged Omni Shell WebUI assets into {STAGED_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
