# Nori AI: Design System & Direction

## Design Read
Reading this as: Dark-first local agentic coding workbench for Indonesian developers and power users, in a precision studio style, dial **ENERGY 2 / RHYTHM 2 / MOTION 3**.

## Identity & Character
- **Product:** Nori AI (local GGUF workspace agent powered by `llama-server` or OpenAI-compatible backends).
- **Visual voice:** Neutral matte charcoal ground (`#161719`), disciplined 1px architectural hairlines (`#272A30`), tabular monospaced metrics (`MiB`, `tok/s`, `%`), and a single desaturated sage accent (`#74A892` / `#285948`) reserved for active navigation, primary send/approve actions, active mode selection, and focus outlines. Full warm alabaster Light mode remains available via theme toggle.
- **Brand Avatar (R-23):** User-supplied GitHub profile photo (`NorisukiNZk`, saved locally as `public/nori-avatar.png`) paired with `Nori AI` in `IBM Plex Sans` semibold.
- **Identity motif:** Left active-state rail bar in accent nori green (survives collapsed icon mode and mobile drawer) paired with a collapsible 3-panel studio workbench and monospaced telemetry.

## Dials
- **ENERGY 2 (Crisp Tactile Studio):** Built for long debugging, planning, and code review sessions with Matte Charcoal calm plus high-craft interactive depth (pointer spotlight catchlight, spring-physics segmented pills, and live engine cues) without glare or rainbow neon noise.
- **RHYTHM 2 (Balanced):** Distinct functional zones (navigation rail, centered chat and timeline canvas, 2-tier composer, resizable right studio inspector for Files, Changes, and Terminal) that collapse smoothly on desktop and turn into blur-backed sheets at tablet and phone widths.
- **MOTION 3 (Expressive Studio Motion):** Purposeful GPU-composited choreography derived strictly from the Matte Charcoal + Sage palette: pointer-tracking specular card/border spotlight, spring-physics sliding indicator pills (`Plan|Act`, `Files|Changes|Terminal`, `Semua|Menunggu|Diterapkan`, `Terang|Gelap`), fluid desktop grid panel expand/collapse, choreographed staggered launch screen, diagonal CTA hover sheen + localized click ripples, smooth Dark/Light cross-fade, confirmation sheen sweep on proposal approve/undo, and active-only streaming cues (orbiting conic border beam on `#composerBox`, 3-bar live phase equalizer, sweeping running-tool row, stopping immediately on completion or `Hentikan`). All non-essential motion is strictly gated by `@media (prefers-reduced-motion: no-preference)`.

## Verified Palette Tokens (WCAG AA Checked via `check_contrast`)

### Dark Theme (Default, Minimalist Matte Charcoal, R-21)
| Token | Hex | Purpose | Verified Contrast |
| :--- | :--- | :--- | :--- |
| `--bg-ground` | `#161719` | Calm neutral matte charcoal canvas | Base |
| `--bg-rail` | `#121315` | 52px activity rail and 28px status bar | Base |
| `--bg-panel` | `#191B1E` | Sessions drawer and studio inspector | Base |
| `--bg-surface` | `#1E2024` | Elevated composer, task cards, modals | Base |
| `--bg-code` | `#131417` | Line-numbered code editor, diff, terminal | Base |
| `--ink-primary` | `#DFDFE3` | Soft off-white copy without glare | 13.50:1 on ground |
| `--ink-muted` | `#8E939E` | Calm neutral secondary labels and gutter | 5.30:1 on surface |
| `--accent` | `#74A892` | Desaturated sage rail marker and focus ring | 6.03:1 on surface |
| `--accent-fill` | `#285948` | Calm forest CTA fill with soft-white text | 7.41:1 (`#F4F6F5` on fill) |
| `--accent-soft` | `#202B27` | Subtle active mode, tab, selected row tint | 7.69:1 (`#9CC5B3` on soft) |
| `--border-hairline` | `#272A30` | Quiet neutral 1px studio dividers | Structural divider |
| `--border-control` | `#6D727D` | Calm neutral input and control outlines | 3.38:1 on surface (>= 3:1 AA) |
| `--status-ok` / soft | `#86BFA2` / `#1D2B24` | Running engine, applied diff, exit 0 | 7.02:1 |
| `--status-warn` / soft | `#D9B26F` / `#2B251B` | Auto-tulis active, pending diff/command | 7.63:1 |
| `--status-err` / soft | `#D98C8C` / `#2D1F20` | Delete proposal, errors, stop actions | 6.08:1 |

### Light Theme (Verified Toggle, R-34)
| Token | Hex | Purpose | Verified Contrast |
| :--- | :--- | :--- | :--- |
| `--bg-ground` | `#F6F5F0` | Warm alabaster workspace canvas | Base |
| `--bg-surface` | `#FFFFFF` | Composer, dialogs, file cards | Base |
| `--bg-rail` | `#ECEAE2` | Left navigation and muted headers | Base |
| `--ink-primary` | `#181D1A` | Body text, headings | 15.65:1 on ground / 17.08:1 on surface |
| `--ink-muted` | `#4A524D` | Metadata, secondary labels | 7.38:1 on ground / 6.69:1 on rail |
| `--accent` | `#1A5C48` | Primary CTA, active marker, focus | 7.87:1 (white on accent) |
| `--accent-soft` | `#E3F0EB` | Selected row and active toggle tint | 6.72:1 (`--accent` on soft) |
| `--border-hairline` | `#D8D5CA` | Subtle structural dividers | Decorative divider |
| `--border-control` | `#737066` | Interactive inputs and button outlines | 4.95:1 on surface (>= 3:1 AA) |
| `--status-ok` / soft | `#165E3D` / `#E4F2EB` | Running engine, tool succeeded | 6.73:1 |
| `--status-warn` / soft | `#7A4600` / `#FDF3E3` | Auto-tulis active, pending file diff | 7.07:1 |
| `--status-err` / soft | `#9E2222` / `#FCEAEA` | Delete proposal, errors, stop actions | 6.69:1 |

## Typography (R-06)
- **UI & Reading:** `IBM Plex Sans`, falling back to `'Segoe UI', system-ui, sans-serif` (chosen for clear technical-editorial legibility in Indonesian and code documentation, avoiding default Inter/Geist/Space Grotesk).
- **Code & Metrics:** `IBM Plex Mono`, falling back to `'Cascadia Mono', Consolas, monospace`, strictly for code blocks, file paths, command lines, and tabular telemetry (`tok/s`, VRAM, context `%`), never decorative headings.

## One-Line Purpose Log (R-31)
- **Dark-first default:** Developer agentic coding sessions run for hours over diffs and terminal output, so neutral matte charcoal with soft off-white text (`#DFDFE3`) avoids glare and halation while preserving a full AA-verified Light toggle.
- **Activity Rail + Collapsible Sessions Drawer:** A 52px icon rail separates global navigation from session history so Chat and the Right Inspector stay side by side down to 1024px laptop widths.
- **Top Command Bar + Ctrl+K Palette:** Centering a real searchable command palette replaces scattered menus and turns keyboard navigation into a first-class workflow.
- **Studio Status Bar (28px):** Consolidating live Engine, Model, VRAM/RAM, Active Mode, and Context `%` into one slim footer removes sidebar clutter while keeping telemetry constantly visible.
- **2-Tier Composer:** Separating high-impact agent context controls (`Plan | Act`, `Folder`, `Model`, `Auto-tulis`) from secondary toggles (`Lampiran`, `Web`, `Mikir`, `Ringkas`) prevents toolbar crowding and accidental writes.
- **Radii:** Deliberate scale (`6px` controls/badges, `10px` cards/bubbles, `14px` composer/modals) distinguishes inputs, messages, and containers instead of uniform pills.
- **Elevation:** Only the active composer, slide-over drawers, and floating modals carry a shadow so reading and editing panes stay flat and grounded.
- **Icons:** Minimal custom 1.75px architectural SVGs strictly for navigation, files, inspector, search, runtime, and theme state; zero sparkles, robots, orbs, or decorative emoji.
