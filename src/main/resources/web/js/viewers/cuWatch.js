import { setHtmlTree } from '../dom.js';
import { EVENTS } from '../events.js';
// CU M2 只读窗口观察查看器（严格只读：零输入控件、零接管按钮、零重复关闭按钮）。
// cu-align-1（2026-12-14）：缩放/平移改走共享 pointerZoom 引擎——双指捏合（中点锚）
// + 放大后单指平移 + 双击 fit⇄2x + ctrl/cmd 滚轮锚点缩放；胶囊钮同状态机。
// （此前：按钮步进缩放 origin top-left、放大后不可平移、移动端无手势。）
import { viewerControlIcon } from './shared.js';
import { createIconsIn } from '../utils.js';
import { bindPointerZoom } from './pointerZoom.js';
import { t } from '../i18n.js';

const disposers = new WeakMap();

/**
 * CU 查看签键（#5102 · 设计稿拍板点 5）：每目标固定签槽（去掉 `@generation`）。
 * 代次变化不新开第二签——仅在用户显式点击后把旧末帧签替换为新代次实时画面。
 */
export function cuWatchTabKey(taskSessionId, deviceId, targetKey) {
  const s = String(taskSessionId || 'local').trim();
  const d = String(deviceId || 'local').trim();
  const k = String(targetKey || '').trim();
  return `cu-watch:${s}:${d}:${k}`;
}

export async function openCuWorkspaceTab(
  id,
  item,
  { tabs, openTab, setActiveTab, renderCanvasHeader, importFileViewers, renderFilePlaceholder, getActiveTabId }
) {
  if (!item?.ticket) return;
  let entry = tabs.get(id);
  if (entry) {
    if (!item.background) setActiveTab(id);
    // 已挂载同一票据的实时查看页 = 幂等聚焦（不叠第二签、不重启流）。
    if (entry._watchState === 'live' && entry._watchTicket === item.ticket) return;
  } else {
    const tabTitle = item.title || 'CU 窗口只读观察';
    entry = openTab(id, tabTitle, { type: 'cu-watch', pinned: true, background: !!item.background });
    if (!entry) return;
  }
  entry._watchPending = false;
  entry._watchState = 'live';
  entry._watchTicket = item.ticket;
  entry._watchGeneration = item.generation;
  if (entry.paneEl) entry.paneEl.dataset.liveWatchState = 'live';
  entry.buStatus = '';
  if (entry.tabEl) delete entry.tabEl.dataset.buStatus;
  if (getActiveTabId() === id) renderCanvasHeader();
  const viewer = await importFileViewers();
  if (!viewer) {
    renderFilePlaceholder(entry.paneEl, '无法加载 CU 观察视图', id);
    return;
  }
  await viewer.renderFile(entry.paneEl, {
    itemType: 'cu-watch',
    ticket: item.ticket,
    taskSessionId: item.taskSessionId,
    deviceId: item.deviceId || 'local',
    targetKey: item.targetKey,
    generation: item.generation,
    stableId: item.stableId,
    title: item.title,
  });
}

function mountCuWatch(pane, ctx) {
  const prev = disposers.get(pane);
  if (prev) prev();

  pane.replaceChildren();
  pane.dataset.cuReadonly = 'true';

  const root = document.createElement('div');
  root.className = 'takeover-viewer cu-watch-viewer';
  root.setAttribute('data-readonly', 'true');

  // 顶部只读状态横幅（不暴露任何人工输入控件）
  const banner = document.createElement('div');
  banner.className = 'live-banner-strip live-banner-watch';

  const bannerLeft = document.createElement('div');
  bannerLeft.className = 'live-banner-left';
  const bannerDot = document.createElement('span');
  bannerDot.className = 'live-banner-dot dot-live';
  const bannerText = document.createElement('span');
  bannerText.className = 'cu-banner-text';
  bannerText.textContent = '只读观察 · Windows 窗口隔离直播';
  bannerLeft.append(bannerDot, bannerText);

  const bannerRight = document.createElement('div');
  bannerRight.className = 'live-banner-right';
  const bannerMeta = document.createElement('span');
  bannerMeta.className = 'live-banner-meta';
  bannerMeta.textContent = '仅只读';
  bannerRight.append(bannerMeta);
  banner.append(bannerLeft, bannerRight);

  // 失活/关闭遮罩：末帧灰置锁定，零重复关闭按钮，仅保留唯一独特动作「重选窗口」
  const closedOverlay = document.createElement('div');
  closedOverlay.className = 'bu-window-closed cu-window-closed';
  closedOverlay.setAttribute('role', 'status');
  closedOverlay.hidden = true;

  const closedBadge = document.createElement('div');
  closedBadge.className = 'cu-closed-badge';
  closedBadge.textContent = t('liveSessions.lastFrameArchive') || '已失活 · 末帧存档（非直播）';

  const closedText = document.createElement('div');
  closedText.className = 'bu-window-closed-text';
  closedText.textContent = '目标窗口已关闭或句柄已失效，不自动跟随新窗口';

  const reselectBtn = document.createElement('button');
  reselectBtn.type = 'button';
  reselectBtn.className = 'ui-btn ui-btn-secondary cu-reselect-btn';
  reselectBtn.textContent = '重选窗口';
  reselectBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent(EVENTS.OPEN_LIVE_SESSIONS, { detail: { preferCuPicker: true } }));
  });
  closedOverlay.append(closedBadge, closedText, reselectBtn);

  const viewport = document.createElement('div');
  viewport.className = 'takeover-viewport canvas-viewer-safe-top';
  const stage = document.createElement('div');
  stage.className = 'takeover-stage';
  const image = document.createElement('img');
  image.className = 'takeover-image cu-watch-image';
  image.alt = ctx?.title ? `CU 只读观察：${ctx.title}` : 'CU 窗口只读画面';
  image.draggable = false;
  stage.append(image);
  viewport.append(stage);

  // 底部左胶囊（切换窗口 / 刷新画面），严格只读
  const leftPills = document.createElement('div');
  leftPills.className = 'ui-pill-group nf-glass live-viewer-pills-left';
  leftPills.setAttribute('role', 'group');
  leftPills.setAttribute('aria-label', '窗口控制');

  const switchWindowBtn = document.createElement('button');
  switchWindowBtn.type = 'button';
  switchWindowBtn.className = 'ui-pill-btn cu-switch-window-btn';
  switchWindowBtn.title = '切换窗口';
  switchWindowBtn.setAttribute('aria-label', '切换窗口');
  setHtmlTree(switchWindowBtn, '<i data-lucide="monitor"></i>');
  switchWindowBtn.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent(EVENTS.OPEN_LIVE_SESSIONS, { detail: { preferCuPicker: true } }));
  });

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'ui-pill-btn cu-refresh-btn';
  refreshBtn.title = '刷新画面';
  refreshBtn.setAttribute('aria-label', '刷新画面');
  setHtmlTree(refreshBtn, '<i data-lucide="refresh-cw"></i>');

  leftPills.append(switchWindowBtn, refreshBtn);

  // 底部右胶囊：缩放与全屏控制，绝不挂载鼠标/键盘/输入监听或接管按钮
  const pills = document.createElement('div');
  pills.className = 'ui-pill-group nf-glass live-viewer-pills';
  pills.setAttribute('role', 'group');
  pills.setAttribute('aria-label', '视图缩放');

  const zoomInBtn = document.createElement('button');
  zoomInBtn.type = 'button';
  zoomInBtn.className = 'ui-pill-btn takeover-zoom-in';
  zoomInBtn.title = '放大画面';
  zoomInBtn.setAttribute('aria-label', '放大画面');
  setHtmlTree(zoomInBtn, viewerControlIcon('plus'));

  const zoomResetBtn = document.createElement('button');
  zoomResetBtn.type = 'button';
  zoomResetBtn.className = 'ui-pill-btn takeover-zoom';
  zoomResetBtn.title = '适应窗口';
  zoomResetBtn.setAttribute('aria-label', '适应窗口');
  setHtmlTree(zoomResetBtn, viewerControlIcon('maximize'));

  const fullscreenBtn = document.createElement('button');
  fullscreenBtn.type = 'button';
  fullscreenBtn.className = 'ui-pill-btn cu-fullscreen-btn';
  fullscreenBtn.title = '全屏';
  fullscreenBtn.setAttribute('aria-label', '全屏');
  setHtmlTree(fullscreenBtn, '<i data-lucide="expand"></i>');
  fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement === root) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      root.requestFullscreen?.().catch(() => {});
    }
  });

  pills.append(zoomInBtn, zoomResetBtn, fullscreenBtn);

  // cu-align-1（2026-12-14）：手势态机 = pointerZoom 共享引擎（捏合/平移/双击/滚轮）。
  // fit 形态 = CSS max-width/max-height 100%（无 transform）；manual 形态 = origin 0 0
  // 的 translate+scale。scale>1 才劫持单指（平移）；scale=1 放行页面纵向滚动。
  let zoomMode = 'fit';
  image.style.transformOrigin = '0 0';

  const applyManual = (s) => {
    image.style.transform = `translate(${s.tx}px, ${s.ty}px) scale(${s.scale})`;
  };

  const enterManual = (s) => {
    zoomMode = 'manual';
    image.style.maxWidth = 'none';
    image.style.maxHeight = 'none';
    applyManual(s);
    zoomResetBtn.classList.remove('is-active');
    zoomInBtn.classList.add('is-active');
  };

  const setFit = () => {
    zoomMode = 'fit';
    image.style.transform = '';
    image.style.maxWidth = '100%';
    image.style.maxHeight = '100%';
    zoomResetBtn.classList.add('is-active');
    zoomInBtn.classList.remove('is-active');
  };

  const gz = bindPointerZoom(stage, {
    min: 0.25,
    max: 2.5,
    panWhen: () => zoomMode === 'manual' && gz.getState().scale > 1,
    fitMode: () => zoomMode === 'fit',
    contentSize: () => ({ w: image.clientWidth, h: image.clientHeight }),
    onState: (s) => {
      if (zoomMode === 'manual') applyManual(s);
      else if (s.scale > 1) enterManual(s); // fit 态捏合/滚轮进入 manual
    },
    onManualZoomRequested: (z) => {
      const r = stage.getBoundingClientRect();
      gz.setState({ scale: z, tx: r.width / 2, ty: r.height / 2 });
    },
    onFitRequested: () => {
      setFit();
      gz.setState({ scale: 1, tx: 0, ty: 0 });
    },
  });

  zoomInBtn.addEventListener('click', () => gz.zoomBy(1.25));
  zoomResetBtn.addEventListener('click', () => {
    setFit();
    gz.setState({ scale: 1, tx: 0, ty: 0 });
  });

  root.append(banner, viewport, leftPills, pills, closedOverlay);
  pane.append(root);
  createIconsIn(root);

  let disposed = false;
  let terminalClosed = false;
  let socket = null;

  const enterClosedState = (reasonCode = 'TARGET_GONE') => {
    terminalClosed = true;
    banner.className = 'live-banner-strip live-banner-disconnected';
    bannerDot.className = 'live-banner-dot dot-off';
    bannerText.textContent = t('liveSessions.lastFrameArchive') || '已失活 · 末帧存档（非直播）';
    bannerMeta.textContent = '非直播';
    image.classList.add('cu-last-frame-locked');
    closedText.textContent = `目标窗口已关闭或句柄已失效（${reasonCode}），不自动跟随新窗口`;
    closedOverlay.hidden = false;
  };

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws/cu-watch`;

  const connect = () => {
    if (disposed || !ctx?.ticket) return;
    const ws = new WebSocket(wsUrl);
    socket = ws;
    ws.onopen = () => {
      if (ws !== socket || disposed) return;
      ws.send(JSON.stringify({ type: 'start', ticket: ctx.ticket }));
    };
    ws.onmessage = ev => {
      if (ws !== socket || disposed) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'frame') {
        const payload = msg.frame || msg;
        if (payload?.data) {
          image.src = `data:image/jpeg;base64,${payload.data}`;
        }
        return;
      }
      if (msg.type === 'status') {
        if (msg.state === 'target_closed') {
          enterClosedState(msg.reasonCode || 'TARGET_GONE');
          return;
        }
        if (msg.ready) {
          banner.className = 'live-banner-strip live-banner-watch';
          bannerDot.className = 'live-banner-dot dot-live';
          bannerText.textContent = '只读观察 · Windows 窗口隔离直播';
          bannerMeta.textContent = '仅只读';
          return;
        }
        if (msg.errorCode || msg.error) {
          banner.className = 'live-banner-strip live-banner-disconnected';
          bannerDot.className = 'live-banner-dot dot-off';
          bannerText.textContent = msg.error || msg.errorCode;
          bannerMeta.textContent = msg.errorCode || '异常';
        }
      }
    };
    ws.onclose = () => {
      if (ws !== socket || disposed || terminalClosed) return;
      banner.className = 'live-banner-strip live-banner-disconnected';
      bannerDot.className = 'live-banner-dot dot-off';
      bannerText.textContent = t('liveSessions.lastFrameArchive') || '已失活 · 末帧存档（非直播）';
      bannerMeta.textContent = '已断开';
      image.classList.add('cu-last-frame-locked');
    };
  };

  connect();

  refreshBtn.addEventListener('click', () => {
    if (disposed || terminalClosed) return;
    if (socket) {
      try { socket.close(1000); } catch { /* ignore */ }
      socket = null;
    }
    image.classList.remove('cu-last-frame-locked');
    connect();
  });

  const cleanup = () => {
    disposed = true;
    gz.destroy();
    if (socket) {
      try {
        socket.close(1000);
      } catch {
        // ignore
      }
      socket = null;
    }
    disposers.delete(pane);
  };
  disposers.set(pane, cleanup);
  return cleanup;
}

export default {
  name: 'cu-watch',
  label: 'CU 窗口只读观察',
  extensions: [],
  binary: false,
  priority: 0,
  render(pane, ctx) {
    mountCuWatch(pane, ctx);
  },
  dispose(pane) {
    const fn = disposers.get(pane);
    if (fn) fn();
  },
};
