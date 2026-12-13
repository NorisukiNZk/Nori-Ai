# Nori AI: Design System & Direction

## Design Read
Reading this as: Dark-first local agentic coding workbench for Indonesian developers and power users, in a precision studio style, dial **ENERGY 2 / RHYTHM 2 / MOTION 3**.

## Identity & Character
- **Product:** Nori AI (local GGUF workspace agent powered by `llama-server` or OpenAI-compatible backends).
- **Visual voice:** Warm matte ash-charcoal ground (`#171516`) derived directly from the Nori AI mascot's warm ash-taupe hair and shadowed mauve-gray background, disciplined 1px architectural hairlines (`#2D282A`), tabular monospaced metrics (`MiB`, `tok/s`, `%`), and a calm muted rosewood/dusty-rose accent (`#C98B88` / `#7D3D41`) drawn from the mascot's brick-crimson strands and lashes, reserved for active navigation, primary send/approve actions, active mode selection, and focus outlines. Full warm porcelain Light mode remains available via theme toggle.
- **Brand Avatar (R-23):** User-supplied GitHub profile photo (`NorisukiNZk`, saved locally as `public/nori-avatar.png`) paired with `Nori AI` in `IBM Plex Sans` semibold.
- **Identity motif:** Left active-state rail bar in muted dusty rose (`#C98B88`, survives collapsed icon mode and mobile drawer) paired with a collapsible 3-panel studio workbench and monospaced telemetry.

## Dials
- **ENERGY 2 (Crisp Tactile Studio):** Built for long debugging, planning, and code review sessions with warm matte ash-charcoal calm plus high-craft interactive depth (pointer spotlight catchlight, spring-physics segmented pills, and live engine cues) without glare or neon noise.
- **RHYTHM 2 (Balanced):** Distinct functional zones (navigation rail, centered chat and timeline canvas, 2-tier composer, resizable right studio inspector for Files, Changes, and Terminal) that collapse smoothly on desktop and turn into blur-backed sheets at tablet and phone widths.
- **MOTION 3 (Expressive Studio Motion):** Purposeful GPU-composited choreography derived strictly from the mascot-matched Warm Ash-Charcoal + Muted Rosewood palette: pointer-tracking specular card/border spotlight, spring-physics sliding indicator pills (`Plan|Act`, `Files|Changes|Terminal`, `Semua|Menunggu|Diterapkan`, `Terminal` filter, `Terang|Gelap`), fluid desktop grid panel expand/collapse and `Fokus Editor` glide, choreographed staggered launch screen, diagonal CTA hover sheen + localized click ripples, smooth Dark/Light cross-fade, confirmation sheen sweep on proposal approve/undo and Auto-Compact, and active-only streaming cues (orbiting conic border beam on `#composerBox`, 3-bar live phase equalizer, sweeping running-tool/command rows, stopping immediately on completion or `Hentikan`). All non-essential motion is strictly gated by `@media (prefers-reduced-motion: no-preference)`.

## Verified Palette Tokens (WCAG AA Checked via `check_contrast`)

### Dark Theme (Default, Mascot-Matched Warm Ash-Charcoal & Muted Rosewood, R-21)
| Token | Hex | Purpose | Verified Contrast |
| :--- | :--- | :--- | :--- |
| `--bg-ground` | `#171516` | Warm matte ash-charcoal canvas (low glare) | Base |
| `--bg-rail` | `#131112` | 52px activity rail, topbar, 28px status bar | Base |
| `--bg-panel` | `#1B181A` | Sessions drawer and studio inspector | Base |
| `--bg-surface` | `#211E20` | Elevated composer, task cards, modals | Base |
| `--bg-code` | `#141213` | Line-numbered code editor, diff, terminal | Base |
| `--ink-primary` | `#E6DFDD` | Soft warm cream-white copy without halation | 13.82:1 on ground |
| `--ink-secondary` | `#C1B8B6` | Warm ash-beige secondary labels | 9.35:1 on ground |
| `--ink-muted` | `#968D8B` | Warm taupe metadata and line gutter | 5.10:1 on surface |
| `--accent` | `#C98B88` | Desaturated dusty-rose rail marker and focus ring | 5.93:1 on surface |
| `--accent-fill` | `#7D3D41` | Deep matte rosewood CTA fill with soft-white text | 7.19:1 (`#F7F1F0` on fill) |
| `--accent-soft` | `#2B2022` | Subtle warm rosewood active tab and row tint | 8.55:1 (`#E2B4B0` on soft) |
| `--border-hairline` | `#2D282A` | Quiet warm-taupe 1px studio dividers | Structural divider |
| `--border-control` | `#766D70` | Calm warm-taupe input and button outlines | 3.30:1 on surface (>= 3:1 AA) |
| `--status-ok` / soft | `#8BBF9F` / `#1D2A23` | Running engine, applied diff, exit 0 | 7.14:1 (7.91:1 on surface) |
| `--status-warn` / soft | `#DDB77A` / `#2C2419` | Auto-tulis active, pending diff/command | 8.10:1 |
| `--status-err` / soft | `#E87C78` / `#331B1C` | Delete proposal, errors, stop actions | 5.77:1 (5.97:1 on surface) |

### Light Theme (Verified Toggle, Warm Porcelain & Rosewood, R-34)
| Token | Hex | Purpose | Verified Contrast |
| :--- | :--- | :--- | :--- |
| `--bg-ground` | `#F7F4F2` | Warm porcelain-cream workspace canvas | Base |
| `--bg-surface` | `#FFFFFF` | Composer, dialogs, file cards | Base |
| `--bg-rail` | `#EEE9E6` | Left navigation and muted headers | Base |
| `--ink-primary` | `#221B1C` | Body text, headings | 15.45:1 on ground |
| `--ink-muted` | `#5B5052` | Metadata, secondary labels | 6.42:1 on rail |
| `--accent` | `#8A3F43` | Primary CTA, active marker, focus | 7.31:1 (white on accent) |
| `--accent-soft` | `#F3E5E5` | Selected row and active toggle tint | 7.37:1 (`#783337` on soft) |
| `--border-hairline` | `#DFD7D4` | Subtle structural dividers | Decorative divider |
| `--border-control` | `#7A6F72` | Interactive inputs and button outlines | 4.83:1 on surface (>= 3:1 AA) |
| `--status-ok` / soft | `#165E3D` / `#E4F2EB` | Running engine, tool succeeded | 6.73:1 |
| `--status-warn` / soft | `#7A4600` / `#FDF3E3` | Auto-tulis active, pending file diff | 7.07:1 |
| `--status-err` / soft | `#9E2222` / `#FCEAEA` | Delete proposal, errors, stop actions | 6.69:1 |

## Typography (R-06)
- **UI & Reading:** `IBM Plex Sans`, falling back to `'Segoe UI', system-ui, sans-serif` (chosen for clear technical-editorial legibility in Indonesian and code documentation, avoiding default Inter/Geist/Space Grotesk).
- **Code & Metrics:** `IBM Plex Mono`, falling back to `'Cascadia Mono', Consolas, monospace`, strictly for code blocks, file paths, command lines, and tabular telemetry (`tok/s`, VRAM, context `%`), never decorative headings.

## One-Line Purpose Log (R-31)
- **Dark-first default:** Developer agentic coding sessions run for hours over diffs and terminal output, so warm ash-charcoal (`#171516`) with soft warm cream-white text (`#E6DFDD`) avoids glare and halation while preserving a full AA-verified Light toggle.
- **Activity Rail + Collapsible Sessions Drawer:** A 52px icon rail separates global navigation from session history so Chat and the Right Inspector stay side by side down to 1024px laptop widths.
- **Top Command Bar + Ctrl+K Palette:** Centering a real searchable command palette replaces scattered menus and turns keyboard navigation into a first-class workflow.
- **Studio Status Bar (28px):** Consolidating live Engine, Model, VRAM/RAM, Active Mode, and Context `%` into one slim footer removes sidebar clutter while keeping telemetry constantly visible.
- **2-Tier Composer:** Separating high-impact agent context controls (`Plan | Act`, `Folder`, `Model`, `Auto-tulis`) from secondary toggles (`Lampiran`, `Web`, `Mikir`, `Ringkas`) prevents toolbar crowding and accidental writes.
- **Radii:** Deliberate scale (`6px` controls/badges, `10px` cards/bubbles, `14px` composer/modals) distinguishes inputs, messages, and containers instead of uniform pills.
- **Elevation:** Only the active composer, slide-over drawers, and floating modals carry a shadow so reading and editing panes stay flat and grounded.
- **Icons:** Minimal custom 1.75px architectural SVGs strictly for navigation, files, inspector, search, runtime, and theme state; zero sparkles, robots, orbs, or decorative emoji.
