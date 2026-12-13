// desktopWriteSettings.js — CU 写类（desktop write）管理与配置面板（设置页单点落位）。
//
// cu-bu-gaps-20261213（作者 2026-12-13 拍板 P2 **方案 A：全部集中在设置页**）。
// 修前：`/api/desktop-write/status|kill|unlock|allow-all` 后端四臂已存在，前端**零消费**
// （全仓唯一命中是 permDetail.js 里的一行展示串），作者只能手改数据根 config.json 才能
// 打开 `desktop.write.enabled`，撞上每会话 3 次上限后也无处解锁。
//
// 本模块只做「入口 + 可视」，**不新增任何放行口**，三条安全语义原样不动：
//   ① 每会话上限仍然存在（可配 1–50，缺省 3；达上限会话写类全停，只有作者能在本面板解锁）；
//   ② 连败 2 次停 10 分钟（本面板只读展示，不提供「清除连败」——解锁会话档时顺带清）；
//   ③ 逐条确认卡不在此放宽：能跳过卡的只有两个**既有**显式开关——全局档位「全部放行」
//      （SafetyMode.AutoAll）与 CU 自有 AllowAll；面板把它们的状态如实摊开。
//
// 数据面：GET /api/desktop-write/status（开关/生效上限/急停/放行/每会话熔断快照）、
// PUT /api/desktop-write/settings（定向写持久配置）、POST kill|unlock|allow-all。
// 全部请求走 authHeaders（与设置页其它面同门）。

import { t } from './i18n.js';
import { authHeaders } from './flowHelpers.js';
import { setGroup, setRow } from './settingsRows.js';
import { toggleHTML, setToggleState, setToggleBusy } from './toggle.js';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, kind) {
  window.__showToast?.(msg, kind || 'success');
}

/**
 * 静态骨架（renderSettings 一次 innerHTML 拼出；动态面由 mountDesktopWriteSection 装配）。
 *
 * 作者 2026-12-13 21:10 裁定（逐字）：「修复，并且这个面板要做成点击展开的，而不是直接
 * 显示。」⇒ 本卡默认**收起**：上屏只有一行折叠入口（标题 + 状态摘要 + 展开箭头，
 * aria-expanded/aria-controls + 原生 button 键盘可达），完整内容在 #desktop-write-panel
 * 里默认 hidden，点击入口行才展开（形态复用设置页既有 .set-disclosure —— 服务商/模型
 * 两处同源，不新造第二套折叠组件）。
 */
export function desktopWriteSectionHTML() {
  return `<button type="button" class="set-disclosure desktop-write-entry" id="desktop-write-entry"
      aria-expanded="false" aria-controls="desktop-write-panel">
      <span class="set-disclosure-label">${esc(t('settings.desktopWriteTitle'))}</span>
      <span class="st-badge" id="desktop-write-summary" data-tone="mut">${esc(t('settings.desktopWriteSummaryLoading'))}</span>
      <span class="set-disclosure-chevron" aria-hidden="true">›</span>
    </button>
    <div class="desktop-write-panel" id="desktop-write-panel" hidden>${desktopWritePanelHTML()}</div>`;
}

/** 展开态内容（开关/上限/卡时限/急停组/每会话快照；默认不上屏）。 */
function desktopWritePanelHTML() {
  return setGroup(
    setRow({
      title: t('settings.desktopWriteEnable'),
      control: toggleHTML({ on: false, id: 'toggle-desktop-write', label: t('settings.desktopWriteEnable') }),
      hint: t('settings.desktopWriteEnableHint'),
    })
      + setRow({
        title: t('settings.desktopWriteLimit'),
        control:
          '<input id="desktop-write-limit" class="set-num" type="number" inputmode="numeric"'
          + ' min="1" max="50" step="1" value="3"'
          + ` aria-label="${esc(t('settings.desktopWriteLimit'))}">`,
        hint: t('settings.desktopWriteLimitHint'),
      })
      + setRow({
        title: t('settings.desktopWriteCardTimeout'),
        control: '<span class="st-badge" id="desktop-write-timeout" data-tone="mut">—</span>',
        hint: t('settings.desktopWriteCardTimeoutHint'),
      })
  )
    + setGroup(
      setRow({
        title: t('settings.desktopWriteKillAll'),
        control: '<span class="st-badge" id="desktop-write-kill-state" data-tone="mut">—</span>',
        hint: t('settings.desktopWriteKillAllHint'),
      })
        // set-actions-wrap：本组三钮在 390px 手机档按内容宽度排布并允许折行
        // （等分列 + 省略号会把「一键急停」这类标签剪掉，见 css 段注释）。
        + '<div class="set-actions set-actions-wrap">'
        + `<button type="button" class="cfg-btn set-btn set-btn-danger" id="desktop-write-kill">${esc(t('settings.desktopWriteKillAllBtn'))}</button>`
        + `<button type="button" class="cfg-btn set-btn" id="desktop-write-resume">${esc(t('settings.desktopWriteResumeAll'))}</button>`
        + `<button type="button" class="cfg-btn set-btn" id="desktop-write-allow-all">${esc(t('settings.desktopWriteAllowAll'))}</button>`
        + '</div>'
    )
    + `<div class="set-row-hint">${esc(t('settings.desktopWriteAllowAllHint'))}</div>`
    + setGroup(
      setRow({
        title: t('settings.desktopWriteSessions'),
        control: `<button type="button" class="cfg-btn set-btn" id="desktop-write-refresh">${esc(t('settings.desktopWriteRefresh'))}</button>`,
        hint: t('settings.desktopWriteSessionsHint'),
      })
    )
    + '<div class="set-group" id="desktop-write-sessions" role="group"></div>'
    + `<div class="set-row-hint" id="desktop-write-empty" hidden>${esc(t('settings.desktopWriteSessionsEmpty'))}</div>`;
}

/** 面板需要随 renderSettings 重建时回收的监听/定时器。 */
let activeCleanup = () => {};

/**
 * 装配设置页的 CU 写类面板（配置 + 实时管控 + 每会话熔断快照）。
 * @param {HTMLElement|null} container
 * @returns {() => void} disposer（重渲设置页前调用，防监听叠加）
 */
export function mountDesktopWriteSection(container) {
  if (!container) return () => {};
  activeCleanup();
  container.textContent = '';
  container.innerHTML = desktopWriteSectionHTML();

  const el = (id) => document.getElementById(id);
  const entry = el('desktop-write-entry');
  const panel = el('desktop-write-panel');
  const summary = el('desktop-write-summary');
  const toggle = el('toggle-desktop-write');
  const limitInput = el('desktop-write-limit');
  const timeoutVal = el('desktop-write-timeout');
  const killState = el('desktop-write-kill-state');
  const killBtn = el('desktop-write-kill');
  const resumeBtn = el('desktop-write-resume');
  const allowBtn = el('desktop-write-allow-all');
  const refreshBtn = el('desktop-write-refresh');
  const sessionsHost = el('desktop-write-sessions');
  const emptyHint = el('desktop-write-empty');

  let disposed = false;
  let killArmed = false;
  let killArmTimer = 0;
  let lastStatus = null;

  const api = async (path, init) => {
    const res = await fetch(path, {
      cache: 'no-store',
      ...init,
      headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...authHeaders() },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
  };

  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

  // ── 折叠入口（默认收起；点击展开即按需刷新状态）────────────────────────────
  // 入口是原生 <button>（Enter/Space 天然可达），开合语义走 aria-expanded +
  // aria-controls；收起时整段 #desktop-write-panel hidden（控件同时离开 tab 序）。
  let expanded = false;
  const setExpanded = (next) => {
    expanded = !!next;
    entry?.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (panel) panel.hidden = !expanded;
  };
  entry?.addEventListener('click', () => {
    setExpanded(!expanded);
    // 展开即取一次真实状态（收起期只画摘要，面板内读数可能已过期）。
    if (expanded) void refresh();
  });

  /** 收起态摘要：面板唯一的上屏读数（作者要求的「精简状态摘要」）。 */
  const paintSummary = (status) => {
    if (!summary) return;
    const n = status.sessionLimit ?? status.sessionLimitDefault ?? 3;
    if (status.killAll) {
      summary.textContent = t('settings.desktopWriteSummaryFrozen');
      summary.dataset.tone = 'err';
    } else if (!status.enabled) {
      summary.textContent = t('settings.desktopWriteSummaryOff');
      summary.dataset.tone = 'mut';
    } else {
      summary.textContent = t('settings.desktopWriteSummaryOn', { n });
      summary.dataset.tone = 'ok';
    }
  };

  const paint = (status) => {
    if (disposed || !status) return;
    lastStatus = status;
    paintSummary(status);
    setToggleState(toggle, !!status.enabled);
    if (document.activeElement !== limitInput) {
      limitInput.value = String(status.sessionLimit ?? status.sessionLimitDefault ?? 3);
      limitInput.min = String(status.sessionLimitMin ?? 1);
      limitInput.max = String(status.sessionLimitMax ?? 50);
    }
    if (timeoutVal) timeoutVal.textContent = `${status.cardTimeoutSec ?? 300}s`;
    if (killState) {
      killState.textContent = status.killAll ? t('settings.desktopWriteStateFrozen') : t('settings.desktopWriteStateRunning');
      killState.dataset.tone = status.killAll ? 'err' : 'ok';
    }
    allowBtn.textContent = status.allowAll
      ? t('settings.desktopWriteAllowAllOn')
      : t('settings.desktopWriteAllowAll');
    allowBtn.setAttribute('aria-pressed', status.allowAll ? 'true' : 'false');
    paintSessions(status);
  };

  const paintSessions = (status) => {
    const rows = Array.isArray(status.sessions) ? status.sessions : [];
    sessionsHost.textContent = '';
    if (emptyHint) emptyHint.hidden = rows.length > 0;
    rows.forEach((s) => {
      const row = document.createElement('div');
      row.className = 'set-row desktop-write-session-row';

      const label = document.createElement('span');
      label.className = 'set-row-label';
      label.title = String(s.session || '');
      label.textContent = String(s.session || '');
      row.appendChild(label);

      const ctrl = document.createElement('span');
      ctrl.className = 'set-row-ctrl desktop-write-session-ctrl';
      // 读数徽标独立成列（会话名 + 徽标一行，动作钮另起一行右对齐）：一行塞
      // 徽标 + 多枚钮在窄列里会折成参差不齐的竖栈（实测图见 evidence）。
      const badgesHost = document.createElement('span');
      badgesHost.className = 'desktop-write-session-badges';

      const used = `${s.approved ?? 0}/${s.limit ?? status.sessionLimit ?? 3}`;
      const breakerEngaged =
        (s.approved ?? 0) >= (s.limit ?? 3) || (s.consecFail ?? 0) > 0 || (s.pausedForSec ?? 0) > 0;
      const badges = [
        [used, (s.approved ?? 0) >= (s.limit ?? 3) ? 'err' : 'ok'],
        [
          t('settings.desktopWriteFailures', { n: s.consecFail ?? 0, max: s.consecFailLimit ?? 2 }),
          (s.consecFail ?? 0) > 0 ? 'warn' : 'mut',
        ],
      ];
      if ((s.pausedForSec ?? 0) > 0) {
        badges.push([t('settings.desktopWritePausedMin', { n: Math.ceil((s.pausedForSec || 0) / 60) }), 'err']);
      }
      if (s.stopped) badges.push([t('settings.desktopWriteStopped'), 'err']);
      if (s.allowAll) badges.push([t('settings.desktopWriteAllowed'), 'accent']);

      badges.forEach(([text, tone]) => {
        const b = document.createElement('span');
        b.className = 'st-badge';
        b.dataset.tone = tone;
        b.textContent = text;
        badgesHost.appendChild(b);
      });
      row.appendChild(badgesHost);

      const mkBtn = (labelKey, onClick, pressed) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cfg-btn set-btn';
        b.textContent = t(labelKey);
        if (pressed) b.setAttribute('aria-pressed', 'true');
        b.addEventListener('click', onClick);
        return b;
      };

      // 停手/解除：同一颗钮两个名，作用域都是 /unlock（服务端 unlock 会话档 =
      // 解除停手 + 清熔断计数，见 DesktopWriteAdminRoutes）。因此**已停手**的行
      // 不再多发一颗「解锁」——那颗钮只在「没停手但熔断已咬住」时才出现。
      ctrl.appendChild(
        mkBtn(s.stopped ? 'settings.desktopWriteResume' : 'settings.desktopWriteKill', async () => {
          try {
            await post(s.stopped ? '/api/desktop-write/unlock' : '/api/desktop-write/kill', {
              scope: 'session',
              session: s.session,
            });
            await refresh();
          } catch (err) {
            toast(String(err?.message || err), 'error');
          }
        }, !!s.stopped)
      );
      if (breakerEngaged && !s.stopped) {
        ctrl.appendChild(
          mkBtn('settings.desktopWriteUnlock', async () => {
            try {
              await post('/api/desktop-write/unlock', { scope: 'session', session: s.session });
              await refresh();
              toast(t('settings.desktopWriteUnlocked'));
            } catch (err) {
              toast(String(err?.message || err), 'error');
            }
          })
        );
      }
      ctrl.appendChild(
        mkBtn(s.allowAll ? 'settings.desktopWriteDisallow' : 'settings.desktopWriteAllow', async () => {
          try {
            await post('/api/desktop-write/allow-all', {
              scope: 'session',
              session: s.session,
              enabled: !s.allowAll,
            });
            await refresh();
          } catch (err) {
            toast(String(err?.message || err), 'error');
          }
        }, !!s.allowAll)
      );

      row.appendChild(ctrl);
      sessionsHost.appendChild(row);
    });
  };

  const refresh = async () => {
    try {
      const status = await api('/api/desktop-write/status');
      paint(status);
      return status;
    } catch (err) {
      toast(String(err?.message || err), 'error');
      return null;
    }
  };

  // 总开关：服务端权威，不做乐观翻转（失败即留在旧态并报错）。
  toggle?.addEventListener('click', async () => {
    const next = toggle.getAttribute('aria-checked') !== 'true';
    setToggleBusy(toggle, true);
    try {
      await api('/api/desktop-write/settings', {
        method: 'PUT',
        body: JSON.stringify({ enabled: next }),
      });
      await refresh();
      toast(t('settings.desktopWriteSaved'));
    } catch (err) {
      toast(String(err?.message || err), 'error');
      await refresh();
    } finally {
      setToggleBusy(toggle, false);
    }
  });

  // 上限：越界本地先拦（与服务端 400 同界 1–50），落盘成功才报成功。
  limitInput?.addEventListener('change', async () => {
    const min = Number(limitInput.min || 1);
    const max = Number(limitInput.max || 50);
    let v = Number.parseInt(limitInput.value, 10);
    if (!Number.isFinite(v)) v = Number(lastStatus?.sessionLimitDefault ?? 3);
    const clamped = Math.max(min, Math.min(max, v));
    if (clamped !== v) {
      limitInput.value = String(clamped);
      toast(t('settings.desktopWriteLimitRange', { min, max }), 'error');
    }
    try {
      await api('/api/desktop-write/settings', {
        method: 'PUT',
        body: JSON.stringify({ sessionLimit: clamped }),
      });
      await refresh();
      toast(t('settings.desktopWriteLimitSaved'));
    } catch (err) {
      toast(String(err?.message || err), 'error');
      await refresh();
    }
  });

  // 一键急停：两段式确认（与设置页其它破坏性动作同款），5 秒未确认自动解除待命。
  const disarmKill = () => {
    killArmed = false;
    window.clearTimeout(killArmTimer);
    if (killBtn) killBtn.textContent = t('settings.desktopWriteKillAllBtn');
  };
  killBtn?.addEventListener('click', async () => {
    if (!killArmed) {
      killArmed = true;
      killBtn.textContent = t('settings.desktopWriteKillAllConfirm');
      killArmTimer = window.setTimeout(disarmKill, 5000);
      return;
    }
    disarmKill();
    try {
      await post('/api/desktop-write/kill', { scope: 'all' });
      await refresh();
      toast(t('settings.desktopWriteKilled'));
    } catch (err) {
      toast(String(err?.message || err), 'error');
    }
  });

  resumeBtn?.addEventListener('click', async () => {
    try {
      await post('/api/desktop-write/unlock', { scope: 'all' });
      await refresh();
      toast(t('settings.desktopWriteResumed'));
    } catch (err) {
      toast(String(err?.message || err), 'error');
    }
  });

  allowBtn?.addEventListener('click', async () => {
    const next = allowBtn.getAttribute('aria-pressed') !== 'true';
    try {
      await post('/api/desktop-write/allow-all', { scope: 'all', enabled: next });
      await refresh();
    } catch (err) {
      toast(String(err?.message || err), 'error');
    }
  });

  refreshBtn?.addEventListener('click', () => { void refresh(); });

  void refresh();

  const cleanup = () => {
    disposed = true;
    window.clearTimeout(killArmTimer);
  };
  activeCleanup = cleanup;

  return () => {
    cleanup();
    if (activeCleanup === cleanup) activeCleanup = () => {};
  };
}
