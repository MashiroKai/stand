# Mobile Markdown math + card tap route — before / after

## viewport
- Mobile shell: 390x844 CSS px, device scale factor 2, `isMobile: true`, `hasTouch: true`, dark theme (`colorScheme: 'dark'`).
- Same viewport used for the automated e2e spec and for both screenshots.

## scenario
Three symptoms reported from the phone web console:

1. **Card tap navigates away** — tapping a `<a href="#s1">` anchor inside a Pop/Card srcdoc iframe resolved the relative hash against the parent page URL, so the whole iframe navigated to `<app>/index.html#s1` and rendered the nested mobile chat shell ("搜索聊天记录" search box + empty list) instead of staying on the card.
   - Fix: `anchorNavScript()` moved to a single source in `src/main/resources/web/js/viewers/shared.js`, injected into card srcdoc tails in `src/main/resources/web/js/cardRegistry.js`; named anchors with no inner scroll room post `_nfFrameAnchor` to the parent, and `shared.js` scrolls the nearest scrollable host container (`scrollFrameAnchorIntoHost`). `html.js` now imports the shared script.
2. **KaTeX display clipped top/bottom** — `.canvas-md-viewer/.nf-math/.fm-msg-md .katex-display` had `overflow-y: hidden` with no vertical padding (duplicate rule in `css/friends.css`), clipping glyph overflow (measured clipTop 2–7.94px, clipBottom 0–5.67px at 17px font).
   - Fix: single-source rule in `src/main/resources/web/css/mermaid.css` with `padding: 0.55em 0 calc(0.55em + var(--ds-space-1h))`, duplicate removed from `friends.css`.
3. **Horizontal scrollbar crossing the formula** — mobile overlay 6px global scrollbar (`css/base.css`) painted over the denominator with no scrollbar slot.
   - Fix: thin 4px scrollbar (`::-webkit-scrollbar { height: 4px }`, `scrollbar-width: thin`) placed at the bottom in the reserved padding slot.

## fixture or command
- Fixture: real mobile shell (`index.html` + `styles` + lazy `mathRender` hydration) served from the worktree, injecting a `Card` srcdoc iframe with `<a href="#s1">` anchor and `textDelta` chat messages containing KaTeX display formulas (fractions, product, Poisson sum, sqrt fraction).
- Command (must exit 0, 30 PASS / 0 FAIL):
  ```
  SHOTS_DIR=D:/stand-tmp/card-math-mobile-20261216/spec-after node tests/mobile-math-card.spec.mjs
  ```
- Screenshots:
  - `before.png` (left): HEAD before fix — tapping `#s1` in the card replaces the panel with the nested "搜索聊天记录" search screen. (right): HEAD before fix — KaTeX display lines clipped top/bottom.
  - `after.png` (left): fixed — tapping `#s1` keeps the card content (`CARD-S1-MARKER`) in the iframe and scrolls the host. (right): fixed — same formulas fully visible with the thin 4px scrollbar at the bottom.

## Readings
- e2e: 30 PASS / 0 FAIL (`tests/mobile-math-card.spec.mjs`).
- Negative control on HEAD 909b47791: A1/A1b/A3/A3b FAIL (iframe navigates to `index.html#s1` / embed guard stop page).
- probe-math before/after: clipTop 2–7.94px → −1.41..−7.34px (clear), clipBottom 0–5.67px → −8.67..−15.34px (clear); padding 9.35/15.35px at 17px.
