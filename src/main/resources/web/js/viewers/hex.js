// viewers/hex.js — 十六进制预览（插件系统 SPEC M1 · 裁定 Q10 回落链第三档）。
//
// 默认回落链：插件 viewer → 内置 viewer（按扩展名）→ 文本阅读 → **十六进制预览**
// → 下载卡。本件只承担二进制未知类型的只读预览：取前 4KB 字节按 16 字节一行
// 渲染（偏移 + hex + ASCII），不提供编辑/写回；下载链接走同一字节 URL（票据/blobs
// 账本，nfViewerUrl 单源，本文件不直接调用 ticket 助手）。

import { t } from '../i18n.js';
import { nfViewerUrl } from '../nfFileCache.js';
import { renderCanvasError } from '../canvasNotify.js';

const PREVIEW_BYTES = 4096;

function bytesToHexDump(bytes) {
  const lines = [];
  const limit = Math.min(bytes.length, PREVIEW_BYTES);
  for (let off = 0; off < limit; off += 16) {
    const end = Math.min(off + 16, limit);
    let hex = '';
    let ascii = '';
    for (let i = off; i < end; i++) {
      const b = bytes[i];
      hex += b.toString(16).padStart(2, '0') + ' ';
      ascii += (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.';
    }
    lines.push(off.toString(16).padStart(8, '0') + '  ' + hex.padEnd(48, ' ') + '  ' + ascii);
  }
  return lines.join('\n');
}

async function renderHex(pane, ctx) {
  pane.replaceChildren();
  const fileName = ctx.fileName || (ctx.absPath ? String(ctx.absPath).split(/[\\/]/).pop() : '') || 'BIN';
  const wrap = document.createElement('div');
  wrap.className = 'canvas-hex-wrap cv-safe-pad';
  const bar = document.createElement('div');
  bar.className = 'canvas-hex-bar';
  const hint = document.createElement('span');
  hint.dataset.cvHint = 'foot';
  hint.textContent = t('plugins.viewerHexHint');
  bar.appendChild(hint);
  const dump = document.createElement('pre');
  dump.className = 'canvas-hex-dump';
  wrap.appendChild(bar);
  wrap.appendChild(dump);
  pane.appendChild(wrap);

  let url = ctx.objectUrl || '';
  try {
    if (!url) {
      url = await nfViewerUrl({ absPath: ctx.absPath || null, objectUrl: ctx.objectUrl || null, size: ctx.size || 0 });
    }
    if (!url) throw new Error('no byte source');
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    dump.textContent = bytesToHexDump(new Uint8Array(buf));
    const link = document.createElement('a');
    link.className = 'canvas-hex-download';
    link.href = url;
    link.setAttribute('download', fileName);
    link.textContent = t('plugins.viewerDownload');
    bar.appendChild(link);
  } catch (err) {
    wrap.remove();
    renderCanvasError(pane, {
      kind: 'viewer-fallback',
      tone: 'info',
      title: t('plugins.viewerLoadFailed'),
      detail: fileName,
      attrs: { 'data-plugin-viewer-fallback': '1' },
      actions: [],
    });
  }
}

export default {
  name: 'hex',
  label: 'Hex preview',
  extensions: [],
  binary: true,
  priority: 0,
  render: renderHex,
};
