// gitEvidenceView.js — Git 候选 / 证据视图（#4801 批 2026-12-14 自 changeQueuePanel.js 收敛而来：
// renderCandidateEvidenceCards 及其共用助手**逐字保留**；队列 / KPI / 预演面随统一挂载模块退役。
import {
  fetchProjectChanges,
  postProjectChangeAction,
} from './nodeData.js';
import { bindUiSegmentedBar } from './uiKit.js';

const STORE_SYM = Symbol.for('stand.gitEvidenceStore');

function getStore(pane) {
  return pane ? (pane[STORE_SYM] || null) : null;
}

function setStore(pane, store) {
  if (pane) pane[STORE_SYM] = store;
}

/**
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {...(Node|string|null|undefined|false)} children
 * @returns {HTMLElement}
 */
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'className') node.className = String(v);
      else if (k === 'textContent') node.textContent = String(v);
      else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'disabled') {
        /** @type {HTMLButtonElement} */ (node).disabled = Boolean(v);
      } else if (k === 'hidden') {
        node.hidden = Boolean(v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }
  for (const ch of children) {
    if (ch == null || ch === false) continue;
    if (typeof ch === 'string' || typeof ch === 'number') {
      node.appendChild(document.createTextNode(String(ch)));
    } else if (Array.isArray(ch)) {
      for (const item of ch) {
        if (item != null && item !== false) {
          node.appendChild(typeof item === 'string' ? document.createTextNode(item) : item);
        }
      }
    } else {
      node.appendChild(ch);
    }
  }
  return node;
}

/** @param {string} ref */
function shortRef(ref) {
  return String(ref || '').replace(/^refs\/heads\//, '') || 'feat/base';
}

/** @param {string} sha */
function shortSha(sha) {
  const s = String(sha || '').trim();
  return s.length > 7 ? s.slice(0, 7) : (s || '—');
}

/** @param {string} status */
function uiBucket(status) {
  if (status === 'blocked' || status === 'needs_revision') return 'blocked';
  if (status === 'awaiting_approval') return 'pending';
  if (status === 'landed') return 'landed';
  if (status === 'cancelled' || status === 'superseded') return 'cancelled';
  return 'pending';
}

/** @param {any} c */
function statusShortLabel(c) {
  switch (c.status) {
    case 'blocked':
    case 'needs_revision':
      return '阻断';
    case 'awaiting_approval':
      return '待批';
    case 'landed':
      return '已落';
    case 'ready':
      return '待落地';
    case 'queued':
      return '排队';
    case 'validating':
      return '验收中';
    case 'landing':
      return '落地中';
    case 'cancelled':
      return '已取消';
    case 'superseded':
      return '已替代';
    default:
      return String(c.status || '未知');
  }
}

/** @param {any} c */
function statusDotClass(c) {
  const b = uiBucket(c.status);
  if (b === 'blocked') return 'cq-dot is-danger';
  if (b === 'pending') return 'cq-dot is-warn';
  if (b === 'landed') return 'cq-dot is-ok';
  return 'cq-dot';
}

/**
 * Resolves the single active change/application object from the shared store.
 * @param {any} store
 */
export function getSelectedChange(store) {
  if (!store || !Array.isArray(store.changes) || store.changes.length === 0) return null;
  return store.changes.find((item) => item.changeId === store.selectedId) || store.changes[0] || null;
}

/**
 * Renders the Candidate, Evidence Chain (场景 / 测试 / 日志), and Actions
 * inside one flat opaque surface with 1px dividers (no nested cards or debug noise).
 * @param {HTMLElement} container
 * @param {any} store
 * @param {{onSelectCandidate?: (id: string) => void, onSelectEvidenceTab?: (tab: 'scenario'|'test'|'run') => void, onAction?: (action: string, change: any) => void}} handlers
 */
export function renderCandidateEvidenceCards(container, store, handlers = {}) {
  const c = getSelectedChange(store);
  if (!c) {
    container.appendChild(el('div', { className: 'cq-empty', textContent: '暂无变更申请' }));
    return;
  }

  // Candidate Switcher
  const switcher = el('div', { className: 'cq-cand-switcher', 'aria-label': '切换候选' },
    ...store.changes.map((item) => el('button', {
      type: 'button',
      className: `cq-cand-pill${item.changeId === c.changeId ? ' active' : ''}`,
      'data-cand-id': item.changeId,
      onClick: () => handlers.onSelectCandidate && handlers.onSelectCandidate(item.changeId),
    },
    el('span', { className: statusDotClass(item) }),
    el('span', { className: 'cq-mono', textContent: item.changeId }),
    el('span', { className: 'cq-muted', textContent: statusShortLabel(item) })
    ))
  );
  container.appendChild(switcher);

  // 1. Candidate Header Section
  const b = uiBucket(c.status);
  const failCount = Array.isArray(c.newFailures) ? c.newFailures.length : 0;
  const candSha = shortSha(c.candidateSha || c.sourceSha);
  const titleText = c.title || c.specId || c.changeId;

  const panel = el('div', { className: 'cq-panel' });

  panel.appendChild(el('section', {
    className: 'cq-section',
    id: 'cq-git-candidate-card',
    'data-selected-change-id': c.changeId,
  },
  el('div', { className: 'cq-git-head' },
    el('div', { className: 'cq-git-title', textContent: titleText }),
    el('span', { className: `cq-status-pill is-${b}`, textContent: statusShortLabel(c) })
  ),
  el('div', { className: 'cq-git-route cq-mono' },
    el('span', { textContent: `${c.sourceBranch || '—'} → ${shortRef(c.targetRef)}` }),
    el('span', { className: 'cq-muted', textContent: `· @ ${candSha}` }),
    el('span', { className: 'cq-muted', textContent: `· 新增失败 ${failCount}` })
  )
  ));

  // 2. Evidence Section (场景 / 测试 / 日志)
  const constraints = Array.isArray(c.constraints) ? c.constraints : [];
  const evContent = (() => {
    if (store.evidenceTab === 'scenario') {
      const specLine = constraints.map((ct) => `${ct.specId} (${ct.assertionId})`).join('\n') || (c.specId || '无约束声明');
      return {
        summary: `目标 ${shortRef(c.targetRef)} · ${c.specId || 'OpenSpec'}`,
        code: specLine,
      };
    }
    if (store.evidenceTab === 'test') {
      const selectors = constraints.map((ct) => `${ct.assertionId} -> ${ct.testSelector}`).join('\n') || '未绑定测试选择器';
      return {
        summary: `${constraints.length} 项行为断言`,
        code: selectors,
      };
    }
    const lines = [];
    if (c.roundNumber != null) lines.push(`Round #${c.roundNumber}`);
    if (c.reasonCode) lines.push(`Reason: ${c.reasonCode}`);
    if (failCount > 0) lines.push(`Failures: ${c.newFailures.join(', ')}`);
    if (Array.isArray(c.conflictFiles) && c.conflictFiles.length > 0) {
      lines.push(`Conflicts: ${c.conflictFiles.join(', ')}`);
    }
    return {
      summary: c.detail || (failCount > 0 ? '门禁检查未通过' : '门禁验收通过'),
      code: lines.join('\n') || '无额外日志',
    };
  })();

  const evTabsEl = el('div', { className: 'ui-seg-bar ui-seg-bar--inline ui-seg-bar--compact cq-ev-tabs', role: 'tablist', 'aria-label': '门禁证据' },
    el('button', {
      type: 'button',
      className: `ui-seg-tab cq-ev-tab${store.evidenceTab === 'scenario' ? ' active' : ''}`,
      role: 'tab',
      'aria-selected': String(store.evidenceTab === 'scenario'),
      'data-ev-tab': 'scenario',
      textContent: '场景',
      onClick: () => handlers.onSelectEvidenceTab && handlers.onSelectEvidenceTab('scenario'),
    }),
    el('button', {
      type: 'button',
      className: `ui-seg-tab cq-ev-tab${store.evidenceTab === 'test' ? ' active' : ''}`,
      role: 'tab',
      'aria-selected': String(store.evidenceTab === 'test'),
      'data-ev-tab': 'test',
      textContent: '测试',
      onClick: () => handlers.onSelectEvidenceTab && handlers.onSelectEvidenceTab('test'),
    }),
    el('button', {
      type: 'button',
      className: `ui-seg-tab cq-ev-tab${store.evidenceTab === 'run' ? ' active' : ''}`,
      role: 'tab',
      'aria-selected': String(store.evidenceTab === 'run'),
      'data-ev-tab': 'run',
      textContent: '日志',
      onClick: () => handlers.onSelectEvidenceTab && handlers.onSelectEvidenceTab('run'),
    })
  );
  bindUiSegmentedBar(evTabsEl);

  panel.appendChild(el('section', { className: 'cq-section', id: 'cq-git-evidence-card' },
    el('div', { className: 'cq-section-head' },
      evTabsEl,
      el('span', { className: 'cq-muted cq-fs-sm', textContent: evContent.summary })
    ),
    el('pre', { className: 'cq-code-block', textContent: evContent.code })
  ));

  // 3. Actions & Recycle Section (server-driven allowedActions + disabledActions)
  const allowed = Array.isArray(c.allowedActions) ? c.allowedActions : [];
  const disabledMap = (c.disabledActions && typeof c.disabledActions === 'object') ? c.disabledActions : {};
  const bypassAllowed = allowed.includes('bypass_gate');
  const bypassReason = String(disabledMap.bypass_gate || c.reasonCode || '');
  const canApprove = allowed.includes('approve');
  const approveReason = String(disabledMap.approve || '');
  const canCancel = allowed.includes('cancel');
  const cancelReason = String(disabledMap.cancel || '');

  const actionControls = el('div', { className: 'cq-actions-row' });
  const disabledReasons = [];

  if (canApprove || approveReason) {
    actionControls.appendChild(el('button', {
      type: 'button',
      className: 'cq-btn cq-btn-primary',
      'data-cq-action': 'approve',
      disabled: store.busyAction || !canApprove,
      title: !canApprove ? approveReason : '',
      textContent: `批准集成 ${shortRef(c.targetRef)}`,
      onClick: () => canApprove && handlers.onAction && handlers.onAction('approve', c),
    }));
    if (!canApprove && approveReason) disabledReasons.push(approveReason);
  }
  if (canCancel || cancelReason) {
    actionControls.appendChild(el('button', {
      type: 'button',
      className: 'cq-btn',
      'data-cq-action': 'cancel',
      disabled: store.busyAction || !canCancel,
      title: !canCancel ? cancelReason : '',
      textContent: '取消申请',
      onClick: () => canCancel && handlers.onAction && handlers.onAction('cancel', c),
    }));
    if (!canCancel && cancelReason) disabledReasons.push(cancelReason);
  }
  if (b === 'blocked' || !bypassAllowed) {
    actionControls.appendChild(el('button', {
      type: 'button',
      className: 'cq-btn',
      'data-cq-action': 'bypass_gate',
      disabled: !bypassAllowed,
      title: bypassReason,
      textContent: '绕过测试强制落地',
    }));
    if (!bypassAllowed && bypassReason) disabledReasons.push(bypassReason);
  }

  panel.appendChild(el('section', { className: 'cq-section', id: 'cq-git-audit-card' },
    actionControls,
    disabledReasons.length > 0
      ? el('div', { className: 'cq-muted cq-fs-sm cq-disabled-note', textContent: disabledReasons[0] })
      : null,
    c.worktreeId || c.taskId
      ? el('div', {
        className: 'cq-muted cq-fs-sm cq-mono cq-meta-foot',
        textContent: [c.worktreeId ? `树 ${c.worktreeId}` : '', c.taskId ? `任务 ${c.taskId}` : ''].filter(Boolean).join(' · '),
      })
      : null,
    store.notice ? el('div', { className: 'cq-inline-notice', textContent: store.notice }) : null
  ));

  container.appendChild(panel);
}

/**
 * 独立挂载的候选 / 证据视图（#4801：统一交付面板退役后的承接面）。
 * 占用 scroll 的 `data-cq-tab="git"` 槽位（CSS 隐藏项目卡与配置面板），自带返回钮。
 * @param {HTMLElement} pane
 * @param {string} projectName
 * @param {{changeId?: string}} [opts]
 */
export function openGitEvidenceView(pane, projectName, opts = {}) {
  if (!pane || !projectName) return null;
  const scroll = pane.querySelector('.team-scroll');
  if (!scroll) return null;
  let store = getStore(pane);
  const fresh = !store || store.projectName !== projectName;
  if (!store) {
    store = {
      pane,
      host: null,
      projectName,
      changes: [],
      selectedId: opts.changeId || '',
      evidenceTab: 'scenario',
      busyAction: false,
      notice: '',
      loadSeq: 0,
      loadData: async () => {},
      render: () => {},
      close: () => {},
    };
    setStore(pane, store);
  }
  if (fresh) {
    store.projectName = projectName;
    store.selectedId = opts.changeId || '';
    store.changes = [];
    store.notice = '';
  } else if (opts.changeId) {
    store.selectedId = opts.changeId;
  }

  let host = /** @type {HTMLElement | null} */ (scroll.querySelector('.cq-git-host'));
  if (!host) {
    host = document.createElement('div');
    host.className = 'cq-git-host';
    const topHost = scroll.querySelector('.cq-top-host');
    if (topHost && topHost.nextSibling) scroll.insertBefore(host, topHost.nextSibling);
    else scroll.prepend(host);
  }
  store.host = host;
  scroll.setAttribute('data-cq-tab', 'git');

  async function loadData() {
    const seq = ++store.loadSeq;
    try {
      const data = await fetchProjectChanges(store.projectName);
      if (seq !== store.loadSeq) return;
      store.changes = Array.isArray(data?.changes) ? data.changes : [];
      if (!store.selectedId || !store.changes.some((c) => c.changeId === store.selectedId)) {
        const firstBlocked = store.changes.find((c) => uiBucket(c.status) === 'blocked');
        store.selectedId = (firstBlocked || store.changes[0])?.changeId || '';
      }
      store.notice = '';
    } catch (err) {
      if (seq !== store.loadSeq) return;
      store.notice = `加载失败：${err instanceof Error ? err.message : String(err)}`;
    }
    render();
  }

  async function runAction(action, change) {
    if (store.busyAction) return;
    store.busyAction = true;
    store.notice = '';
    render();
    try {
      const body = action === 'approve'
        ? { candidateSha: change.candidateSha || change.sourceSha, policyVersion: change.policyVersion || 1 }
        : {};
      await postProjectChangeAction(store.projectName, change.changeId, action, body);
      await loadData();
      store.notice = `已提交 ${action}（${change.changeId}），状态已同步。`;
    } catch (err) {
      store.notice = `操作失败：${err instanceof Error ? err.message : String(err)}`;
    }
    store.busyAction = false;
    render();
  }

  function render() {
    if (!store.host) return;
    store.host.textContent = '';
    const root = el('div', { className: 'cq-view' });
    const wrap = el('div', { className: 'cq-wrap' });
    root.dataset.cqPanel = store.projectName;
    const topbar = el('header', { className: 'cq-topbar' },
      el('div', { className: 'cq-topbar-left' },
        el('button', {
          type: 'button',
          className: 'cq-tab-btn',
          id: 'cq-git-back',
          textContent: '← 返回项目列表',
          onClick: () => close(),
        }),
        el('span', { className: 'cq-mono cq-muted', textContent: store.projectName })
      ),
      el('button', {
        type: 'button',
        className: 'cq-icon-btn',
        title: '刷新',
        'aria-label': '刷新',
        textContent: '↻',
        onClick: () => loadData(),
      })
    );
    wrap.appendChild(topbar);
    const container = el('div', { className: 'cq-git-evidence' });
    renderCandidateEvidenceCards(container, store, {
      onSelectCandidate: (id) => {
        store.selectedId = id;
        store.notice = '';
        render();
      },
      onSelectEvidenceTab: (tab) => {
        store.evidenceTab = tab;
        render();
      },
      onAction: (action, change) => runAction(action, change),
    });
    wrap.appendChild(container);
    root.appendChild(wrap);
    store.host.appendChild(root);
  }

  function close() {
    store.host?.remove();
    store.host = null;
    scroll.removeAttribute('data-cq-tab');
    setStore(pane, null);
  }

  store.loadData = loadData;
  store.render = render;
  store.close = close;

  loadData();
  return store;
}

/** 重渲候选 / 证据视图（保持同一申请对象）。 */
export async function rerenderGitEvidenceView(pane) {
  const store = getStore(pane);
  if (!store) return;
  await store.loadData();
}
