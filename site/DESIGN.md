# Omni Browser — DESIGN.md

## Overview
- Archetype: **The Well-Kept Board** (`dense-tiles`, Newsprint and Brass).
- Audience: developers, privacy users, macOS/iOS power browsers.
- Flat editorial poster grid; zero gradients, glass, or resting shadows.
- Bilingual EN/VI (`<html lang>` toggle), `$0/mo` GitHub Pages.

## Colors
- Light: canvas `#e8e8e3`, surface `#dcdcd6`, ink `#181715`, ink-2 `#52514b`, accent `#685f00`, ok `#1b6e3c`, warn `#8a4f00`.
- Dark: canvas `#181715`, surface `#242320`, ink `#e8e8e3`, ink-2 `#b8b7b0`, accent `#bfb21a`, ok `#4fc982`, warn `#f0b04a`.
- Brass fill `#bfb21a` always pairs with dark ink `#181715` (`8.2:1`).

## Typography
- Display & body: `Albert Sans` (400, 500, 600, `display=swap`).
- Monospace: `JetBrains Mono` strictly inside `<code>`/`<pre>`.
- 5 steps: `13px`, `17px`, `22px`, `clamp(32px,4vw,60px)`, `clamp(48px,6.4vw,96px)`.
- Display tracking `-0.035em`, leading `1.0`. Headings `<= 2` lines.

## Layout
- 12-col CSS Grid on 4px rhythm; `8px` gaps; `12px` margins.
- Sections flip `#e8e8e3` <-> `#181715` without divider lines.
- Breakpoints: `1440px`, `768px`, `390px` (`>= 44px` controls).

## Elevation & Depth
- Pure flat tonal steps only (`#e8e8e3`/`#dcdcd6`, `#181715`/`#242320`).
- Zero resting shadows, zero `1px` borders, zero `backdrop-blur`.

## Shapes
- Single radius: `6px` on tiles, frames, panels, buttons, tabs.
- Buttons: flat filled rectangles (`min-height: 44px`).

## Components
- Departure board rows (`76px` closed -> brass detail open, `4px` gaps).
- Macro `data-ui` tiles (`6x4`, `6x2`, `3x4`, `3x2`) with live split demo.
- Download tabs (`focusgroup` + `aria-selected` + `hidden="until-found"`).
- Exclusive FAQ `<details name="omni-faq">` tiles + `3px` focus ring.

## Motion & Game-Feel
- Signature move: `Shutter image` `clip-path` (`1.1s`) on hero lead.
- Staggered `transform`/`opacity` reveals (`60ms`), compositor-only.
- Opt-in via `prefers-reduced-motion: no-preference`; visible without JS.

## Do's and Don'ts
- **Do:** Real screenshots, crisp SVGs, zero emoji, WCAG AA text.
- **Do:** English steps `<= 20` words, prose `<= 25` words.
- **Don't:** Gradients, purple glow, pills, `01/02/03`, or slop words.
- **Don't:** Permanently hide content behind JS or wrap headings `> 2` lines.
