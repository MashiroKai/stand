// Catalog v0 uicard renderer & fallbackMarkdown generator (2026-12-08)
// Degrade ladder (2026-12-21, #5672): a fence whose payload is shape-valid but
// over a display cap (flow >6 steps, compare >4 points, chart >8 labels /
// >3 series) no longer silently stays a code block — it renders as a readable
// degraded list/table with an explicit degrade note. Entry-level noise (empty
// placeholder objects, untitled entries, scalar entries) is tolerated instead
// of failing the whole card. Only unparseable JSON / unknown type / broken
// shape keeps the code-block fallback. Mirrored in UiCardFallback.scala (text
// channels) and PromptSections.uiCardSelectionSection (schema text).

export const UICARD_ICON_WHITELIST = Object.freeze([
  'chip',
  'cpu',
  'database',
  'image',
  'code',
  'search',
  'shield',
  'box',
  'users',
  'git-branch',
  'file',
  'clock',
  'arrow-right',
]);

const MAX_FLOW_STEPS = 6;
const MAX_COMPARE_POINTS = 4;
const MAX_CHART_POINTS = 8;
const MAX_CHART_SERIES = 3;

// Degrade ladder bounds (#5672): how far past the display cap a shape-valid
// payload still downgrades to a readable list/table instead of a code block.
// Beyond these it is not "slightly over" — it is a wrong-shape payload and
// keeps the code-block fallback. Kept in sync with PromptSections.scala.
const DEGRADE_MAX_FLOW_STEPS = 15;
const DEGRADE_MAX_COMPARE_POINTS = 12;
const DEGRADE_MAX_CHART_POINTS = 20;
const DEGRADE_MAX_CHART_SERIES = 6;

// P1-B #5180: chart (bar/line) caps — kept in sync with PromptSections.scala schema text.
export const UICARD_CHART_LIMITS = Object.freeze({
  maxPoints: MAX_CHART_POINTS,
  maxSeries: MAX_CHART_SERIES,
});

// Compact Lucide-compatible 24x24 stroke paths for the 13 whitelisted icons.
const ICON_PATHS = {
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
  database: '<path d="M21 5c0 1.66-4.03 3-9 3S3 6.66 3 5s4.03-3 9-3 9 1.34 9 3z"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  'git-branch': '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
};

function _esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _nonEmptyStr(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function _scalarStr(v) {
  if (typeof v === 'string') return v.trim() ? v.trim() : null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

function _fmtValue(v, unit = '') {
  const abs = Math.abs(v);
  let s;
  if (abs >= 1e6) s = `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  else s = String(Number(v.toFixed(2)));
  return unit ? `${s}${unit}` : s;
}

function _fmtTick(v, digits) {
  const abs = Math.abs(v);
  if (abs >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  return String(Number(v.toFixed(digits)));
}

function _niceStep(span, intervals) {
  const raw = span / Math.max(1, intervals);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return nice * mag;
}

function _niceScale(lo, hi) {
  if (!(hi > lo)) hi = lo + 1;
  const step = _niceStep(hi - lo, 4);
  const nlo = Math.floor(lo / step + 1e-9) * step;
  const nhi = Math.ceil(hi / step - 1e-9) * step;
  const count = Math.max(1, Math.round((nhi - nlo) / step));
  const ticks = [];
  for (let i = 0; i <= count; i++) ticks.push(Number((nlo + i * step).toPrecision(12)));
  const digits = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) - 1e-9));
  return { lo: nlo, hi: nhi, ticks, digits };
}

function _renderIcon(name, forceDefault = false) {
  const key = _nonEmptyStr(name);
  if (!key && !forceDefault) return '';
  const resolved = key && Object.prototype.hasOwnProperty.call(ICON_PATHS, key) ? key : 'box';
  return `<span class="nf-uicard-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[resolved]}</svg></span>`;
}

function _arrowSvg(vertical = false) {
  return vertical
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>'
    : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
}

// Entry-level tolerance (#5672, 缺省字段/占位垃圾): production failure 2026-12-21
// carried a trailing empty placeholder step `{"t":"","s":"","icon":""}` that
// killed the whole 7-step card. Rules, uniform for flow steps / tree children /
// compare points:
//   - scalar entry (string/number/boolean) → coerced to the title;
//   - entry with no title and no body (empty placeholder / null / array) → dropped;
//   - entry with a body but no title → body promoted to title (nothing lost).
function _entryTexts(entry) {
  if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
    const s = String(entry).trim();
    return s ? { t: s, s: null } : null;
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  let t = _nonEmptyStr(entry.t);
  let s = _nonEmptyStr(entry.s);
  if (!t && !s) return null;
  if (!t) { t = s; s = null; }
  return { t, s };
}

// kv items: k/v are semantic halves — an item missing either half carries no
// information and is dropped; an item with both survives (subtitle optional).
function _kvEntry(it) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
  const k = _nonEmptyStr(it.k);
  const v = _scalarStr(it.v);
  if (!k || !v) return null;
  return { k, v, s: _nonEmptyStr(it.s) };
}

// Fence-noise salvage (#5672): models occasionally leave prose around the JSON
// inside the fence ("（最后一步图标可忽略…）" was emitted after the object in the
// wild). Direct parse first; on failure slice the outermost {...} and retry.
// The slice still goes through full validation, so this only widens acceptance
// of card-intent payloads — prose alone can never render as a card.
function _parseFenceJson(rawJson) {
  if (typeof rawJson === 'object' && rawJson !== null && !Array.isArray(rawJson)) return rawJson;
  if (typeof rawJson !== 'string') return null;
  try {
    return JSON.parse(rawJson);
  } catch (_) { /* fall through to salvage */ }
  const start = rawJson.indexOf('{');
  const end = rawJson.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(rawJson.slice(start, end + 1));
  } catch (_) {
    return null;
  }
}

function _validateAndNormalize(spec, lenient = false) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const type = _nonEmptyStr(spec.type);
  if (!type) return null;
  const title = _nonEmptyStr(spec.title);
  const cap = _nonEmptyStr(spec.cap);

  if (type === 'flow-h' || type === 'flow-v') {
    if (!Array.isArray(spec.steps)) return null;
    const maxSteps = lenient ? DEGRADE_MAX_FLOW_STEPS : MAX_FLOW_STEPS;
    const steps = [];
    for (const st of spec.steps) {
      const e = _entryTexts(st);
      if (!e) continue; // empty placeholder / garbage entry → dropped, not fatal
      steps.push({ t: e.t, s: e.s, icon: _nonEmptyStr(st.icon) });
    }
    if (steps.length === 0 || steps.length > maxSteps) return null;
    return { type, title, cap, steps };
  }

  if (type === 'tree') {
    if (!spec.root || typeof spec.root !== 'object' || Array.isArray(spec.root)) return null;
    const rootT = _nonEmptyStr(spec.root.t);
    if (!rootT || !Array.isArray(spec.children)) return null;
    const children = [];
    for (const ch of spec.children) {
      if (ch && typeof ch === 'object' && !Array.isArray(ch) && ch.children !== undefined) return null; // v0 strictly 2 levels
      const e = _entryTexts(ch);
      if (!e) continue;
      children.push({ t: e.t, s: e.s, icon: _nonEmptyStr(ch && typeof ch === 'object' ? ch.icon : null) });
    }
    return {
      type,
      title,
      cap,
      root: { t: rootT, icon: _nonEmptyStr(spec.root.icon) },
      children,
    };
  }

  if (type === 'compare') {
    const pointCap = lenient ? DEGRADE_MAX_COMPARE_POINTS : MAX_COMPARE_POINTS;
    const parseCol = (col) => {
      if (!col || typeof col !== 'object' || Array.isArray(col)) return null;
      const t = _nonEmptyStr(col.t);
      if (!t || !Array.isArray(col.points) || col.points.length > pointCap) return null;
      const points = [];
      for (const p of col.points) {
        const s = _scalarStr(p);
        if (s) {
          points.push(s); // empty-string scalar → dropped (no information)
        } else if (p && typeof p === 'object' && !Array.isArray(p)) {
          const e = _entryTexts(p);
          if (!e) continue;
          points.push(e.s ? `${e.t} (${e.s})` : e.t);
        }
        // non-scalar non-object (null/array) → dropped
      }
      return { t, s: _nonEmptyStr(col.s), icon: _nonEmptyStr(col.icon), points };
    };
    const left = parseCol(spec.left);
    const right = parseCol(spec.right);
    if (!left || !right) return null;
    return { type, title, cap, left, right };
  }

  if (type === 'kv') {
    if (!Array.isArray(spec.items)) return null;
    const items = [];
    for (const it of spec.items) {
      const e = _kvEntry(it);
      if (e) items.push(e);
    }
    if (items.length === 0) return null;
    return { type, title, cap, items };
  }

  if (type === 'chart') {
    // chart stays strict apart from the count caps: labels and values are
    // position-aligned, so dropping "empty" entries would silently shift data.
    const kind = _nonEmptyStr(spec.kind);
    if (kind !== 'bar' && kind !== 'line') return null;
    const pointCap = lenient ? DEGRADE_MAX_CHART_POINTS : MAX_CHART_POINTS;
    if (!Array.isArray(spec.labels) || spec.labels.length === 0 || spec.labels.length > pointCap) return null;
    const labels = [];
    for (const l of spec.labels) {
      const s = _scalarStr(l);
      if (!s) return null;
      labels.push(s);
    }
    const hasSeries = spec.series !== undefined;
    const hasValues = spec.values !== undefined;
    if (hasSeries === hasValues) return null; // exactly one of series / values shorthand
    const parseValues = (raw) => {
      if (!Array.isArray(raw) || raw.length !== labels.length) return null;
      const out = [];
      for (const v of raw) {
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        out.push(v);
      }
      return out;
    };
    let series = [];
    if (hasValues) {
      const values = parseValues(spec.values);
      if (!values) return null;
      series = [{ label: null, values }];
    } else {
      const seriesCap = lenient ? DEGRADE_MAX_CHART_SERIES : MAX_CHART_SERIES;
      if (!Array.isArray(spec.series) || spec.series.length === 0 || spec.series.length > seriesCap) return null;
      for (const sr of spec.series) {
        if (!sr || typeof sr !== 'object' || Array.isArray(sr)) return null;
        const values = parseValues(sr.values);
        if (!values) return null;
        series.push({ label: _nonEmptyStr(sr.label), values });
      }
    }
    return { type, title, cap, kind, labels, series, unit: _nonEmptyStr(spec.unit) };
  }

  return null;
}

// Markdown body from an ALREADY-normalized card (no re-validation): the single
// downgrade generator shared by the strict public API and the degrade ladder.
function _fallbackMarkdownFrom(n) {
  const escCell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r/g, '').replace(/\n/g, ' ');
  let body = '';
  if (n.type === 'flow-h' || n.type === 'flow-v') {
    body = n.steps
      .map((st, idx) => (st.s ? `${idx + 1}. **${st.t}** — ${st.s}` : `${idx + 1}. **${st.t}**`))
      .join('\n');
  } else if (n.type === 'tree') {
    const lines = [`- **${n.root.t}**`];
    for (const ch of n.children) {
      lines.push(ch.s ? `  - ${ch.t} — ${ch.s}` : `  - ${ch.t}`);
    }
    body = lines.join('\n');
  } else if (n.type === 'compare') {
    const rows = Math.max(n.left.points.length, n.right.points.length);
    const lines = [`| ${escCell(n.left.t)} | ${escCell(n.right.t)} |`, '|---|---|'];
    for (let i = 0; i < rows; i++) {
      const l = i < n.left.points.length ? escCell(n.left.points[i]) : '';
      const r = i < n.right.points.length ? escCell(n.right.points[i]) : '';
      lines.push(`| ${l} | ${r} |`);
    }
    body = lines.join('\n');
  } else if (n.type === 'kv') {
    const lines = ['| Key | Value |', '|---|---|'];
    for (const it of n.items) {
      const v = it.s ? `${it.v} (${it.s})` : it.v;
      lines.push(`| ${escCell(it.k)} | ${escCell(v)} |`);
    }
    body = lines.join('\n');
  } else if (n.type === 'chart') {
    const unit = n.unit || '';
    const single = n.series.length === 1;
    const head = ['类别', ...n.series.map((sr, i) => sr.label || (single ? '值' : `系列 ${i + 1}`))];
    const lines = [
      `| ${head.map(escCell).join(' | ')} |`,
      `|${head.map(() => '---').join('|')}|`,
    ];
    for (let i = 0; i < n.labels.length; i++) {
      const cells = [n.labels[i], ...n.series.map((sr) => _fmtValue(sr.values[i], unit))];
      lines.push(`| ${cells.map(escCell).join(' | ')} |`);
    }
    body = lines.join('\n');
  }

  let out = '';
  if (n.title) out += `**${n.title}**\n\n`;
  out += body;
  if (n.cap) out += `\n\n> ${n.cap}`;
  return out;
}

export function uicardToFallbackMarkdown(rawOrObj) {
  let obj = rawOrObj;
  if (typeof rawOrObj === 'string') {
    try { obj = JSON.parse(rawOrObj); } catch (_) { return null; }
  }
  const n = _validateAndNormalize(obj);
  if (!n) return null;
  return _fallbackMarkdownFrom(n);
}

function _renderChart(n) {
  const N = n.labels.length;
  const S = n.series.length;
  const all = [];
  for (const sr of n.series) for (const v of sr.values) all.push(v);
  const minV = Math.min(...all);
  const maxV = Math.max(...all);
  let lo;
  let hi;
  if (n.kind === 'bar') {
    lo = Math.min(0, minV);
    hi = Math.max(0, maxV);
    if (lo === hi) hi = lo + 1;
  } else if (minV === maxV) {
    const pad = Math.abs(minV) > 0 ? Math.abs(minV) * 0.15 : 1;
    lo = minV - pad;
    hi = maxV + pad;
  } else {
    const pad = (maxV - minV) * 0.12;
    lo = minV - pad;
    hi = maxV + pad;
  }
  const scale = _niceScale(lo, hi);
  const span = scale.hi - scale.lo;
  const yOf = (v) => ((scale.hi - v) / span) * 100;
  const slot = 100 / N;
  const unit = n.unit || '';
  const svgParts = [];
  for (const t of scale.ticks) {
    const y = yOf(t).toFixed(2);
    svgParts.push(`<line class="nf-chart-grid" x1="0" x2="100" y1="${y}" y2="${y}" vector-effect="non-scaling-stroke"/>`);
  }
  if (scale.lo < 0 && scale.hi > 0) {
    const zy = yOf(0).toFixed(2);
    svgParts.push(`<line class="nf-chart-zero" x1="0" x2="100" y1="${zy}" y2="${zy}" vector-effect="non-scaling-stroke"/>`);
  }
  // Positioned chart marks use <div>, not <span>: sanitizeMarkdownHtml only keeps
  // left/right/top/bottom for non-span elements (span style whitelist is color/
  // weight/decoration), so a positioned <span> loses left/top and stacks at 0,0.
  const yTicks = scale.ticks
    .map((t) => `<div class="nf-chart-ytick" style="top:${yOf(t).toFixed(2)}%">${_esc(_fmtTick(t, scale.digits))}</div>`)
    .join('');
  const overlay = [];
  const tipFor = (si, li, v) => {
    const sr = n.series[si];
    const sLabel = sr.label || (S > 1 ? `系列 ${si + 1}` : '');
    const base = `${n.labels[li]}: ${_fmtValue(v, unit)}`;
    return sLabel ? `${sLabel} · ${base}` : base;
  };
  const edgeClass = (li) => (N > 1 ? (li === 0 ? ' nf-chart-edge-l' : li === N - 1 ? ' nf-chart-edge-r' : '') : '');

  if (n.kind === 'bar') {
    const groupFrac = N <= 2 ? 0.36 : N <= 4 ? 0.56 : 0.68;
    const groupW = slot * groupFrac;
    const gapRatio = 0.18;
    const barW = groupW / (S + (S - 1) * gapRatio);
    const zeroY = yOf(0);
    const bars = [];
    for (let si = 0; si < S; si++) {
      for (let li = 0; li < N; li++) {
        const v = n.series[si].values[li];
        const yv = yOf(v);
        const top = Math.min(yv, zeroY);
        const h = Math.abs(yv - zeroY);
        const groupLeft = li * slot + (slot - groupW) / 2;
        const x = groupLeft + si * barW * (1 + gapRatio);
        const isMax = S === 1 && maxV > 0 && v === maxV;
        const dim = S === 1 && maxV > 0 && v !== maxV ? ' nf-chart-bar-dim' : '';
        bars.push(
          `<rect class="nf-chart-bar nf-chart-s${si + 1}${dim}" x="${x.toFixed(2)}" y="${top.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}"><title>${_esc(tipFor(si, li, v))}</title></rect>`
        );
        if (S === 1) {
          overlay.push(
            `<div class="nf-chart-vlabel nf-chart-s1${edgeClass(li)}${isMax ? ' nf-chart-vmax' : ''}" style="left:${(x + barW / 2).toFixed(2)}%;top:${top.toFixed(2)}%" title="${_esc(tipFor(si, li, v))}">${_esc(_fmtValue(v, unit))}</div>`
          );
        }
      }
    }
    svgParts.push(bars.join(''));
  } else {
    for (let si = 0; si < S; si++) {
      const pts = [];
      for (let li = 0; li < N; li++) {
        const v = n.series[si].values[li];
        const x = (li + 0.5) * slot;
        const y = yOf(v);
        const isMax = S === 1 && v === maxV;
        pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
        overlay.push(
          `<div class="nf-chart-dot nf-chart-s${si + 1}${isMax ? ' nf-chart-dot-max' : ''}" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%" title="${_esc(tipFor(si, li, v))}"></div>`
        );
        if (S === 1) {
          overlay.push(
            `<div class="nf-chart-vlabel nf-chart-s1${edgeClass(li)}${isMax ? ' nf-chart-vmax' : ''}" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%" title="${_esc(tipFor(si, li, v))}">${_esc(_fmtValue(v, unit))}</div>`
          );
        }
      }
      svgParts.push(`<polyline class="nf-chart-line nf-chart-s${si + 1}" points="${pts.join(' ')}" vector-effect="non-scaling-stroke"/>`);
    }
  }

  const xLabels = n.labels.map((l) => `<span class="nf-chart-xlabel" title="${_esc(l)}">${_esc(l)}</span>`).join('');
  const showLegend = S > 1 || !!n.series[0].label;
  const legend = showLegend
    ? `<div class="nf-chart-legend">${n.series
        .map((sr, i) => `<span class="nf-chart-legend-item"><i class="nf-chart-swatch nf-chart-s${i + 1}" aria-hidden="true"></i>${_esc(sr.label || `系列 ${i + 1}`)}</span>`)
        .join('')}</div>`
    : '';
  const aria = n.title ? `${n.title}（${n.kind === 'bar' ? '柱状图' : '折线图'}）` : n.kind === 'bar' ? '柱状图' : '折线图';
  return (
    `<div class="nf-chart nf-chart-${n.kind}" role="img" aria-label="${_esc(aria)}">` +
      `<div class="nf-chart-plot">` +
        `<div class="nf-chart-yaxis" aria-hidden="true">${yTicks}</div>` +
        `<svg class="nf-chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${svgParts.join('')}</svg>` +
        `<div class="nf-chart-overlay">${overlay.join('')}</div>` +
      `</div>` +
      `<div class="nf-chart-xaxis" style="--nf-chart-cols:${N}">${xLabels}</div>` +
      legend +
    `</div>`
  );
}

export function renderUiCard(rawJson) {
  const parsed = _parseFenceJson(rawJson);
  if (!parsed) return null;
  const n = _validateAndNormalize(parsed);
  if (!n) {
    // Degrade ladder: shape-valid but over a display cap → readable degraded
    // card instead of the silent code block. Anything else (unparseable JSON,
    // unknown type, broken shape) keeps the code-block fallback.
    const nl = _validateAndNormalize(parsed, true);
    if (!nl) return null;
    return {
      html: _renderDegraded(nl),
      type: nl.type,
      degraded: true,
      fallbackMarkdown: _fallbackMarkdownFrom(nl),
    };
  }

  let inner = '';
  if (n.type === 'flow-h') {
    const parts = [];
    n.steps.forEach((st, idx) => {
      if (idx > 0) parts.push(`<div class="nf-uicard-arrow" aria-hidden="true">${_arrowSvg(false)}</div>`);
      parts.push(
        `<div class="nf-uicard-step">` +
          `${_renderIcon(st.icon)}` +
          `<div class="nf-uicard-step-body">` +
            `<div class="nf-uicard-t">${_esc(st.t)}</div>` +
            (st.s ? `<div class="nf-uicard-s">${_esc(st.s)}</div>` : '') +
          `</div>` +
        `</div>`
      );
    });
    inner = `<div class="nf-uicard-flow-h">${parts.join('')}</div>`;
  } else if (n.type === 'flow-v') {
    const parts = [];
    n.steps.forEach((st, idx) => {
      if (idx > 0) parts.push(`<div class="nf-uicard-arrow" aria-hidden="true">${_arrowSvg(true)}</div>`);
      parts.push(
        `<div class="nf-uicard-step">` +
          `${_renderIcon(st.icon)}` +
          `<div class="nf-uicard-step-body">` +
            `<div class="nf-uicard-t">${_esc(st.t)}</div>` +
            (st.s ? `<div class="nf-uicard-s">${_esc(st.s)}</div>` : '') +
          `</div>` +
        `</div>`
      );
    });
    inner = `<div class="nf-uicard-flow-v">${parts.join('')}</div>`;
  } else if (n.type === 'tree') {
    const rootHtml =
      `<div class="nf-uicard-tree-root">` +
        `${_renderIcon(n.root.icon, true)}` +
        `<div class="nf-uicard-t">${_esc(n.root.t)}</div>` +
      `</div>`;
    const childrenHtml = n.children
      .map(
        (ch) =>
          `<div class="nf-uicard-tree-child">` +
            `${_renderIcon(ch.icon)}` +
            `<div class="nf-uicard-tree-child-body">` +
              `<div class="nf-uicard-t">${_esc(ch.t)}</div>` +
              (ch.s ? `<div class="nf-uicard-s">${_esc(ch.s)}</div>` : '') +
            `</div>` +
          `</div>`
      )
      .join('');
    inner = `${rootHtml}<div class="nf-uicard-tree-children">${childrenHtml}</div>`;
  } else if (n.type === 'compare') {
    const renderCol = (col, side) => {
      const pts = col.points.map((p) => `<li><span>${_esc(p)}</span></li>`).join('');
      return (
        `<div class="nf-uicard-col nf-uicard-col-${side}">` +
          `<div class="nf-uicard-col-head">` +
            `${_renderIcon(col.icon)}` +
            `<div>` +
              `<div class="nf-uicard-t">${_esc(col.t)}</div>` +
              (col.s ? `<div class="nf-uicard-s">${_esc(col.s)}</div>` : '') +
            `</div>` +
          `</div>` +
          (pts ? `<ul class="nf-uicard-points">${pts}</ul>` : '') +
        `</div>`
      );
    };
    inner = `<div class="nf-uicard-compare">${renderCol(n.left, 'left')}${renderCol(n.right, 'right')}</div>`;
  } else if (n.type === 'kv') {
    const itemsHtml = n.items
      .map(
        (it) =>
          `<div class="nf-uicard-kv-item">` +
            `<div class="nf-uicard-kv-k">${_esc(it.k)}</div>` +
            `<div class="nf-uicard-kv-v">${_esc(it.v)}</div>` +
            (it.s ? `<div class="nf-uicard-s">${_esc(it.s)}</div>` : '') +
          `</div>`
      )
      .join('');
    inner = `<div class="nf-uicard-kv">${itemsHtml}</div>`;
  } else if (n.type === 'chart') {
    inner = _renderChart(n);
  }

  const titleHtml = n.title ? `<div class="nf-uicard-title">${_esc(n.title)}</div>` : '';
  const capHtml = n.cap ? `<div class="nf-uicard-cap">${_esc(n.cap)}</div>` : '';
  const fallbackMarkdown = _fallbackMarkdownFrom(n);
  const html = `<div class="nf-uicard" data-uicard-type="${_esc(n.type)}">${titleHtml}${inner}${capHtml}</div>`;
  return { html, type: n.type, fallbackMarkdown };
}

// ── Degrade ladder (#5672) ────────────────────────────────────────────────
// Shape-valid payload over a display cap → readable list/table inside the same
// card chrome + an explicit degrade note (明确的降级信号), instead of the silent
// raw-JSON code block the author saw on 2026-12-21 (7-day flow + trailing empty
// placeholder step). Only flow / compare / chart carry display caps (tree and
// kv are uncapped, so they can never enter this ladder); charts degrade to the
// same table shape the text channels show, flows to an ordered list.

function _degradeNote(n) {
  const parts = [];
  let tail;
  if (n.type === 'flow-h' || n.type === 'flow-v') {
    parts.push(`流程 ${n.steps.length} 步 > ${MAX_FLOW_STEPS} 步上限`);
    tail = '已改为列表';
  } else if (n.type === 'compare') {
    const over = Math.max(n.left.points.length, n.right.points.length);
    parts.push(`对比每列 ${over} 点 > ${MAX_COMPARE_POINTS} 点上限`);
    tail = '已改为表格';
  } else if (n.type === 'chart') {
    if (n.labels.length > MAX_CHART_POINTS) parts.push(`类目 ${n.labels.length} 个 > ${MAX_CHART_POINTS} 个上限`);
    if (n.series.length > MAX_CHART_SERIES) parts.push(`系列 ${n.series.length} 个 > ${MAX_CHART_SERIES} 个上限`);
    tail = '已改为表格';
  }
  return parts.length ? `卡片降级显示：${parts.join('，')}，${tail}` : '卡片降级显示';
}

function _degradedTable(head, rows) {
  const th = head.map((h) => `<th>${_esc(h)}</th>`).join('');
  const trs = rows
    .map((r) => `<tr>${r.map((c) => `<td>${_esc(c)}</td>`).join('')}</tr>`)
    .join('');
  return `<table class="nf-uicard-degraded-table"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`;
}

function _renderDegraded(n) {
  let body = '';
  if (n.type === 'flow-h' || n.type === 'flow-v') {
    body =
      `<ol class="nf-uicard-degraded-list">` +
      n.steps
        .map(
          (st) =>
            `<li>` +
              `<span class="nf-uicard-t">${_esc(st.t)}</span>` +
              (st.s ? `<span class="nf-uicard-s">${_esc(st.s)}</span>` : '') +
            `</li>`
        )
        .join('') +
      `</ol>`;
  } else if (n.type === 'compare') {
    const rows = Math.max(n.left.points.length, n.right.points.length);
    const table = [];
    for (let i = 0; i < rows; i++) {
      table.push([
        i < n.left.points.length ? n.left.points[i] : '',
        i < n.right.points.length ? n.right.points[i] : '',
      ]);
    }
    body = _degradedTable([n.left.t, n.right.t], table);
  } else if (n.type === 'chart') {
    const unit = n.unit || '';
    const single = n.series.length === 1;
    const head = ['类别', ...n.series.map((sr, i) => sr.label || (single ? '值' : `系列 ${i + 1}`))];
    const rows = n.labels.map((lab, i) => [lab, ...n.series.map((sr) => _fmtValue(sr.values[i], unit))]);
    body = _degradedTable(head, rows);
  }

  const titleHtml = n.title ? `<div class="nf-uicard-title">${_esc(n.title)}</div>` : '';
  const noteHtml = `<div class="nf-uicard-cap nf-uicard-degraded-note">${_esc(_degradeNote(n))}</div>`;
  const capHtml = n.cap ? `<div class="nf-uicard-cap">${_esc(n.cap)}</div>` : '';
  return `<div class="nf-uicard nf-uicard-degraded" data-uicard-type="${_esc(n.type)}">${titleHtml}${body}${noteHtml}${capHtml}</div>`;
}
