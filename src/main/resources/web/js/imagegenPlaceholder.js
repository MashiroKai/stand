// imagegenPlaceholder.js — GenerateImage 调用期间的占位图片框（#5217）。
//
// 占位框 = `.pop-media-flat` 同几何（220px 宽、1024×1024 正方形、圆角/阴影/
// 深底沿用既有样式），加载动效 = 作者选定的 D1 涟漪点阵：
//   · 11×11 网格（约 12% 缺位）+ 抖动坐标 / 随机点径 0.65–2.75 / 随机亮度
//     0.42–1.0 —— 参数与候选交付 `cand-d1` 同口径（seed 101）；
//   · 径向涟漪从「波源」向外扩散：波源每次 GenerateImage 调用随机生成（四边
//     ≥10% 边距、避开中心 12% 半径圆），种子在占位框创建时生成并挂在框元素
//     `data-ig-seed / data-ig-wave-x / data-ig-wave-y` 上；同一元素重复读取稳定
//     （重渲染 / 主题切换不换波源）；
//   · 动画用 rAF 逐帧写 opacity / transform（只动这两项），仅在 `--accent`
//     主题令牌上着色；离屏（IntersectionObserver）或页面不可见时暂停，
//     `prefers-reduced-motion: reduce` 下静态定格（scale .92 / opacity o*.55）。
//
// 纯逻辑（种子/点阵/脉冲）可在 Node 中直接 import 做单测；DOM 构建只在
// 浏览器函数调用时触碰 document。

export const PH_SIZE = 220;
/** D1 涟漪周期（秒）与波速（秒/像素）—— 来自候选 D1：1.8s 一圈、105.3 px/s。 */
export const PH_PERIOD = 1.8;
export const PH_TRAVEL_S_PER_PX = 0.0095;
/** 波源位置约束（单位正方形归一化坐标）。 */
export const WAVE_MARGIN = 0.10;
export const CENTER_CLEAR_RADIUS = 0.12;

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 工具 label 是否属于 GenerateImage（后端 label = `GenerateImage("...")`，
 * toolCallDetected 阶段可能只有裸工具名）。
 * @param {unknown} label
 * @returns {boolean}
 */
export function isGenerateImageLabel(label) {
  if (typeof label !== 'string') return false;
  return label.split('(')[0].split('\n')[0].trim() === 'GenerateImage';
}

/**
 * 波源是否满足约束：距四边 ≥10% 边距，且不在中心 12% 半径圆内。
 * @param {number} x 归一化 0..1
 * @param {number} y 归一化 0..1
 * @returns {boolean}
 */
export function isValidWavePoint(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (x < WAVE_MARGIN || x > 1 - WAVE_MARGIN) return false;
  if (y < WAVE_MARGIN || y > 1 - WAVE_MARGIN) return false;
  return Math.hypot(x - 0.5, y - 0.5) >= CENTER_CLEAR_RADIUS;
}

/** @param {number} seed */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {number} v */
function round4(v) {
  return Math.round(v * 10000) / 10000;
}

/**
 * 生成一个 uint32 种子（非 0，便于 data 属性判空）。
 * @param {() => number} [rng]
 * @returns {number}
 */
export function seedFromRandom(rng = Math.random) {
  const v = Math.floor(rng() * 0x100000000) >>> 0;
  return v === 0 ? 1 : v;
}

/**
 * 种子 → 波源坐标（确定性；拒绝采样直到满足约束）。坐标单位 = 框宽/高的归一化比值。
 * @param {number} seed
 * @returns {{ x: number, y: number }}
 */
export function wavePointFromSeed(seed) {
  const r = mulberry32(seed >>> 0);
  const span = 1 - 2 * WAVE_MARGIN;
  for (let i = 0; i < 64; i++) {
    const x = round4(WAVE_MARGIN + r() * span);
    const y = round4(WAVE_MARGIN + r() * span);
    if (isValidWavePoint(x, y)) return { x, y };
  }
  // 理论兜底（64 次拒绝采样几乎永不触发）：种子决定的圆上合法点。
  const angle = ((seed >>> 0) % 360) * (Math.PI / 180);
  const rad = 0.28;
  return {
    x: round4(0.5 + Math.cos(angle) * rad),
    y: round4(0.5 + Math.sin(angle) * rad),
  };
}

/**
 * 读取/生成占位框元素的波源种子；种子与坐标挂在 `data-ig-*` 上，重复读取稳定。
 * @param {any} el 带 dataset 的元素（单测可用 `{ dataset: {} }`）
 * @param {() => number} [rng]
 * @returns {{ seed: number, x: number, y: number }}
 */
export function ensureWaveSeed(el, rng = Math.random) {
  const ds = el.dataset || (el.dataset = {});
  let seed = 0;
  if (ds.igSeed != null && /^\d+$/.test(String(ds.igSeed))) seed = Number(ds.igSeed) >>> 0;
  if (!seed) {
    seed = seedFromRandom(rng);
    ds.igSeed = String(seed);
  }
  const point = wavePointFromSeed(seed);
  ds.igWaveX = String(point.x);
  ds.igWaveY = String(point.y);
  return { seed, x: point.x, y: point.y };
}

/**
 * D1 点阵（固定种子 101，几何与候选一致）。
 * @param {number} sxNorm 波源 x（0..1）
 * @param {number} syNorm 波源 y（0..1）
 * @returns {{ x: number, y: number, r: number, o: number, peak: number }[]}
 */
export function buildDotField(sxNorm, syNorm) {
  const r = mulberry32(101);
  const sx = sxNorm * PH_SIZE;
  const sy = syNorm * PH_SIZE;
  /** @type {{ x: number, y: number, r: number, o: number, peak: number }[]} */
  const dots = [];
  for (let gy = 0; gy < 11; gy++) {
    for (let gx = 0; gx < 11; gx++) {
      if (r() < 0.12) continue;
      const x = 10 + gx * 20 + (r() - 0.5) * 8;
      const y = 10 + gy * 20 + (r() - 0.5) * 8;
      const rad = +(0.65 + Math.pow(r(), 1.3) * 2.1).toFixed(2);
      const dist = Math.hypot(x - sx, y - sy);
      const peak = (dist * PH_TRAVEL_S_PER_PX) % PH_PERIOD;
      const o = +(0.42 + r() * 0.58).toFixed(2);
      dots.push({ x, y, r: rad, o, peak });
    }
  }
  return dots;
}

/**
 * 涟漪脉冲：t 时刻相对波峰时刻 peak 的亮度/尺寸权重 0..1（波峰 = 1）。
 * @param {number} tSeconds 动画累计秒
 * @param {number} peak 波峰到达该点的时刻（秒）
 * @returns {number}
 */
export function rippleWeight(tSeconds, peak) {
  let u = ((tSeconds - peak) / PH_PERIOD + 0.5) % 1;
  if (u < 0) u += 1;
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
}

/**
 * 权重 → D1 关键帧值（0.06/o、scale .5/1.15）。
 * @param {number} weight
 * @param {number} o 点的最大不透明度
 * @returns {{ opacity: number, scale: number }}
 */
export function dotVisual(weight, o) {
  return {
    opacity: +(0.06 + (o - 0.06) * weight).toFixed(3),
    scale: +(0.5 + 0.65 * weight).toFixed(3),
  };
}

/**
 * @typedef {{ el: SVGCircleElement, o: number, peak: number }} DotNode
 * @typedef {{ box: HTMLElement, dots: DotNode[], stop: () => void, dispose: () => void }} PlaceholderState
 */

/** @type {WeakMap<Element, PlaceholderState>} */
const STATES = new WeakMap();
/** @type {WeakMap<Element, HTMLElement>} */
const OWNERS = new WeakMap();

/**
 * 构建占位行 DOM（不启动动画，由 ensure/start 接管）。
 * @param {{ document?: Document, rng?: () => number }} [opts]
 * @returns {HTMLElement}
 */
export function createImagegenPlaceholderRow(opts = {}) {
  const doc = opts.document || document;
  const row = doc.createElement('div');
  row.className = 'row pop-artifact nf-igph-row';
  row.dataset.igPlaceholder = '1';
  const group = doc.createElement('div');
  group.className = 'pop-group';
  const box = doc.createElement('div');
  box.className = 'pop-media-flat nf-igph';
  box.dataset.igState = 'loading';
  box.style.width = PH_SIZE + 'px';
  box.style.aspectRatio = '1024 / 1024';
  const fx = doc.createElement('div');
  fx.className = 'nf-igph-fx fx-d1';
  box.appendChild(fx);
  group.appendChild(box);
  row.appendChild(group);

  const seed = ensureWaveSeed(box, opts.rng);
  const dots = buildDotField(seed.x, seed.y);
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${PH_SIZE} ${PH_SIZE}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  svg.setAttribute('aria-hidden', 'true');
  /** @type {DotNode[]} */
  const nodes = [];
  for (const d of dots) {
    const el = /** @type {SVGCircleElement} */ (doc.createElementNS(SVG_NS, 'circle'));
    el.setAttribute('class', 'nf-igph-dot');
    el.setAttribute('cx', d.x.toFixed(1));
    el.setAttribute('cy', d.y.toFixed(1));
    el.setAttribute('r', String(d.r));
    el.style.setProperty('--o', String(d.o));
    el.style.opacity = String(+(d.o * 0.55).toFixed(3));
    el.style.transform = 'scale(0.92)';
    svg.appendChild(el);
    nodes.push({ el, o: d.o, peak: d.peak });
  }
  fx.appendChild(svg);
  STATES.set(box, { box, dots: nodes, stop: () => {}, dispose: () => {} });
  return row;
}

/**
 * 启动占位框的 rAF 涟漪动画（含 reduced-motion 静态降级、离屏/不可见暂停）。
 * @param {Element} box 占位框元素（`.nf-igph`）
 * @returns {void}
 */
export function startImagegenPlaceholder(box) {
  const st = STATES.get(box);
  if (!st) return;
  const el = /** @type {HTMLElement} */ (box);
  const doc = el.ownerDocument;
  const win = doc.defaultView || window;
  const mq = typeof win.matchMedia === 'function'
    ? win.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  let elapsed = 0;
  let lastTs = 0;
  let raf = 0;
  let running = false;
  let onScreen = true;
  let disposed = false;

  /** @param {number} t */
  const applyLive = (t) => {
    for (const d of st.dots) {
      const vis = dotVisual(rippleWeight(t, d.peak), d.o);
      d.el.style.opacity = String(vis.opacity);
      d.el.style.transform = 'scale(' + vis.scale + ')';
    }
  };
  const applyStatic = () => {
    for (const d of st.dots) {
      d.el.style.opacity = String(+(d.o * 0.55).toFixed(3));
      d.el.style.transform = 'scale(0.92)';
    }
  };
  /** @param {string} v */
  const setMotion = (v) => { el.dataset.igMotion = v; };

  /** @param {number} ts */
  const tick = (ts) => {
    if (disposed) return;
    if (!el.isConnected) {
      running = false;
      raf = 0;
      lastTs = 0;
      setMotion('stopped');
      return;
    }
    if (lastTs) elapsed += Math.max(0, ts - lastTs) / 1000;
    lastTs = ts;
    applyLive(elapsed);
    if (running) raf = win.requestAnimationFrame(tick);
  };
  const stop = () => {
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
    lastTs = 0;
    running = false;
  };
  const start = () => {
    if (disposed || running) return;
    if (mq && mq.matches) {
      applyStatic();
      setMotion('static');
      return;
    }
    if (!onScreen || doc.hidden) {
      setMotion('paused');
      return;
    }
    running = true;
    lastTs = 0;
    setMotion('running');
    raf = win.requestAnimationFrame(tick);
  };
  const pause = () => {
    stop();
    if (disposed) return;
    if (mq && mq.matches) setMotion('static');
    else if (el.isConnected) setMotion('paused');
  };

  /** @type {IntersectionObserver | null} */
  let io = null;
  if (typeof win.IntersectionObserver === 'function') {
    io = new win.IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      onScreen = !!(entry && entry.isIntersecting);
      if (onScreen) start();
      else pause();
    });
    io.observe(el);
  }
  const onVis = () => { if (doc.hidden) pause(); else start(); };
  doc.addEventListener('visibilitychange', onVis);
  const onMq = () => {
    if (mq && mq.matches) {
      stop();
      applyStatic();
      setMotion('static');
    } else {
      start();
    }
  };
  if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);

  st.stop = stop;
  st.dispose = () => {
    if (disposed) return;
    disposed = true;
    stop();
    if (io) io.disconnect();
    doc.removeEventListener('visibilitychange', onVis);
    if (mq && typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onMq);
    STATES.delete(el);
  };
  start();
}

/**
 * 为 pending 工具行确保挂有一张占位图片框（幂等；行节点已被移走则重建）。
 * @param {Element} row pending 工具行（`.row.tool`）
 * @param {{ document?: Document, rng?: () => number }} [opts]
 * @returns {HTMLElement}
 */
export function ensureImagegenPlaceholder(row, opts = {}) {
  const cur = OWNERS.get(row);
  if (cur && cur.isConnected) return cur;
  const ph = createImagegenPlaceholderRow(opts);
  OWNERS.set(row, ph);
  if (row.parentNode) row.parentNode.insertBefore(ph, row.nextSibling);
  const box = ph.querySelector('.nf-igph');
  if (box) startImagegenPlaceholder(box);
  return ph;
}

/**
 * 移除 pending 工具行的占位图片框并停掉动画（完成/失败面统一收口）。
 * @param {Element | null | undefined} row
 * @returns {void}
 */
export function removeImagegenPlaceholder(row) {
  if (!row) return;
  const ph = OWNERS.get(row);
  OWNERS.delete(row);
  if (!ph) return;
  const box = ph.querySelector('.nf-igph');
  if (box) {
    const st = STATES.get(box);
    if (st) st.dispose();
  }
  if (ph.parentNode) ph.parentNode.removeChild(ph);
}
