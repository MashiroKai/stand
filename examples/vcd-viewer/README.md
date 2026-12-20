# vcd-viewer — Canvas plugin example (M1)

A minimal, self-contained Canvas plugin that renders Value Change Dump (`.vcd`)
digital waveforms inside the sandboxed plugin viewer host.

- `plugin.json` — manifest with `kind: ["canvas"]` and `engines.stand`.
- `org.nebflow/viewers.json` — viewer contribution v1 (extension `.vcd`, entry
  `viewers/vcd.html`, permissions `file.read` + `export`).
- `viewers/vcd.html` — the self-contained entry (no external scripts, no
  network; talks to the host only through `window.__standViewer`).
  The host injects the Canvas panel safe-area tokens `--cv-safe-top`,
  `--cv-safe-right`, `--cv-safe-bottom`, `--cv-safe-left` into the frame
  (updated when the Canvas chrome / bottom FAB band changes). Lay out the
  entry's content inside those insets so the Canvas header capsule, corner
  FABs and bottom FAB band never cover plugin content; `window.__standViewer`
  also exposes `onSafeArea(cb)` for redraws.
- `sample.vcd` — small fixture for manual or automated checks.

Install locally for a manual check (never run this during tests):

```bash
stand plugin add ./examples/vcd-viewer
```

Open `sample.vcd` in Canvas: the tab renders the waveform; the toolbar `PNG`
button exercises `host.export` (browser download, never edits the original).
Disable the viewer in the plugin panel to fall back to the default file view.
