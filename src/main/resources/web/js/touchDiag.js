// touchDiag.js — nf-touchdiag 真机触控取证探针（iOS 输入框内滚批 2026-12-14）。
//
// 定位：**诊断工具，不是产品功能**。作者报障「iPhone 上输入框里的字滚不动（键盘
// 收起后也滚不动）」在所有桌面仿真引擎里都复现不了 —— 真机事实缺口只能由真机
// 日志补。本探针随热更上线，作者在 iPhone 上打开 `…#nf-touchdiag` 后正常复现一次，
// 面板里一键复制 JSON 回传，即得取证记录。
//
// 🔴 零副作用契约（本模块的硬门）：
//   · URL hash 不含 `nf-touchdiag` ⇒ 模块体一行不执行（入口侧动态 import 也只在该
//     hash 下发起，见 main.js）—— 不挂监听、不打补丁、不建 DOM、不发请求。
//   · 激活后的全部取证都是**旁观**：监听一律走默认 passive 语义（本模块自己永不
//     preventDefault / stopPropagation），preventDefault 归因靠包一层
//     `Event.prototype.preventDefault`（只在记录里写栈，不改变任何行为）。
//   · 面板 DOM 独立挂 body 末尾，固定右上角小盒，不碰产品树。
//
// 记录面（作者批的取证清单全覆盖）：
//   e  = touch/pointer 事件：类型、手势 id、目标链（composedPath 前 5 环）、坐标、
//        触点数、cancelable、我方监听时刻的 defaultPrevented。
//   pd = 任何 JS 对 touch/pointer 事件调用 preventDefault 的**归因记录**（调用栈
//        截短 —— 真机上「document 级非 passive touchmove 是否吃了竖向拖动」直接
//        看这条）。
//   s  = 快照（touchstart / touchend / vv-resize / vv-scroll / focus / blur）：
//        #input 的 scrollTop（手势前后对照）· scrollH/clientH · computed
//        overflow-y · 字号 · 选区 · activeElement · #input 及包裹链 touch-action ·
//        visualViewport 的 scale / offsetTop / offsetLeft / width / height / pageTop。
//   m  = 作者手按「标记」按钮的人工注记（「现在滚不动了」这类事实锚点）。
//
// 控制台面：window.__nfTouchDiag = { dump(), clear() }（自动化/作者控制台同一入口）；
// 面板按钮：复制 JSON（clipboard + execCommand 双腿）/ 清空 / 标记 / 折叠。

 

const TAG = 'nf-touchdiag';
const PANEL_ID = 'nf-touchdiag-panel';
const RING_CAP = 600;
const PANEL_LINES = 7;

/** @returns {boolean} hash 命中即激活（`#nf-touchdiag` 出现在 hash 任意位置）。 */
function activated() {
  try { return /nf-touchdiag/.test(String(location.hash || '')); } catch { return false; }
}

if (!activated()) {
  // 零副作用：默认态模块体到此为止。
   
  if (typeof console !== 'undefined' && console.debug) console.debug('[touchDiag] off (hash 未命中) — 零挂载');
} else {
  main();
}

function main() {
  if (window.__nfTouchDiag) return; // 幂等（dev 热载重复 import 防御）

  /** @type {Array<object>} 环形记录缓冲 */
  const records = [];
  let gestureId = 0;
  let t0 = performance.now();
  let dropped = 0;
  let nativePDToString = null;

  const now = () => Math.round(performance.now() - t0);

  /** 元素短标签：`textarea#input` / `div.att-strip-atts.aa`（前 2 个类）。 */
  function tagOf(el) {
    try {
      if (!el || el.nodeType !== 1) return String(el && el.nodeName) || 'null';
      const id = el.id ? '#' + el.id : '';
      let cls = '';
      if (typeof el.className === 'string' && el.className) {
        cls = '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
      }
      return el.tagName.toLowerCase() + id + cls;
    } catch { return '?'; }
  }

  /** composedPath 前 5 环 → 'textarea#input ‹ #input-wrap ‹ …' */
  function pathOf(e) {
    try {
      const p = e.composedPath ? e.composedPath() : [];
      const parts = p.filter((n) => n && n.nodeType === 1).slice(0, 5).map(tagOf);
      return parts.join(' ‹ ') || tagOf(e.target);
    } catch { return '?'; }
  }

  function push(rec) {
    if (records.length >= RING_CAP) { records.shift(); dropped++; }
    records.push(rec);
    schedulePanel();
  }

  // ── preventDefault 归因补丁（只在激活态生效；不改任何行为） ──
  const nativePD = Event.prototype.preventDefault;
  nativePDToString = nativePD.toString();
  Event.prototype.preventDefault = function nfTouchDiagPatched() {
    try {
      const ty = this && this.type;
      if (ty && /^(touch|pointer)/.test(ty)) {
        push({
          k: 'pd', t: now(), ev: ty,
          tgt: tagOf(this.target),
          stack: shortStack(new Error().stack),
        });
      }
    } catch { /* 记录失败不影响原行为 */ }
     
    return nativePD.apply(this, arguments);
  };

  /** 调用栈截短：跳过补丁自身两帧，取前 3 个业务帧、每帧压到 `file:line:col`。 */
  function shortStack(stack) {
    try {
      return String(stack || '').split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('at ') && !l.includes('nfTouchDiagPatched'))
        .slice(0, 3)
        .map((l) => l.replace(/^at\s+/, '').replace(/\?v=[0-9a-f]+/, ''))
        .join(' | ');
    } catch { return '?'; }
  }

  // ── 快照面（作者批清单） ──
  const TA_SEL = '#input';
  const CHAIN = ['#input', '#input-wrap', '#input-bar', '#input-area'];

  function vvSnap() {
    const vv = window.visualViewport;
    if (!vv) return null;
    return {
      scale: +vv.scale.toFixed(4),
      offsetTop: Math.round(vv.offsetTop),
      offsetLeft: Math.round(vv.offsetLeft),
      w: Math.round(vv.width),
      h: Math.round(vv.height),
      pageTop: Math.round(vv.pageTop),
    };
  }

  function taSnap() {
    const ta = document.querySelector(TA_SEL);
    if (!ta) return { missing: true };
    const cs = getComputedStyle(ta);
    return {
      scrollTop: Math.round(ta.scrollTop),
      scrollH: ta.scrollHeight,
      clientH: ta.clientHeight,
      ovy: cs.overflowY,
      ovyInline: ta.style.overflowY || null,
      font: cs.fontSize,
      sel: (typeof ta.selectionStart === 'number')
        ? `${ta.selectionStart}-${ta.selectionEnd}`
        : null,
      focused: document.activeElement === ta,
    };
  }

  function chainSnap() {
    const out = {};
    for (const sel of CHAIN) {
      const el = document.querySelector(sel);
      try { out[sel] = el ? getComputedStyle(el).touchAction : null; } catch { out[sel] = '?'; }
    }
    return out;
  }

  function snapshot(evName) {
    return {
      k: 's', t: now(), ev: evName,
      ta: taSnap(),
      vv: vvSnap(),
      ae: tagOf(document.activeElement),
      touchAction: chainSnap(),
    };
  }

  // ── 事件监听（全程默认 passive 语义，永不干预） ──
  // selectstart / contextmenu = 2026-12-15 作者线索批补录面：「点文字先来触感反馈，
  // 而不是滚动文字」⇒ iOS 文本交互在非聚焦 textarea 上把触摸起手认领为选词/光标
  // 拖动。真机 JSON 里出现 selectstart / contextmenu（长按菜单）即坐实该路径。
  const WATCH = ['touchstart', 'touchmove', 'touchend', 'touchcancel',
    'pointerdown', 'pointermove', 'pointerup', 'pointercancel',
    'selectstart', 'contextmenu'];

  function onTouch(e) {
    const isTouch = e.type.indexOf('touch') === 0;
    if (e.type === 'touchstart') gestureId++;
    const t = e.changedTouches && e.changedTouches[0];
    push({
      k: 'e', t: now(), ev: e.type, g: gestureId,
      tgt: pathOf(e),
      x: t ? Math.round(t.clientX) : (e.clientX != null ? Math.round(e.clientX) : null),
      y: t ? Math.round(t.clientY) : (e.clientY != null ? Math.round(e.clientY) : null),
      n: e.touches ? e.touches.length : null,
      c: e.cancelable === true,
      dp: e.defaultPrevented === true,
    });
    if (e.type === 'touchstart') push(snapshot('touchstart'));
    if (e.type === 'touchend' || e.type === 'touchcancel') push(snapshot(e.type));
  }

  for (const ty of WATCH) {
    document.addEventListener(ty, onTouch, { capture: true });
  }
  // 选区变化（iOS 选词手势起手的直接痕迹）——节流 300ms 防刷屏，仍走同一环形缓冲。
  let lastSelChange = 0;
  document.addEventListener('selectionchange', () => {
    const n = now();
    if (n - lastSelChange < 300) return;
    lastSelChange = n;
    push(snapshot('selectionchange'));
  }, { passive: true });

  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener('resize', () => push(snapshot('vv-resize')), { passive: true });
    vv.addEventListener('scroll', () => push(snapshot('vv-scroll')), { passive: true });
  }
  document.addEventListener('focusin', () => push(snapshot('focusin')), true);
  document.addEventListener('focusout', () => push(snapshot('focusout')), true);
  // 注意：首次快照不放这里 —— push → schedulePanel 会读面板变量（TDZ），必须等
  // 面板装配完（见 main() 尾部）。事件回调都是异步派发，天然晚于装配，无此问题。

  // ── 面板 ──
  const panel = document.createElement('div');
  panel.id = PANEL_ID;
  panel.setAttribute('data-nf-touchdiag', 'panel');
  panel.style.cssText = 'position:fixed;top:env(safe-area-inset-top,0px);right:0;z-index:2147483000;'
    + 'max-width:78vw;background:rgba(12,14,16,.92);color:#d6e2d6;font:10px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;'
    + 'border:1px solid rgba(120,200,140,.45);border-radius:8px 0 0 8px;padding:6px 8px;'
    + 'box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;user-select:none;-webkit-user-select:none;';
  panel.innerHTML = ''
    + '<div id="nf-touchdiag-head" style="display:flex;gap:6px;align-items:center;white-space:nowrap;">'
    + '<b style="color:#7ee787;">' + TAG + '</b>'
    + '<span id="nf-touchdiag-live" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;"></span>'
    + '</div>'
    + '<div id="nf-touchdiag-body" style="margin-top:4px;display:flex;flex-direction:column;gap:1px;"></div>'
    + '<div id="nf-touchdiag-btns" style="display:flex;gap:4px;margin-top:5px;">'
    + '<button data-act="copy" style="flex:1;font:inherit;color:#0b0f0c;background:#7ee787;border:0;border-radius:4px;padding:3px 0;">复制JSON</button>'
    + '<button data-act="mark" style="flex:1;font:inherit;color:#e6c07b;background:#3a3223;border:0;border-radius:4px;padding:3px 0;">标记</button>'
    + '<button data-act="clear" style="flex:1;font:inherit;color:#d6e2d6;background:#2a2f33;border:0;border-radius:4px;padding:3px 0;">清空</button>'
    + '<button data-act="fold" style="width:34px;font:inherit;color:#d6e2d6;background:#2a2f33;border:0;border-radius:4px;padding:3px 0;">收起</button>'
    + '</div>';
  document.body.appendChild(panel);

  const live = panel.querySelector('#nf-touchdiag-live');
  const body = panel.querySelector('#nf-touchdiag-body');
  let folded = false;
  let panelTimer = 0;

  function fmt(rec) {
    if (rec.k === 'pd') return `PD ${rec.ev} ←${rec.tgt} ⇐${rec.stack || '?'}`;
    if (rec.k === 'm') return `★标记 ${rec.note}`;
    if (rec.k === 's') {
      const ta = rec.ta && !rec.ta.missing
        ? `st${rec.ta.scrollTop}/${Math.max(0, rec.ta.scrollH - rec.ta.clientH)} ${rec.ta.ovy} ${rec.ta.font}${rec.ta.focused ? ' ⌁' : ''}`
        : 'ta?';
      const v = rec.vv ? `vv s${rec.vv.scale} oy${rec.vv.offsetTop} h${rec.vv.h}` : 'vv?';
      return `${rec.ev} ${ta} ${v} ae=${rec.ae}`;
    }
    return `${rec.ev} g${rec.g} ${rec.tgt} (${rec.x},${rec.y})${rec.n != null ? ' n' + rec.n : ''}${rec.c ? ' c✓' : ''}${rec.dp ? ' DP!' : ''}`;
  }

  function schedulePanel() {
    if (panelTimer) return;
    panelTimer = requestAnimationFrame(() => {
      panelTimer = 0;
      renderPanel();
    });
  }

  function renderPanel() {
    try {
      const last = records[records.length - 1];
      const v = vvSnap();
      live.textContent = `#${records.length}${dropped ? '(-' + dropped + ')' : ''} `
        + (v ? `s${v.scale} oy${v.offsetTop} h${v.h}` : 'vv?')
        + ' · ' + (last ? fmt(last).slice(0, 60) : '');
      if (folded) { body.style.display = 'none'; return; }
      body.style.display = 'flex';
      const tail = records.slice(-PANEL_LINES);
      body.textContent = '';
      for (const rec of tail) {
        const line = document.createElement('div');
        line.textContent = `+${rec.t}ms ${fmt(rec).slice(0, 110)}`;
        line.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:'
          + (rec.k === 'pd' ? '#ff9d9d' : rec.k === 'm' ? '#e6c07b' : rec.k === 's' ? '#9ecbff' : '#c9d4c9') + ';';
        body.appendChild(line);
      }
    } catch { /* 面板渲染失败不影响记录 */ }
  }

  panel.addEventListener('click', (e) => {
    const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
    if (!act) return;
    e.stopPropagation();
    if (act === 'copy') copyJSON();
    if (act === 'mark') push({ k: 'm', t: now(), note: `标记@${new Date().toISOString().slice(11, 19)}` });
    if (act === 'clear') { records.length = 0; dropped = 0; push(snapshot('cleared')); }
    if (act === 'fold') {
      folded = !folded;
      panel.querySelector('[data-act="fold"]').textContent = folded ? '展开' : '收起';
      renderPanel();
    }
  });

  /** 复制 JSON：clipboard API 优先（https / localhost），execCommand 兜底（LAN http）。 */
  function copyJSON() {
    const text = dumpText();
    const done = () => { live.textContent = '已复制 ' + records.length + ' 条'; };
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(ta);
        ta.select();
        const okExec = document.execCommand && document.execCommand('copy');
        ta.remove();
        live.textContent = okExec ? '已复制(execCommand)' : '复制失败—用控制台 __nfTouchDiag.dump()';
      } catch { live.textContent = '复制失败—用控制台 __nfTouchDiag.dump()'; }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  }

  function dumpText() {
    return JSON.stringify({
      meta: {
        tag: TAG, at: new Date().toISOString(),
        href: String(location.href), ua: navigator.userAgent,
        dpr: window.devicePixelRatio, dropped,
        pdPatched: String(Event.prototype.preventDefault) !== nativePDToString,
      },
      records,
    });
  }

  window.__nfTouchDiag = {
    dump: () => JSON.parse(dumpText()),
    clear: () => { records.length = 0; dropped = 0; push(snapshot('cleared')); },
    mark: (note) => push({ k: 'm', t: now(), note: String(note || '手动标记') }),
  };

  renderPanel();
  push(snapshot('boot'));
  console.debug(`[${TAG}] active — ${records.length} 条记录，面板右上角；复制 JSON 回传即可`);
}
