import { h } from './dom.js';
import { t } from './i18n.js';
import { createUiButton } from './uiKit.js';
import { createIconsIn } from './utils.js';
import { key } from './branding.js';

// secretsBanner.js — 密钥缺失中文横幅（台账 #5492，2026-12-20）
//
// 数据源：GET /api/health/secrets（零凭据读数面，/api/health/disk 同族）。
// 缺失 ⇒ #top-overlays 内 #secrets-banner 渲染中文横幅「本机缺 N 个模型密钥，
// 模型暂时不可用」+「立即补配」（POST /api/account/sync/now）+「查看详情」
// （展开缺失引用清单与补配口径）；补配成功/失败/未登录都有中文结果行。
// 桌面端与手机端同宿主（#top-overlays 在手机层照常渲染），配色走 danger/warn
// 红黄族令牌（禁绿蓝）。

const POLL_MS = 60_000;

let timer = null;
let repairing = false;

/** 轮询读数面并按结果渲染/摘除横幅。 */
export function startSecretsBanner() {
  if (timer) return;
  pollOnce();
  timer = setInterval(pollOnce, POLL_MS);
}

export function stopSecretsBanner() {
  if (timer) { clearInterval(timer); timer = null; }
}

async function pollOnce() {
  try {
    const res = await fetch('/api/health/secrets', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    renderSecretsBanner(data);
  } catch (_) { /* 读数面暂时不可达：保留现状，下轮再试 */ }
}

/** 纯渲染腿（spec 直驱）：payload = {missing:{count,refs[]}, checkedAt, total}。 */
export function renderSecretsBanner(data) {
  const host = document.getElementById('secrets-banner');
  if (!host) return;
  const count = Number(data?.missing?.count || 0);
  const refs = Array.isArray(data?.missing?.refs) ? data.missing.refs : [];
  if (count <= 0) {
    host.replaceChildren();
    host.removeAttribute('data-visible');
    return;
  }
  const text = count === 1
    ? t('secrets.missingBannerOne')
    : t('secrets.missingBanner', { count });

  const label = h('span', { class: 'secrets-banner-label' }, [
    h('i', { 'data-lucide': 'triangle-alert', class: 'secrets-banner-ico', 'aria-hidden': 'true' }),
    h('span', { text }),
  ]);
  const result = h('span', { class: 'secrets-banner-result', role: 'status' });
  const detail = h('div', { class: 'secrets-banner-detail', hidden: true });

  const repairBtn = createUiButton({ variant: 'secondary', label: t('secrets.repairNow') });
  repairBtn.classList.add('secrets-banner-btn');
  repairBtn.addEventListener('click', () => runRepair(repairBtn, result, detail, refs));

  const detailBtn = createUiButton({ variant: 'secondary', label: t('secrets.viewDetail') });
  detailBtn.classList.add('secrets-banner-btn');
  detailBtn.addEventListener('click', () => {
    const open = detail.hidden;
    if (open && !detail.childNodes.length) fillDetail(detail, refs);
    detail.hidden = !open;
    detailBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  const row = h('div', { class: 'secrets-banner-row' }, [label, result, repairBtn, detailBtn]);
  host.replaceChildren(h('div', { class: 'secrets-banner-card', role: 'alert' }, [row, detail]));
  host.setAttribute('data-visible', 'true');
  createIconsIn(host);
}

function fillDetail(detail, refs) {
  const list = h('ul', { class: 'secrets-banner-refs' },
    (refs || []).map(r => h('li', { text: r })));
  detail.append(
    h('div', { class: 'secrets-banner-detail-title', text: t('secrets.missingDetailTitle') }),
    list,
    h('div', { class: 'secrets-banner-detail-hint', text: t('secrets.missingDetailHint') }),
  );
}

/** 立即补配：POST /api/account/sync/now（带会话令牌）→ 中文结果 + 即时重查。 */
async function runRepair(btn, result, detail, refs) {
  if (repairing) return;
  repairing = true;
  btn.disabled = true;
  result.textContent = t('secrets.repairRunning');
  result.classList.remove('is-err');
  try {
    const token = localStorage.getItem(key('token')) || '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const res = await fetch('/api/account/sync/now', { method: 'POST', headers });
    if (res.status === 401 || res.status === 403) {
      showResult(result, t('secrets.repairNeedLogin'), true);
    } else if (!res.ok) {
      let msg = '';
      try { msg = (await res.json())?.message || ''; } catch (_) { /* body 非 JSON */ }
      showResult(result, t('secrets.repairFailed', { reason: msg || `HTTP ${res.status}` }), true);
    } else {
      // 成功：即时重查读数面——补回则横幅摘除（结果行短暂可见），仍缺则中文说明。
      const after = await fetch('/api/health/secrets', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
      const still = Number(after?.missing?.count || 0);
      if (after && still === 0) {
        showResult(result, t('secrets.repairOk'), false);
        setTimeout(() => { renderSecretsBanner(after); }, 4000);
      } else if (after) {
        showResult(result, t('secrets.repairPartial', { count: still }), true);
        const host = document.getElementById('secrets-banner');
        if (host) {
          renderSecretsBanner(after);
          const grown = host.querySelector('.secrets-banner-detail');
          if (grown) fillDetail(grown, after?.missing?.refs || refs);
        }
      } else {
        showResult(result, t('secrets.repairOk'), false);
      }
    }
  } catch (_) {
    showResult(result, t('secrets.repairFailed', { reason: 'network' }), true);
  } finally {
    repairing = false;
    btn.disabled = false;
  }
}

function showResult(node, text, isErr) {
  node.textContent = text;
  node.classList.toggle('is-err', !!isErr);
}

// 登录态回来后（此前 401 的会话）给横幅一次立刻重试的机会。
window.addEventListener('focus', () => { if (timer) pollOnce(); });
