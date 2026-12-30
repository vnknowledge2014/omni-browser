# Omni Browser — DESIGN.md

## Overview
- Archetype: **Cinema Board** (`dense-tiles` meets Apple Keynote product film).
- Audience: developers, privacy users, 5-OS power browsers.
- Flat editorial surfaces with real 720p H.264 films; zero clutter.
- Bilingual EN/VI (`<html lang>` toggle), `$0/mo` GitHub Pages.

## Colors
- Light: canvas `#e8e8e3`, surface `#dcdcd6`, ink `#181715`, ink-2 `#3d3c37`, accent `#524a00`, ok `#1b6e3c`, warn `#8a4f00`.
- Dark: canvas `#181715`, surface `#242320`, ink `#e8e8e3`, ink-2 `#b8b7b0`, accent `#bfb21a`, ok `#4fc982`, warn `#f0b04a`.
- Brass fill `#bfb21a` always pairs with dark ink `#181715` (`8.2:1`).

## Typography
- Display & body: `Albert Sans` (400, 500, 600, `display=swap`).
- Monospace: system monospace strictly inside `<code>`/`<pre>`.
- 5 steps: `13px`, `17px`, `22px`, `clamp(32px,4vw,60px)`, `clamp(48px,6.4vw,92px)`.
- Display tracking `-0.035em`, leading `1.0`. Headings `<= 2` lines.

## Layout
- 12-col CSS Grid on 4px rhythm; `8px` gaps; `24px` margins (`16px` mobile).
- Sections alternate `#181715` <-> `#e8e8e3` with zero divider hairlines.
- Breakpoints: `1440px`, `768px`, `390px` (`>= 44px` controls).

## Elevation & Depth
- Pure flat tonal steps only (`#e8e8e3`/`#dcdcd6`, `#181715`/`#242320`).
- Zero resting shadows, zero `1px` borders, zero `backdrop-blur`.

## Shapes
- Single radius: `6px` on video frames, tiles, panels, buttons, tabs.
- Buttons: flat filled rectangles (`min-height: 44px`).

## Components
- Cinema Hero `<video>` (`autoplay muted loop`, Play/Pause, Mute, Fullscreen).
- Feature Demo `<video>` (`loading="lazy"`) with 5 interactive chapter buttons.
- 6-OS Install Guide & Download tabs (`focusgroup`, `hidden="until-found"`).
- Departure board rows, live split mosaic, exclusive FAQ `<details>`.

## Motion & Game-Feel
- Two HyperFrames 120/116 BPM videos with CC0 soundtracks + VTT captions.
- Staggered compositor-only `transform`/`opacity` reveals (`60ms`).
- Opt-in via `prefers-reduced-motion: no-preference`; JS pauses autoplay.

## Do's and Don'ts
- **Do:** Real UI films, crisp SVGs, copyable OS commands, WCAG AA.
- **Do:** English steps `<= 20` words, prose `<= 25` words.
- **Don't:** Gradients, purple glow, pills, emoji, or slop words.
- **Don't:** Permanently hide content behind JS or wrap headings `> 2` lines.
