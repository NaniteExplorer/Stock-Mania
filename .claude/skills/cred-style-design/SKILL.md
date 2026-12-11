---
name: cred-style-design
description: Design principles for a CRED-inspired premium dark fintech look (NeoPOP mechanics - near-black surfaces, white-opacity text ramp, 3px 45° "plunk" edges, square corners, tracked caps eyebrows, serif display numbers). Use before designing, mocking up or restyling any Stock-Mania screen, component, form, list or chart when the goal is a classy, elegant, professional finance UI.
---

# CRED-style design principles (Stock-Mania)

Borrow the **principles**, never the brand: no CRED logo, name, Gilroy font, "NeoPOP" name or palette names in the product. Mechanics come from CRED's open-source NeoPOP web repo (Apache-2.0, github.com/CRED-CLUB/neopop-web, `src/primitives/*`). Do **not** install `@cred/neopop-web` (unmaintained since 2022, needs styled-components); reimplement as CSS custom properties in `app/globals.css` and the existing `components/ui/*`. Values marked *(inferred)* are not from the source.

## 1. Mood
Dark, sparse, premium, confident. One focal number or action per section; black space is a feature. Hierarchy comes from **size and opacity**, not from colour. Restraint is the luxury.

## 2. Colour
| Token | Value | Use |
|---|---|---|
| `--pop-base` | `#0d0d0d` | page background |
| `--pop-surface-1` | `#121212` | panels, list rows |
| `--pop-surface-2` | `#161616` | raised cards, sheets, inputs |
| `--pop-line` | `#3D3D3D` | 1px hairlines, bottom edge of dark elements |
| `--pop-edge-light` | `#8A8A8A` | right edge of dark elements, disabled face |

Text is **white at fixed opacity**: heading 0.9, sub-heading 0.7, body 0.5. Opacity 0.3 (~2.3:1) is decoration/disabled only — never real content.

Accents: **one saturated colour per screen**, for the primary action or the key status only. Gain = green (`#06C270`), loss = red (`#EE4D37`), always with a sign/arrow (never colour alone). Bright neons (`#E5FE40`, `#3BFFAD`) only on black, never on white. *(inferred)* For a coloured raised surface, edges use the 600–700 step of the same hue.

## 3. Typography
- Pairing: geometric sans for UI + **serif for display figures and headlines** (open substitutes: Manrope/Inter + Fraunces/Playfair Display). Use the app's existing font tokens if DESIGN.md fixes them; add the serif as a display face only.
- Heading scale (extra-bold 800): 44 / 34 / 28 / 22 / 20 / 18 / 16 / 14. Body: 16 / 15 / 14 / 13. Minimum text 13px (12 for meta only).
- Line height: 1.25× headings, 1.5× body. Letter-spacing: headings +0.2px, body +0.4px.
- **Caps eyebrows**: 10–12px, weight 700–800, `letter-spacing: 2px`, uppercase, opacity 0.5–0.7, placed above a headline or figure. Never below 10px.
- Money: `Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'})` → `₹1,23,456.00`, tabular figures, right-aligned in lists. The hero balance is a large serif figure; paise may be set smaller at 0.5 opacity.

## 4. Surfaces and depth ("plunk")
- **Corners are square** (radius 0) on buttons, cards, inputs, chips. No pills, no rounded tiles.
- **No blurred box-shadows.** Depth is two hard 3px strips at 45°: a right edge and a bottom edge, light from the top-left.
- CSS recipe for a raised element (face `F`, right edge `R`, bottom edge `B`):
  ```css
  .pop { background:F; box-shadow: 3px 3px 0 0 B; position:relative; transition: transform .12s ease-in-out, box-shadow .12s ease-in-out; }
  .pop:active { transform: translate(3px,3px); box-shadow: 0 0 0 0 B; }
  ```
  For the true two-tone bevel use `::before` (right strip, `skewY(45deg)`, colour R) and `::after` (bottom strip, `skewX(45deg)`, colour B), each 3px. Dark element: R `#8A8A8A`, B `#3D3D3D`. Light/white CTA: R `#8A8A8A`-ish grey, B `#3D3D3D`.
- **Menus, dropdown lists and popovers are flat**: no plunk edge, a faint `rgba(255,255,255,.08)` hairline, `#141414` surface, 6px inner padding, rows highlighted with `rgba(255,255,255,.05)`, selected row in heavier weight with a small accent check, 140ms fade + 4px slide in. The hard edge on a menu reads as harsh (user feedback 2026-12-11).
- **Depth is scarce**: only the primary CTA and at most one hero card per screen are raised. Lists, rows and secondary buttons are flat (1px `--pop-line` frame or divider).
- Button heights: 50 (big/hero), 40 (default), 30 (compact toolbar). Padding 0 30 / 0 20 / 0 25.

## 5. Motion and interaction
- Press = physical sink: 3px translate into its edge in **120ms ease-in-out**, not a colour flash.
- Transitions short and mechanical (≤200ms). Sheets slide from the bottom/right, no bounce.
- `prefers-reduced-motion`: drop translate/slide, keep colour/state change.
- Focus: visible 2px outline in the accent colour with 2px offset — the edges alone (~1.7:1) are not a sufficient cue.
- Disabled: face `#8A8A8A`, text white 0.5, no edges.

## 6. Layout and content
- Generous spacing (8px grid; 24–32px between sections). Few borders; separate with space and hairlines.
- Section = caps eyebrow + serif/extra-bold headline or figure + muted one-line sub.
- Lists (accounts, bills, holdings): flat rows on `--pop-surface-1`, 1px dividers, logo tile (square), name 0.9, meta 0.5, money right-aligned. Status as square tags with caps text.
- Forms: square framed or underlined inputs on `--pop-surface-2`, labels as small caps, one raised primary CTA at the bottom, secondary as a text link.
- Copy: short, confident, lightly witty; no jargon ("journal postings" → "entries").
- Empty states: one line + one raised action.

## Do / Don't
**Do** near-black tiers, opacity text ramp, square corners, 3px plunk on the one primary CTA, caps eyebrows, serif hero numbers, en-IN money, one accent per screen, sign+arrow for gains/losses.
**Don't** soft shadows, rounded pills, gradients, multiple accents, raising every card, 0.3-opacity content text, CRED branding/fonts, colour-only meaning.

## Repo fit
Before applying, read `DESIGN.md` and `app/globals.css`. Add these as new tokens rather than editing existing ones in place, and record the adoption in `MEMORY.md`/`DESIGN.md`. Respect RULES.md §7 ownership: shared components under `components/ui/` are Codex's F.7 scope — coordinate in `CONVERSATION.md` before changing them.
