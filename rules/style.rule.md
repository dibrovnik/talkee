# Talkee Product UI Style Rule

This rule applies to every Talkee surface: the settings workspace, onboarding, dialogs, the
floating dictation pill, the notch island and the HUD overlays. It is the single source of
truth for the product look. `src/index.css` implements it, `src/ui/` holds the primitives and
`skills/talkee-product-ui-style/` only links here.

## Direction

Talkee looks like a strict, futuristic desktop utility built with Vercel's Geist vocabulary:
a near-black canvas, hairline neutral borders, crisp small typography and short, functional
motion. The interface is quiet around the transcript; the dictated text is the loudest thing
on the page.

The reference libraries are:

- **Geist (Vercel)** — color, spacing, borders and type system.
- **Animate UI** — tabs, switches, dialogs, tooltips, selects, sliders, progress and
  collapsible content. Use the real `@animate-ui/react` primitives from `src/ui` wrappers;
  do not hand-roll these controls.
- **Smooth UI** — the floating island/pill reference: a compact black surface that changes
  state with a short spring and a live wave tied to the microphone level.
- **Bencho** — micro-interactions adapted to existing controls: liquid tooltip reveal,
  password reveal, inline paste confirmation and the audio preview player.

## Tokens

Tokens live in the `:root` block of `src/index.css`. Theme switching sets `color-scheme`
through `src/lib/theme.ts`; all colors are `light-dark()` pairs so both appearances stay
consistent.

```css
--font: "Geist Variable", ...;          /* UI and body */
--font-mono: "Geist Mono Variable", ...; /* hotkeys, timers, durations, technical values */
--fs-large-title: 30px; --fs-title1: 22px; --fs-title2: 18px; --fs-title3: 15px;
--fs-body: 14px; --fs-callout: 13px; --fs-subhead: 12px; --fs-caption: 11px;
--window-bg: light-dark(#fff, #000);
--sidebar-bg: light-dark(#fafafa, #0a0a0a);
--control-bg: light-dark(#fff, #0a0a0a);
--separator: light-dark(#eaeaea, #1f1f1f);
--border-strong: light-dark(#d4d4d4, #2e2e2e);
--label: light-dark(#171717, #ededed);
--label-2: light-dark(#666, #a1a1a1);
--label-3: light-dark(#999, #666);
--accent: light-dark(#171717, #ededed);   /* primary action, not decoration */
--accent-contrast: light-dark(#fff, #0a0a0a);
--focus-ring: light-dark(#0072f5, #3291ff);
--radius-control: 6px; --radius-group: 10px; --radius-window: 12px;
```

- Use semantic tokens only in new markup. Legacy names (`--text-hi`, `--border`, `--surface`,
  ...) exist for older markup; do not add new uses.
- Primary buttons are white-on-black in dark mode and black-on-white in light mode. Accent
  color is the action color, never a decorative fill.
- Status colors (`--danger`, `--success`) are for state only. Green is not a brand color.
- Spacing follows 4/8/12/16/24/32 px. The workspace column is at most 860 px, the sidebar is
  208–240 px depending on window width.

## Primitives

Import from `src/ui` (`src/ui/index.ts`). The dev gallery at `?ui-gallery` renders every
primitive for visual checks (DEV only).

| Primitive | Implementation | Notes |
|---|---|---|
| `Button` | native `<button>` + Geist CSS | 32 px regular, 40 px large; `primary` is the white/black action |
| `Toggle` | Animate UI switch | Stretching thumb, Radix checked state |
| `SegmentedControl` | Animate UI tabs + highlight | Sliding pill, arrow keys, roving tabindex |
| `Dialog` | Animate UI dialog | Spring scale/fade overlay, Radix focus trap |
| `Tooltip` | Animate UI tooltip | Liquid reveal with arrow; use it on icon and hotkey controls |
| `SelectMenu` | Animate UI select | Animated popover; native `<select>` only through `PopUpButton` |
| `Slider` | Animate UI slider | Stretching thumb; use `onCommit` to persist |
| `ProgressBar` | Animate UI progress | Thin 6 px track |
| `FormSection` / `FormRow` | layout components | Grouped card, separators, 56 px rows |
| `SidebarItem` | button; the active pill animates via Animate UI highlight | 34 px, 16 px icon |
| `Badge` | native span | Short status only |
| `Spinner` | NSProgressIndicator-style spokes | For indeterminate work |

Shared layout classes in `src/index.css` cover page headers, history rows, empty states,
menus, the modal scrim, drop zones and the chat thread. Reuse them before adding new classes.
Feature-scoped CSS may live in `src/styles/<area>.css` and is imported by that feature's entry
component; it must use the same tokens and must not restyle shared primitives globally.

## Windows and materials

- Settings window: native decorations, overlay title bar, system traffic lights. The sidebar
  paints `--sidebar-bg`; the reading surface paints `--window-bg`. No CSS blur; macOS
  materials are used by the native containers.
- Floating widget: a black island/pill (`#0a0a0a`, hairline `#262626`, white wave). States
  map to the real pipeline: listening (red dot + live wave), processing (calm pulse), pasted
  (short green check), failure (reason + copy action when text exists).
- Notch island: black surface with five level bars; geometry comes from AppKit in
  `src-tauri/src/notch.rs`. Keep the bars and the ear-slot widths.
- Icons: Phosphor through `src/lib/icons.ts`, regular weight, 16 px in the workspace.

## History

- The transcript is the primary content. Time, duration, source and actions are secondary:
  a single mono meta line above the text, with actions revealed on hover/focus and kept
  keyboard reachable.
- Long text collapses with the Animate UI collapsible. Do not build a bespoke height
  animation.
- The copy and paste actions are icon buttons, not primary buttons. A successful manual
  paste shows a short toast with a check; a failed paste shows the reason and a copy fallback.
- Entries with audio use the shared preview player (play button, Geist Mono times, animated
  slider). Trimming is not a shipped scenario; do not add it speculatively.

## Motion and accessibility

- Motion is 140–180 ms and functional: tab/page reveal, sidebar pill, switch thumb, dialog
  scale/fade, tooltip reveal, history expand. Springs for selection and thumbs, standard ease
  for fades.
- Every animation and transition must have a `prefers-reduced-motion: reduce` fallback.
- Focus is always visible: 2 px `--focus-ring` outline with a 2 px offset. Never remove a
  focus indicator without a replacement.
- Keep text contrast at Geist levels; `--label-3` is for metadata, not prose.
- Language: Russian UI text, sentence case. Commands that open a window or need more input
  end with an ellipsis («Настройки…»).

## Scrollbars

Use overlay scrollbars. Do not set a width on the global `::-webkit-scrollbar`: a classic
scrollbar takes layout space and makes the reading column jump between tabs. Scroll containers
reserve `scrollbar-gutter: stable both-edges` (workspace) or `stable` (sidebar, menus, dialogs)
and use `scrollbar-width: thin` where supported.

## Prohibited

- Hand-rolled dropdowns, switches, tabs, dialogs or tooltips that already exist in `src/ui`.
- Gradients, glass panels, decorative shadows, grid textures, nested cards.
- `text-transform: uppercase` and all-caps labels.
- Custom traffic lights or custom window chrome.
- Fonts other than Geist Sans / Geist Mono (both ship with Cyrillic).
- CSS `backdrop-filter` on workspace surfaces; use native window materials.
- Hard-coded colors where a semantic token exists.
