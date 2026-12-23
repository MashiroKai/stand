// userTodoSidebar.js — 侧边栏「待办」面板体（收藏下方；2026-12-23 作者令批）。
//
// 交互面（本文件自画 DOM，#panel-usertodos 容器由 index.html 注册表挂）：
//   · 过滤 tab：待处理 / 已完成 / 已取消（带计数，aria-pressed 单选）；
//   · 新建表单（作者手写待办；引擎侧同 REST mutate 腿）；
//   · 条目：勾完成（checkbox 语义）· 点标题/箭头展开详情 · 详情内 完成/取消/重开/编辑；
//   · 状态面：加载 / 空（分过滤文案）/ 错误（重试）；
//   · 数据 = userTodoStore（REST 快照 + WS userTodosChanged 全量帧），badge 在 store。
// 键盘可达：全部操作落在 button / input / textarea 原生焦点面上。
import { t } from '../i18n.js';
import {
  getUserTodos, hasUserTodoError, syncUserTodos, mutateUserTodo, onUserTodosChange,
} from '../userTodoStore.js';

let mounted = false;
/** 当前过滤：'open' | 'done' | 'cancelled'。 */
let filter = 'open';
/** 展开的条目 id（一次一个）。 */
let expandedId = null;
/** 编辑中的条目 id（null = 无；'new' = 新建表单）。 */
let editingId = null;

function fmtDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function isOverdue(todo) {
  return todo.status === 'open' && Number(todo.dueAt) > 0 && todo.dueAt < Date.now();
}

/** datetime-local 输入值 → epoch ms（本地时区）；空 = null。 */
function dueInputToMs(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** epoch ms → datetime-local 输入值（本地时区）。 */
function msToDueInput(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ── 编辑/新建表单（新建与编辑共用一份构造） ────────────────────────────

function buildEditor(todo, container, repaint) {
  const form = el('div', 'ut-composer');
  form.setAttribute('role', 'form');
  const title = el('input', 'ut-input');
  title.type = 'text';
  title.placeholder = t('usertodo.newTitlePh');
  title.value = todo ? todo.title : '';
  title.setAttribute('aria-label', t('usertodo.newTitlePh'));
  const detail = el('textarea', 'ut-textarea');
  detail.placeholder = t('usertodo.newDetailPh');
  detail.value = (todo && todo.detail) || '';
  detail.setAttribute('aria-label', t('usertodo.newDetailPh'));
  const dueRow = el('div', 'ut-due-row');
  const dueLabel = el('label', null, t('usertodo.due'));
  const due = el('input', 'ut-input');
  due.type = 'datetime-local';
  due.value = todo ? msToDueInput(todo.dueAt) : '';
  due.setAttribute('aria-label', t('usertodo.due'));
  dueRow.append(dueLabel, due);
  const actions = el('div', 'ut-actions');
  const save = el('button', 'ut-btn ut-btn--primary', t('usertodo.save'));
  save.type = 'button';
  const cancel = el('button', 'ut-btn', t('usertodo.cancelEdit'));
  cancel.type = 'button';
  actions.append(cancel, save);
  form.append(title, detail, dueRow, actions);

  const fail = () => window.__showToast?.(t('usertodo.mutateFailed'), 'error');
  save.addEventListener('click', () => {
    const trimmed = title.value.trim();
    if (!trimmed) { title.focus(); return; }
    const payload = {
      title: trimmed,
      detail: detail.value.trim(),
      dueAt: dueInputToMs(due.value) || '',
    };
    if (todo) {
      mutateUserTodo('update', { id: todo.id, ...payload }).then(repaint).catch(fail);
    } else {
      mutateUserTodo('create', payload).then(repaint).catch(fail);
    }
    editingId = null;
  });
  cancel.addEventListener('click', () => {
    editingId = null;
    repaint();
  });
  container.appendChild(form);
  if (!todo) title.focus();
  return form;
}

// ── 条目行 ──────────────────────────────────────────────────────────────

function buildItem(todo, list, repaint) {
  const item = el('div', 'ut-item');
  item.dataset.todoId = todo.id;
  if (todo.status === 'done') item.classList.add('is-done');
  if (todo.status === 'cancelled') item.classList.add('is-cancelled');

  const main = el('div', 'ut-row-main');
  // 勾完成：open/done 可切换（cancelled 行禁用勾，走「重新打开」）。
  const check = el('button', 'ut-check', '✓');
  check.type = 'button';
  check.setAttribute('aria-pressed', String(todo.status === 'done'));
  check.setAttribute('aria-label', t(todo.status === 'done' ? 'usertodo.reopen' : 'usertodo.checkAria'));
  check.disabled = todo.status === 'cancelled';
  const fail = () => window.__showToast?.(t('usertodo.mutateFailed'), 'error');
  check.addEventListener('click', () => {
    const op = todo.status === 'done' ? 'reopen' : 'complete';
    mutateUserTodo(op, { id: todo.id }).then(repaint).catch(fail);
  });
  main.appendChild(check);

  const body = el('div', 'ut-item-body');
  const titleBtn = el('span', 'ut-item-title', todo.title);
  titleBtn.setAttribute('role', 'button');
  titleBtn.tabIndex = 0;
  const toggle = () => {
    expandedId = expandedId === todo.id ? null : todo.id;
    repaint();
  };
  titleBtn.addEventListener('click', toggle);
  titleBtn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  });
  body.appendChild(titleBtn);

  const meta = el('div', 'ut-item-meta');
  if (Number(todo.dueAt) > 0) {
    const dueChip = el('span', `ut-chip ut-chip--due${isOverdue(todo) ? ' ut-chip--overdue' : ''}`,
      `${t(isOverdue(todo) ? 'usertodo.overdue' : 'usertodo.due')} ${fmtDate(todo.dueAt)}`);
    meta.appendChild(dueChip);
  }
  if (todo.status !== 'open') {
    meta.appendChild(el('span', 'ut-chip', t(todo.status === 'done' ? 'usertodo.tabDone' : 'usertodo.tabCancelled')));
  }
  if (todo.sourceBot) {
    meta.appendChild(el('span', 'ut-chip ut-chip--src', `${t('usertodo.from')} ${todo.sourceBot}`));
  }
  body.appendChild(meta);
  main.appendChild(body);

  const expand = el('button', 'ut-expand', expandedId === todo.id ? '▾' : '▸');
  expand.type = 'button';
  expand.setAttribute('aria-expanded', String(expandedId === todo.id));
  expand.setAttribute('aria-label', t('usertodo.expandAria'));
  expand.addEventListener('click', toggle);
  main.appendChild(expand);
  item.appendChild(main);

  if (expandedId === todo.id) {
    const box = el('div', 'ut-detail');
    if (todo.detail) box.appendChild(el('div', 'ut-detail-text', todo.detail));
    const metaBits = [`${t('usertodo.created')} ${fmtDate(todo.createdAt)}`];
    if (todo.sourceSession) metaBits.push(`${t('usertodo.session')} ${todo.sourceSession}`);
    if (todo.sourceTaskId) metaBits.push(`${t('usertodo.taskLabel')} ${todo.sourceTaskId}`);
    box.appendChild(el('div', 'ut-detail-meta', metaBits.join(' · ')));
    const actions = el('div', 'ut-detail-actions');
    const edit = el('button', 'ut-btn', t('usertodo.edit'));
    edit.type = 'button';
    edit.addEventListener('click', () => { editingId = todo.id; repaint(); });
    actions.appendChild(edit);
    if (todo.status === 'open') {
      const done = el('button', 'ut-btn', t('usertodo.complete'));
      done.type = 'button';
      done.addEventListener('click', () => mutateUserTodo('complete', { id: todo.id }).then(repaint).catch(fail));
      const cancelBtn = el('button', 'ut-btn', t('usertodo.cancelItem'));
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => mutateUserTodo('cancel', { id: todo.id }).then(repaint).catch(fail));
      actions.append(done, cancelBtn);
    } else if (todo.status === 'done') {
      const reopen = el('button', 'ut-btn', t('usertodo.reopen'));
      reopen.type = 'button';
      reopen.addEventListener('click', () => mutateUserTodo('reopen', { id: todo.id }).then(repaint).catch(fail));
      actions.appendChild(reopen);
    } else {
      const reopen = el('button', 'ut-btn', t('usertodo.reopen'));
      reopen.type = 'button';
      reopen.addEventListener('click', () => mutateUserTodo('reopen', { id: todo.id }).then(repaint).catch(fail));
      actions.appendChild(reopen);
    }
    box.appendChild(actions);
    item.appendChild(box);
  }

  if (editingId === todo.id) {
    const holder = el('div');
    buildEditor(todo, holder, repaint);
    item.appendChild(holder.firstChild);
  }
  list.appendChild(item);
}

// ── 面板装配（幂等挂载） ────────────────────────────────────────────────

export function mountUserTodoSidebar() {
  if (mounted) return;
  const panel = document.getElementById('panel-usertodos');
  if (!panel) return;
  mounted = true;
  panel.classList.add('user-todo-panel');
  panel.replaceChildren();

  // 头部：panel-header/panel-title 共享族（收藏/消息同款）+ 新建钮。
  const header = el('div', 'panel-header');
  const title = el('span', 'panel-title', t('usertodo.panelTitle'));
  title.dataset.i18n = 'usertodo.panelTitle';
  const newBtn = el('button', 'ut-btn', t('usertodo.new'));
  newBtn.type = 'button';
  newBtn.id = 'usertodo-new-btn';
  newBtn.setAttribute('aria-label', t('usertodo.new'));
  newBtn.addEventListener('click', () => {
    editingId = editingId === 'new' ? null : 'new';
    expandedId = null;
    paint();
  });
  header.append(title, newBtn);

  const tabs = el('div', 'ut-tabs');
  tabs.setAttribute('role', 'tablist');
  const list = el('div', 'ut-list');
  list.setAttribute('role', 'list');
  const composerSlot = el('div');
  panel.append(header, tabs, composerSlot, list);

  const repaint = () => paint();

  function paint() {
    // tabs
    tabs.replaceChildren();
    const all = getUserTodos();
    const counts = {
      open: all.filter((x) => x.status === 'open').length,
      done: all.filter((x) => x.status === 'done').length,
      cancelled: all.filter((x) => x.status === 'cancelled').length,
    };
    for (const key of ['open', 'done', 'cancelled']) {
      const tab = el('button', 'ut-tab', t(`usertodo.tab${key[0].toUpperCase()}${key.slice(1)}`));
      tab.type = 'button';
      tab.setAttribute('aria-pressed', String(filter === key));
      tab.appendChild(el('span', 'ut-tab-count', String(counts[key])));
      tab.addEventListener('click', () => { filter = key; expandedId = null; editingId = null; paint(); });
      tabs.appendChild(tab);
    }
    // 新建表单
    composerSlot.replaceChildren();
    if (editingId === 'new') buildEditor(null, composerSlot, repaint);
    // 列表 + 状态面
    list.replaceChildren();
    if (hasUserTodoError() && !all.length) {
      const err = el('div', 'ut-state', t('usertodo.error'));
      const retry = el('button', 'ut-btn', t('usertodo.retry'));
      retry.type = 'button';
      retry.addEventListener('click', () => { void syncUserTodos({ force: true }); });
      err.appendChild(retry);
      list.appendChild(err);
      return;
    }
    if (!all.length) {
      list.appendChild(el('div', 'ut-state', t('usertodo.emptyOpen')));
      return;
    }
    const picked = all.filter((x) => x.status === filter);
    if (!picked.length) {
      list.appendChild(el('div', 'ut-state', t(`usertodo.empty${filter[0].toUpperCase()}${filter.slice(1)}`)));
      return;
    }
    for (const todo of picked) buildItem(todo, list, repaint);
  }

  onUserTodosChange(() => {
    // 引擎帧到达后若当前过滤下条目变化即重绘（简单整面重绘，列表 ≤ 上限 500）。
    paint();
  });
  void syncUserTodos();
  paint();
}
