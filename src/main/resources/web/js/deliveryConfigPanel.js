// deliveryConfigPanel.js — 交付配置面板（#4801 批 2026-12-14；台账 #5608 自动分档批 2026-12-20）：
// 项目 tabs + 两数字（本地分支/工作树）+ 模式开关（A·手动开发 / B·Auto FIFO Merge）+
// 自动分档卡（derived-verified 仓：平时/发布行 + 为什么是这档 + 预算控件）+
// 推导结果卡（未登记仓：三档候选 + 实测采用并切 B）+ 四项配置（基线/目标/门禁/保护目标）+ 保存。
// 读 = GET /api/projects/<name>/delivery-config（Git 实读数字 + gateTiers 推导 + gateTierDecision 审计行）；
// 写 = PUT（expectedVersion CAS）；登记实测 = POST .../verify-gate（隔离 HEAD 工作树跑绿才登记）。
// 校验在 DeliveryConfigStore——409 拒绝框只给人话：不出现 HTTP 码、error code、文件名。
import { fetchDeliveryConfig, putDeliveryConfig, verifyGateDeliveryConfig } from './nodeData.js';
import { bindUiSegmentedBar } from './uiKit.js';
import { createStandSelect } from './components/standSelect.js';
import { t } from './i18n.js';

const STORE_SYM = Symbol.for('stand.deliveryConfigStore');
// 分段切换条只适合少量选项（segmented-switch-bar-spec §1：2–5 个）；项目数超过此档
// 改用全站唯一单级选择器 createStandSelect（selector-standard-spec §1/§2/§4）；
// 否则 48 个项目会被压成逐字竖排的「字云」（面板标准整改批一）。
const PROJECT_SEG_MAX = 5;
// 「自定义…」哨兵值带尾空格：git 分支名不含空格，不可能与真实分支名相撞。
const CUSTOM_BRANCH = '__dcp_custom__ ';

/** 模式说明（一句为限，随所选模式切换）。 */
const MODE_NOTES = {
  A: '开工前先问是否建树/基线，完成后问合并去向；引擎不自动建树、不自动合入。',
  B: '派发即绑定托管树，完成入队 FIFO，门禁全绿自动合入并回收。',
};

/** 档位来源三态徽标文案（台账 #5608：manual / derived-verified / derived-unverified）。 */
const SOURCE_LABELS = {
  manual: '人工登记',
  'derived-verified': '自动推导 · 已实测',
  'derived-unverified': '自动推导 · 未实测',
};

/** 平时档预算预设（毫秒；0 = 不限，仍受引擎门检硬上限截断）。 */
const BUDGET_PRESETS = [
  { ms: 10 * 60 * 1000, label: '10 分钟' },
  { ms: 15 * 60 * 1000, label: '15 分钟' },
  { ms: 30 * 60 * 1000, label: '30 分钟' },
  { ms: 0, label: '不限' },
];

/** 毫秒 → 人读时长（耗时 tag / 理由行）。 */
function fmtDur(ms) {
  if (ms == null || ms <= 0) return '—';
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return s > 0 ? `${m}m${String(s).padStart(2, '0')}s` : `${m}m`;
}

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

/** 服务端配置 → 面板草稿（选择器显示值）。配置里未设的基线/目标默认选中当前分支。 */
function syncDraft(store) {
  const c = store.config;
  const currentBranch = store.currentBranch || '';
  const dev = (c && c.developmentLine) || '';
  const integ = (c && c.integrationLine) || '';
  store.draftMode = c && (c.mode === 'B') ? 'B' : 'A';
  store.draftDev = dev.trim() ? dev : currentBranch;
  store.draftInt = integ.trim() ? integ : currentBranch;
  store.draftGate = (c && c.acceptCheck) || '';
  store.draftProtected = Array.isArray(c && c.protectedTargets)
    ? c.protectedTargets.filter((v) => typeof v === 'string')
    : [];
  store.draftProtectedCustom = '';
}

/** 推导三档候选里的推荐档（样稿口径：标准门为平衡点；缺则快速门 → 全量门）。 */
function recommendedTier(gateTiers) {
  const order = ['standard', 'fast', 'full'];
  for (const tier of order) {
    const hit = (gateTiers || []).find((x) => x.tier === tier && x.present);
    if (hit) return hit;
  }
  return null;
}

/**
 * 统一挂载的交付配置面板（projectTab.ensureScroll 单点挂载进 .cq-top-host）。
 * @param {HTMLElement} pane
 * @param {{host?: HTMLElement|null}} [opts]
 */
export function mountDeliveryConfigPanel(pane, opts = {}) {
  if (!pane) return null;
  let store = getStore(pane);
  if (!store) {
    store = {
      pane,
      host: opts.host || null,
      projectNames: [],
      projectName: '',
      config: null,
      numbers: null,
      branches: [],
      currentBranch: '',
      gateCandidates: [],
      gateTiers: [],
      gateTierDecision: null,
      customDev: false,
      customInt: false,
      focusId: '',
      fieldPickers: [],
      loading: false,
      loadSeq: 0,
      saving: false,
      verifying: false,
      error: '',
      reject: null,
      whyOpen: false,
      advOpen: false,
      recoTier: 'standard',
      draftMode: 'A',
      draftDev: '',
      draftInt: '',
      draftGate: '',
      draftProtected: [],
      draftProtectedCustom: '',
      picker: null,
      loadData: async () => {},
      render: () => {},
    };
    setStore(pane, store);
  }
  if (opts.host) store.host = opts.host;

  async function loadData() {
    if (!store.projectName) return;
    const seq = ++store.loadSeq;
    const target = store.projectName;
    store.loading = true;
    store.error = '';
    render();
    try {
      const data = await fetchDeliveryConfig(target);
      if (seq !== store.loadSeq || target !== store.projectName) return;
      store.config = data && data.config ? data.config : null;
      store.numbers = data && data.numbers ? data.numbers : null;
      store.branches = Array.isArray(data && data.branches)
        ? Array.from(new Set(data.branches.filter((b) => typeof b === 'string' && b.trim())))
        : [];
      store.currentBranch = data && typeof data.currentBranch === 'string' ? data.currentBranch.trim() : '';
      store.gateCandidates = Array.isArray(data && data.gateCandidates)
        ? data.gateCandidates.filter((c) => c && typeof c.command === 'string' && c.command.trim())
        : [];
      store.gateTiers = Array.isArray(data && data.gateTiers) ? data.gateTiers : [];
      store.gateTierDecision = (data && data.gateTierDecision) || null;
      store.customDev = false;
      store.customInt = false;
      syncDraft(store);
      store.reject = null;
    } catch (err) {
      if (seq !== store.loadSeq) return;
      store.error = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === store.loadSeq) {
        store.loading = false;
        render();
      }
    }
  }

  /** @param {string} name */
  function selectProject(name) {
    if (!name || name === store.projectName) return;
    store.projectName = name;
    store.reject = null;
    store.error = '';
    store.config = null;
    store.numbers = null;
    store.branches = [];
    store.currentBranch = '';
    store.gateCandidates = [];
    store.gateTiers = [];
    store.gateTierDecision = null;
    store.customDev = false;
    store.customInt = false;
    store.draftProtected = [];
    store.draftProtectedCustom = '';
    store.whyOpen = false;
    store.advOpen = false;
    store.recoTier = 'standard';
    loadData();
  }

  /**
   * 项目选择器（项目数 > PROJECT_SEG_MAX 时使用）：全站唯一单级选择器
   * createStandSelect——触发胶囊单行（长名省略在胶囊内）、菜单项名称折行读全、
   * 可搜索、双端零溢出；当前项目在触发胶囊上一眼可见。
   * 复用同一实例，render 重入不产生悬挂菜单。
   */
  function ensureProjectPicker() {
    const options = store.projectNames.map((nm) => ({ value: nm, label: nm }));
    if (!store.picker) {
      store.picker = createStandSelect({
        multiple: false,
        searchable: true,
        className: 'dcp-project-picker',
        ariaLabel: t('deliveryConfig.switchProject'),
        searchPlaceholder: t('deliveryConfig.searchProject'),
        emptyText: t('deliveryConfig.noProjectMatch'),
        options,
        value: store.projectName || '',
        onChange: (val) => { if (val) selectProject(String(val)); },
      });
    } else {
      store.picker.setOptions(options);
      store.picker.setValue(store.projectName || '');
    }
    return store.picker;
  }

  /** @param {'A'|'B'} m */
  function setMode(m) {
    if (m !== 'A' && m !== 'B') return;
    if (m === store.draftMode) return;
    store.draftMode = m;
    render();
  }

  async function save() {
    if (store.saving || !store.projectName || !store.config) return;
    const from = store.config.mode || 'A';
    const to = store.draftMode;
    const modeChanged = to !== from;
    store.saving = true;
    store.reject = null;
    render();
    try {
      const data = await putDeliveryConfig(store.projectName, {
        expectedVersion: store.config.version,
        mode: store.draftMode,
        developmentLine: store.draftDev.trim(),
        integrationLine: store.draftInt.trim(),
        acceptCheck: store.draftGate.trim(),
        protectedTargets: Array.isArray(store.draftProtected) ? store.draftProtected.slice() : [],
      });
      if (data && data.config) {
        store.config = data.config;
        syncDraft(store);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      store.reject = {
        title: modeChanged ? `切换被拒绝：${from} → ${to}` : '保存被拒绝',
        reason,
        result: `配置没改，还是 ${from}`,
      };
    }
    store.saving = false;
    render();
  }

  /** 平时档预算改写（立即生效，不动模式与其余字段）。 */
  async function setBudget(ms) {
    if (store.saving || !store.projectName || !store.config) return;
    store.saving = true;
    store.reject = null;
    render();
    try {
      const data = await putDeliveryConfig(store.projectName, {
        expectedVersion: store.config.version,
        gateBudgetMs: ms,
      });
      if (data && data.config) {
        store.config = data.config;
        syncDraft(store);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      store.reject = { title: '预算没改成', reason, result: `还是 ${fmtDur(store.config.gateBudgetMs)}（${ms === 0 ? '不限' : '上限内最严'}` + '）' };
    }
    store.saving = false;
    render();
  }

  /**
   * 一键「采用并切到 B」（台账 #5608 作者裁定 ①）：先在隔离 HEAD 工作树实测推导命令
   * （跑绿才登记），绿 = PUT gateTier + gateSource=derived-verified + mode B；红 = 如实报原因。
   * @param {string} tier 'fast' | 'standard' | 'full'
   */
  async function adoptTier(tier) {
    if (store.verifying || store.saving || !store.projectName) return;
    store.verifying = tier;
    store.reject = null;
    render();
    try {
      const res = await verifyGateDeliveryConfig(store.projectName, tier);
      if (!res.verified) {
        const tail = String(res.outputTail || '').trim().split('\n').filter(Boolean).pop() || '';
        store.verifying = false;
        store.reject = {
          title: `实测未通过，没有登记（${tier === 'fast' ? '快速门' : tier === 'full' ? '全量门' : '标准门'}）`,
          reason: tail ? `命令跑红（exit ${res.exit}）：${tail}` : `命令跑红（exit ${res.exit}）`,
          result: '来源仍是「自动推导 · 未实测」，未参与自动合入；可换一档或手填',
        };
        render();
        return;
      }
      const data = await putDeliveryConfig(store.projectName, {
        expectedVersion: store.config ? store.config.version : 1,
        mode: 'B',
        gateTier: tier,
        gateSource: 'derived-verified',
        gateBudgetMs: store.config && typeof store.config.gateBudgetMs === 'number' ? store.config.gateBudgetMs : 15 * 60 * 1000,
      });
      if (data && data.config) {
        store.config = data.config;
        syncDraft(store);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      store.reject = {
        title: '采用被拒绝',
        reason,
        result: '门禁没有登记，模式也没切',
      };
    }
    store.verifying = false;
    render();
  }

  /**
   * 分支字段（基线 developmentLine / 目标 integrationLine）：
   * 单选标准选择器（选项 = 本地分支名单，数据源 GET branches/currentBranch）＋末尾「自定义…」
   * 始终是下拉选框，无本地分支时也不退回自由文本输入；选「自定义…」才带出单行输入（填列表外分支名）。
   * 当前分支默认选中并标注「当前分支」；当前值不在分支名单里时不丢：作为保留项留在菜单里并标注「当前值，不在本地分支里」。
   * @param {string} label
   * @param {string} testId
   * @param {'draftDev'|'draftInt'} draftKey
   * @param {'customDev'|'customInt'} customKey
   */
  function branchField(label, testId, draftKey, customKey) {
    const branches = Array.isArray(store.branches) ? store.branches : [];
    const currentBranch = store.currentBranch || '';
    const current = store[draftKey] || '';
    const customOpen = !!store[customKey];
    const cur = current.trim();
    const options = branches.map((b) => ({
      value: b,
      label: b,
      ...(b === currentBranch ? { desc: t('deliveryConfig.currentBranchTag') } : {}),
    }));
    if (currentBranch && !branches.includes(currentBranch)) {
      options.unshift({ value: currentBranch, label: currentBranch, desc: t('deliveryConfig.currentBranchTag') });
    }
    if (!customOpen && cur && cur !== currentBranch && !branches.includes(cur)) {
      options.unshift({ value: cur, label: cur, desc: t('deliveryConfig.currentValueNotListed') });
    }
    options.push({ value: CUSTOM_BRANCH, label: t('deliveryConfig.customValue') });
    const picker = createStandSelect({
      multiple: false,
      fullWidth: true,
      searchable: true,
      className: 'dcp-branch-picker',
      ariaLabel: label,
      placeholder: t('deliveryConfig.selectBranch'),
      emptyText: t('deliveryConfig.noBranchMatch'),
      searchPlaceholder: t('deliveryConfig.searchBranch'),
      options,
      value: customOpen ? CUSTOM_BRANCH : current,
      onChange: (val) => {
        if (val === CUSTOM_BRANCH) {
          store[customKey] = true;
          store.focusId = `${testId}-custom`;
        } else {
          store[customKey] = false;
          store[draftKey] = String(val || '');
          store.focusId = `${testId}-trigger`;
        }
        render();
      },
    });
    picker.trigger.id = `${testId}-trigger`;
    store.fieldPickers.push(picker);
    const kids = [
      el('label', { className: 'dcp-field-label', for: `${testId}-trigger`, textContent: label }),
      picker.el,
    ];
    if (customOpen) {
      kids.push(el('input', {
        type: 'text',
        className: 'dcp-field-input cq-mono dcp-custom-input',
        id: `${testId}-custom`,
        value: current,
        placeholder: t('deliveryConfig.customBranchPlaceholder'),
        spellcheck: 'false',
        onInput: (e) => { store[draftKey] = /** @type {HTMLInputElement} */ (e.target).value; },
      }));
    }
    return el('div', { className: 'dcp-field' }, ...kids);
  }

  /**
   * 门禁字段：保留单行输入（可手改）＋候选选择器（按来源分组，选中即填入输入框）。
   * 候选为一次性建议：选完触发器复位为「候选」，输入框内容才是唯一草稿值。
   */
  function gateField() {
    const input = /** @type {HTMLInputElement} */ (el('input', {
      type: 'text',
      className: 'dcp-field-input cq-mono',
      id: 'dcp-gate',
      value: store.draftGate,
      placeholder: '单行命令，留空 = 未配置',
      spellcheck: 'false',
      onInput: (e) => { store.draftGate = /** @type {HTMLInputElement} */ (e.target).value; },
    }));
    const cands = Array.isArray(store.gateCandidates) ? store.gateCandidates : [];
    let candPicker = null;
    if (cands.length > 0) {
      const options = cands.map((c) => ({
        value: String(c.command),
        label: String(c.label || c.command),
        desc: c.label && c.label !== c.command ? String(c.command) : '',
        group: String(c.source || ''),
      }));
      candPicker = createStandSelect({
        multiple: false,
        searchable: true,
        className: 'dcp-cand-picker',
        ariaLabel: t('deliveryConfig.gateCandidatesAria'),
        placeholder: t('deliveryConfig.gateCandidates'),
        emptyText: t('deliveryConfig.noGateCandidates'),
        searchPlaceholder: t('deliveryConfig.searchCandidates'),
        options,
        value: '',
        onChange: (val) => {
          if (!val) return;
          store.draftGate = String(val);
          input.value = store.draftGate;
          if (candPicker) candPicker.setValue('');
        },
      });
      store.fieldPickers.push(candPicker);
    }
    return el('div', { className: 'dcp-field' },
      el('label', { className: 'dcp-field-label', for: 'dcp-gate', textContent: '门禁 acceptCheck' }),
      el('div', { className: 'dcp-gate-row' }, input, candPicker ? candPicker.el : null)
    );
  }

  /**
   * 保护目标：标准多选（createStandSelect multiple，候选 = 本地分支 + 当前值保留项）＋
   * 既有单行输入与按钮加自定义通配（只支持精确分支名或单个 * 结尾前缀，如 hotfix-*，不新造选择器控件）。
   * 当前值即使不在本地分支里（如 main、release*）也作为已选项保留。
   */
  function protectedField() {
    const branches = Array.isArray(store.branches) ? store.branches : [];
    const selected = Array.isArray(store.draftProtected) ? store.draftProtected : [];
    const branchSet = new Set(branches);
    const preserved = selected
      .filter((v) => !branchSet.has(v))
      .map((v) => ({ value: v, label: v, desc: t('deliveryConfig.currentValueNotListed') }));
    const options = [...branches.map((b) => ({ value: b, label: b })), ...preserved];
    const emptyNote = el('span', {
      className: 'cq-muted cq-fs-sm dcp-protected-empty-note',
      id: 'dcp-protected-empty-note',
      textContent: t('deliveryConfig.protectedEmptyNote'),
      hidden: selected.length > 0,
    });
    const picker = createStandSelect({
      multiple: true,
      clearable: true,
      searchable: true,
      fullWidth: true,
      className: 'dcp-protected-picker',
      ariaLabel: '保护目标',
      placeholder: t('deliveryConfig.selectProtected'),
      emptyText: t('deliveryConfig.noBranchMatch'),
      searchPlaceholder: t('deliveryConfig.searchBranch'),
      clearLabel: t('deliveryConfig.clearSelection'),
      options,
      value: selected,
      onChange: (val) => {
        store.draftProtected = Array.isArray(val) ? val.map(String) : [];
        emptyNote.hidden = store.draftProtected.length > 0;
      },
    });
    picker.trigger.id = 'dcp-protected-trigger';
    store.fieldPickers.push(picker);

    function addCustom() {
      const raw = String(store.draftProtectedCustom || '').trim();
      if (!raw) return;
      const next = Array.isArray(store.draftProtected) ? store.draftProtected.slice() : [];
      if (!next.includes(raw)) next.push(raw);
      store.draftProtected = next;
      store.draftProtectedCustom = '';
      store.focusId = 'dcp-protected-custom';
      render();
    }

    const customInput = el('input', {
      type: 'text',
      className: 'dcp-field-input cq-mono',
      id: 'dcp-protected-custom',
      value: store.draftProtectedCustom,
      placeholder: t('deliveryConfig.customProtectedPlaceholder'),
      spellcheck: 'false',
      maxlength: '120',
      'aria-describedby': 'dcp-protected-format',
      onInput: (e) => { store.draftProtectedCustom = /** @type {HTMLInputElement} */ (e.target).value; },
      onKeyDown: (e) => {
        if (/** @type {KeyboardEvent} */ (e).key === 'Enter') {
          e.preventDefault();
          addCustom();
        }
      },
    });
    const addBtn = el('button', {
      type: 'button',
      className: 'cq-btn',
      id: 'dcp-protected-add',
      textContent: t('deliveryConfig.addProtected'),
      onClick: () => addCustom(),
    });
    return el('div', { className: 'cq-section dcp-protected' },
      el('label', { className: 'dcp-field-label', for: 'dcp-protected-trigger', textContent: '保护目标' }),
      picker.el,
      el('div', { className: 'dcp-protected-custom-row' }, customInput, addBtn),
      el('span', {
        className: 'cq-muted cq-fs-sm dcp-protected-format',
        id: 'dcp-protected-format',
        textContent: t('deliveryConfig.protectedFormatHint'),
      }),
      emptyNote
    );
  }

  /** 档位显示名。 */
  function tierLabel(tier) {
    return tier === 'fast' ? '快速门' : tier === 'full' ? '全量门' : '标准门';
  }

  /**
   * 自动分档卡（台账 #5608 样稿①）：derived-verified 仓专属——平时/发布行 +
   * 「为什么是这档」展开（目标线 / 档位实测 / 预算 / 规则 / 审计）+ 预算控件。
   */
  function autoMainCard() {
    const c = store.config;
    const d = store.gateTierDecision;
    const durations = (c && c.gateDurationMs) || {};
    const budgetMs = typeof c.gateBudgetMs === 'number' ? c.gateBudgetMs : 15 * 60 * 1000;
    const fixedTier = c.gateTier && c.gateTier !== 'auto' ? c.gateTier : '';
    const shownTier = (d && d.chosenTier) || fixedTier || recommendedTier(store.gateTiers)?.tier || '';
    const shownDur = shownTier ? durations[shownTier] : null;

    const whyRows = [];
    if (d) {
      const durCells = ['fast', 'standard', 'full'].map((id) => {
        const ms = d.tierDurations ? d.tierDurations[id] : null;
        const isChosen = d.chosenTier === id;
        if (ms == null) return `${tierLabel(id)} 无实测`;
        return `${isChosen ? '✓' : '✗'} ${tierLabel(id)} ${fmtDur(ms)}${isChosen ? '（选中）' : ''}`;
      });
      whyRows.push(['档位实测', durCells.join('　')]);
      const cap = d.budgetMs > 0 && d.hardCapMs > 0 ? Math.min(d.budgetMs, d.hardCapMs) : d.hardCapMs;
      whyRows.push(['预算', `${d.budgetMs > 0 ? fmtDur(d.budgetMs) : '不限'}（引擎合入门检硬上限 ${fmtDur(d.hardCapMs)}${d.budgetMs > d.hardCapMs ? '；预算超出按硬上限执行' : ''}）`]);
      whyRows.push(['理由', d.reason || '—']);
      whyRows.push(['审计', `本行为 ${d.decidedAt} 决策（平时档）`]);
    } else {
      whyRows.push(['档位实测', ['fast', 'standard', 'full'].map((id) => `${tierLabel(id)} ${durations[id] != null ? fmtDur(durations[id]) : '无实测'}`).join('　')]);
      whyRows.push(['预算', `${budgetMs > 0 ? fmtDur(budgetMs) : '不限'}（引擎合入门检硬上限 20 分钟）`]);
      whyRows.push(['审计', '还没有自动分档记录；首次 B 模式自动合入决策后，这里显示选中档与理由']);
    }

    const why = el('div', { className: 'dcp-why', hidden: !store.whyOpen, id: 'dcp-why' },
      ...whyRows.map(([k, v]) => el('div', { className: 'dcp-why-row' },
        el('span', { className: 'k', textContent: k }),
        el('p', { textContent: v })
      ))
    );

    const budgetSeg = el('div', { className: 'dcp-budget-seg', role: 'group', 'aria-label': '平时档预算' },
      ...BUDGET_PRESETS.map((p) => el('button', {
        type: 'button',
        className: `dcp-budget-btn${p.ms === budgetMs ? ' active' : ''}`,
        textContent: p.label,
        disabled: store.saving,
        onClick: () => setBudget(p.ms),
      }))
    );

    return el('div', { className: 'dcp-auto-main' },
      el('div', { className: 'dcp-auto-head' },
        el('span', { className: 'dcp-auto-badge', textContent: '自动分档' }),
        el('span', { className: 'dcp-auto-line' },
          `平时 → ${shownTier ? tierLabel(shownTier) : '按登记档'}${shownDur != null ? ` · 约 ${fmtDur(shownDur)}` : ''}`,
          el('span', { className: 'dcp-auto-sep', textContent: '｜' }),
          '发布 → 标准 / 全量门 · 走作者确认卡'
        )
      ),
      el('div', { className: 'dcp-auto-sub', textContent: '自动选择：预算内已实测档取最严；受保护目标仍必问你，永不自动合。' }),
      el('button', {
        type: 'button',
        className: 'dcp-why-toggle',
        'aria-expanded': String(!!store.whyOpen),
        'aria-controls': 'dcp-why',
        textContent: store.whyOpen ? '为什么是这档 ▴' : '为什么是这档 ▾',
        onClick: () => { store.whyOpen = !store.whyOpen; render(); },
      }),
      why,
      el('div', { className: 'dcp-budget-row' },
        el('span', { className: 'dcp-budget-label', textContent: '平时档预算' }),
        budgetSeg,
        el('span', { className: 'dcp-budget-note', textContent: '30 分钟 / 不限：合入门检按引擎硬上限 20 分钟执行' })
      )
    );
  }

  /**
   * 推导结果卡（台账 #5608 样稿③④）：未登记仓的三档候选 + 来源三态 + 实测耗时 +
   * 「采用并切到 B」一键（先实测跑绿才登记，红/超时如实报）。缺档灰显明说，不编造。
   */
  function deriveResultCard() {
    const tiers = Array.isArray(store.gateTiers) ? store.gateTiers : [];
    if (tiers.length === 0) return null;
    const reco = recommendedTier(tiers);
    const recoId = reco ? reco.tier : store.recoTier;
    const busy = store.verifying;

    const rows = tiers.map((tr) => {
      const isReco = tr.tier === recoId;
      if (!tr.present) {
        return el('div', { className: 'dcp-tier-row dcp-tier-miss', key: tr.tier },
          el('div', { className: 'dcp-tier-head' },
            el('span', { className: 'dcp-tier-name', textContent: tierLabel(tr.tier) }),
            el('span', { className: 'dcp-tag dcp-tag-miss', textContent: '未识别出' })
          ),
          el('div', { className: 'dcp-tier-cov', textContent: '仓内没有可对应的约定名声明（package.json / Makefile / CI 配置 / README）——识别不出就不猜。可在高级里手填。' })
        );
      }
      return el('div', { className: `dcp-tier-row${isReco ? ' reco' : ''}`, key: tr.tier },
        el('div', { className: 'dcp-tier-head' },
          el('span', { className: 'dcp-tier-name', textContent: tierLabel(tr.tier) }),
          isReco ? el('span', { className: 'dcp-tag dcp-tag-rec', textContent: '推荐' }) : null,
          el('span', { className: 'dcp-tag dcp-tag-dur', textContent: '待实测' }),
          el('span', { className: 'dcp-tag', textContent: '自动推导 · 未实测' })
        ),
        el('div', { className: 'dcp-tier-cmd cq-mono', textContent: tr.command || '' })
      );
    });

    const busyLabel = busy
      ? (busy === recoId ? '实测中…' : `实测中（${tierLabel(String(busy))}）…`)
      : `采用${tierLabel(recoId)}并切到 B`;
    return el('div', { className: 'dcp-derive-card' },
      el('div', { className: 'dcp-derive-title', textContent: '仓里没有登记门禁 —— 从仓内约定名推导出这些候选' }),
      el('div', { className: 'dcp-derive-sub', textContent: '读 package.json scripts、Makefile、CI 配置、README 声明（不跑任何命令）；点「采用」先在本仓隔离树实测，跑绿才登记。' }),
      ...rows,
      el('div', { className: 'dcp-save-row' },
        el('button', {
          type: 'button',
          className: 'cq-btn',
          textContent: '换一档 ▾',
          disabled: !!busy,
          onClick: () => {
            const order = ['standard', 'fast', 'full'].filter((id) => tiers.some((x) => x.tier === id && x.present));
            if (order.length === 0) return;
            const idx = order.indexOf(recoId);
            store.recoTier = order[(idx + 1) % order.length];
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'cq-btn cq-btn-primary',
          id: 'dcp-adopt',
          textContent: busyLabel,
          disabled: !!busy,
          onClick: () => adoptTier(recoId),
        })
      ),
      el('div', { className: 'dcp-footnote', textContent: '点「采用」= 实测跑绿后写入门禁并切 B，可随时在高级里改；来源三态：人工登记 / 自动推导·已实测 / 自动推导·未实测。' })
    );
  }

  /** 高级折叠：固定档 + 门禁命令（manual 来源 / 想固定档时用；默认不展开，不挡路）。 */
  function advancedSection() {
    const c = store.config;
    const fixed = c && c.gateTier && c.gateTier !== 'auto' ? c.gateTier : 'auto';
    const tiers = Array.isArray(store.gateTiers) ? store.gateTiers.filter((x) => x.present) : [];
    const seg = el('div', { className: 'dcp-budget-seg', role: 'group', 'aria-label': '固定档' },
      el('button', {
        type: 'button',
        className: `dcp-budget-btn${fixed === 'auto' ? ' active' : ''}`,
        textContent: '自动',
        onClick: () => saveGateTier('auto'),
      }),
      ...['fast', 'standard', 'full'].map((id) => {
        const has = tiers.some((x) => x.tier === id);
        return el('button', {
          type: 'button',
          className: `dcp-budget-btn${fixed === id ? ' active' : ''}`,
          textContent: tierLabel(id),
          title: has ? '' : '该档还没有实测通过的登记',
          onClick: () => saveGateTier(id),
        });
      })
    );
    return el('details', { className: 'dcp-adv' },
      el('summary', { className: 'dcp-adv-summary', textContent: '高级 ▾ — 固定某档 / 手填门禁（默认收起）' }),
      el('div', { className: 'dcp-field-label', textContent: '固定档' }),
      seg,
      gateField(),
      el('div', { className: 'cq-muted cq-fs-sm dcp-adv-hint', textContent: '留空 = 未配置；「自动」= 执行链每次按预算 ∧ 硬上限取最严已实测档。' })
    );
  }

  /** 固定档写入（PUT gateTier；auto = 回到自动分档）。 */
  async function saveGateTier(tier) {
    if (store.saving || !store.projectName || !store.config) return;
    store.saving = true;
    store.reject = null;
    render();
    try {
      const data = await putDeliveryConfig(store.projectName, {
        expectedVersion: store.config.version,
        gateTier: tier,
      });
      if (data && data.config) {
        store.config = data.config;
        syncDraft(store);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      store.reject = { title: '固定档没改成', reason, result: '保持原档' };
    }
    store.saving = false;
    render();
  }

  function render() {
    const host = store.host;
    if (!host) return;
    if (store.picker) store.picker.close();
    for (const p of store.fieldPickers) p.close();
    store.fieldPickers = [];
    host.textContent = '';
    const root = el('div', { className: 'cq-view', id: 'delivery-config-panel' });
    const wrap = el('div', { className: 'cq-wrap' });

    // 顶栏：标题 + 项目切换控件 + 刷新。
    // 少量项目（≤ PROJECT_SEG_MAX）沿用分段切换条；项目多时改用标准单级选择器，
    // 保证任何项目数下都不出现逐字竖排换行。
    const count = store.projectNames.length;
    const useSeg = count > 0 && count <= PROJECT_SEG_MAX;
    const projectControl = count > 0
      ? (useSeg
        ? (() => {
          const pills = el('nav', { className: 'ui-seg-bar ui-seg-bar--inline ui-seg-bar--compact cq-tabs', role: 'tablist', 'aria-label': t('deliveryConfig.switchProject') },
            ...store.projectNames.map((nm) => el('button', {
              type: 'button',
              className: `ui-seg-tab cq-tab-btn${nm === store.projectName ? ' active' : ''}`,
              role: 'tab',
              'aria-selected': String(nm === store.projectName),
              'data-cq-project': nm,
              textContent: nm,
              onClick: () => selectProject(nm),
            }))
          );
          bindUiSegmentedBar(pills);
          return pills;
        })()
        : ensureProjectPicker().el)
      : null;
    wrap.appendChild(el('header', { className: 'cq-topbar' },
      el('div', { className: 'cq-topbar-left dcp-topbar-left' },
        el('span', { className: 'dcp-title', textContent: '交付配置' }),
        projectControl
      ),
      el('button', {
        type: 'button',
        className: 'cq-icon-btn',
        id: 'dcp-refresh',
        title: '刷新',
        'aria-label': '刷新',
        textContent: '↻',
        disabled: !store.projectName,
        onClick: () => loadData(),
      })
    ));

    if (!store.projectName) {
      wrap.appendChild(el('div', { className: 'cq-panel cq-empty', textContent: '请先挂载项目' }));
    } else if (store.error) {
      // 非本机项目（台账 #5608 样稿⑥）：远端仓不读不推——一句话说清，不给半成品。
      const remote = /remote repository is unavailable/i.test(store.error);
      wrap.appendChild(el('div', { className: remote ? 'dcp-remote-note' : 'cq-panel cq-empty' },
        el('div', { textContent: remote
          ? '项目工作区在远端设备上——门禁推导不可用，请在该设备的面板里配置。本机只读登记，不做任何远程猜测。'
          : `加载失败：${store.error}` })
      ));
    } else {
      // 两数字：本地分支 / 工作树（Git 实读快照，无口径灰字）
      const n = store.numbers;
      wrap.appendChild(el('div', { className: 'cq-kpi-grid dcp-kpi-2' },
        el('div', { className: 'cq-kpi' },
          el('span', { className: 'cq-kpi-val', id: 'dcp-num-branches', textContent: n ? String(n.branches) : '—' }),
          el('span', { className: 'cq-kpi-label', textContent: '本地分支' })
        ),
        el('div', { className: 'cq-kpi' },
          el('span', { className: 'cq-kpi-val', id: 'dcp-num-worktrees', textContent: n ? String(n.worktrees) : '—' }),
          el('span', { className: 'cq-kpi-label', textContent: '工作树' })
        )
      ));

      const c = store.config;
      if (store.loading && !c) {
        wrap.appendChild(el('div', { className: 'cq-panel cq-empty dcp-derive-spin' },
          el('span', { className: 'dcp-spinner', 'aria-hidden': 'true' }),
          el('div', {},
            el('div', { className: 'dcp-derive-title', textContent: '正在读取门禁登记…' }),
            el('div', { className: 'dcp-derive-sub', textContent: '顺带按约定名推导三档候选（只读文件，不跑任何命令）' })
          )
        ));
      } else if (c) {
        const hasManualGate = !!(c.acceptCheck && String(c.acceptCheck).trim());
        const isDerivedVerified = c.gateSource === 'derived-verified';
        const tiers = Array.isArray(store.gateTiers) ? store.gateTiers : [];
        const hasPresent = tiers.some((x) => x.present);
        const showDerive = !hasManualGate && !isDerivedVerified && hasPresent;

        // 模式开关 + 一句话说明
        const modeBar = el('div', { className: 'ui-seg-bar ui-seg-bar--inline ui-seg-bar--compact dcp-mode-bar', role: 'tablist', 'aria-label': '交付模式' },
          el('button', {
            type: 'button',
            className: `ui-seg-tab dcp-mode-tab${store.draftMode === 'A' ? ' active' : ''}`,
            role: 'tab',
            'aria-selected': String(store.draftMode === 'A'),
            'data-dcp-mode': 'A',
            textContent: 'A · 手动开发',
            onClick: () => setMode('A'),
          }),
          el('button', {
            type: 'button',
            className: `ui-seg-tab dcp-mode-tab${store.draftMode === 'B' ? ' active' : ''}`,
            role: 'tab',
            'aria-selected': String(store.draftMode === 'B'),
            'data-dcp-mode': 'B',
            textContent: 'B · Auto FIFO Merge',
            onClick: () => setMode('B'),
          })
        );
        bindUiSegmentedBar(modeBar);

        const mainPanel = el('div', { className: 'cq-panel' });
        mainPanel.appendChild(el('div', { className: 'cq-section' },
          modeBar,
          el('p', { className: 'dcp-mode-note', id: 'dcp-mode-note', textContent: MODE_NOTES[store.draftMode] })
        ));

        // 台账 #5608：来源三态展示（自动分档卡 / 人工登记徽标 / 推导结果卡 三选其一主显）。
        if (isDerivedVerified) {
          mainPanel.appendChild(autoMainCard());
        } else if (hasManualGate) {
          mainPanel.appendChild(el('div', { className: 'dcp-source-row' },
            el('span', { className: 'dcp-tag', textContent: SOURCE_LABELS.manual || '人工登记' }),
            el('span', { className: 'cq-muted cq-fs-sm', textContent: '门禁为手工登记命令，自动合入按它执行（不走分档）。' })
          ));
        }

        if (!isDerivedVerified && !hasManualGate && !hasPresent) {
          mainPanel.appendChild(el('div', { className: 'dcp-soft' },
            el('div', { className: 'dcp-soft-title', textContent: '没有发现可推导的门禁' }),
            el('p', { textContent: '这个仓没有 package.json、Makefile、CI 配置或 README 门禁声明（产物型仓库，无构建/测试命令可推）。' }),
            el('p', { textContent: '两条路：① 在高级里手填一条命令；② 在仓里放 scripts/accept-check.sh 或在 README 写明门禁命令，保存后面板会自动识别。' })
          ));
        }

        if (!isDerivedVerified) {
          mainPanel.appendChild(el('div', { className: 'cq-section dcp-fields' },
            branchField('基线 developmentLine', 'dcp-dev-line', 'draftDev', 'customDev'),
            branchField('目标 integrationLine', 'dcp-int-line', 'draftInt', 'customInt')
          ));
        }
        if (hasManualGate || isDerivedVerified) {
          mainPanel.appendChild(advancedSection());
        }
        mainPanel.appendChild(protectedField());
        mainPanel.appendChild(el('div', { className: 'cq-section dcp-save-row' },
          el('button', {
            type: 'button',
            className: 'cq-btn cq-btn-primary',
            id: 'dcp-save',
            disabled: store.saving,
            textContent: store.saving ? '保存中…' : '保存',
            onClick: () => save(),
          })
        ));
        wrap.appendChild(mainPanel);

        // 推导结果卡（③④）：未登记 + 有候选时显示，一键实测采用。
        if (showDerive) {
          const card = deriveResultCard();
          if (card) wrap.appendChild(card);
        }

        if (store.reject) {
          const reco = recommendedTier(tiers);
          const canAdopt = !hasManualGate && !isDerivedVerified && !!reco && !store.verifying;
          wrap.appendChild(el('div', { className: 'dcp-reject', id: 'dcp-reject', role: 'alert' },
            el('span', { className: 'dcp-reject-x', 'aria-hidden': 'true', textContent: '✕' }),
            el('div', { className: 'dcp-reject-body' },
              el('div', { className: 'dcp-reject-title', textContent: store.reject.title }),
              el('div', { className: 'dcp-reject-reason', textContent: store.reject.reason }),
              el('div', { className: 'cq-muted cq-fs-sm dcp-reject-result', textContent: store.reject.result }),
              canAdopt ? el('button', {
                type: 'button',
                className: 'cq-btn cq-btn-primary',
                id: 'dcp-reject-adopt',
                textContent: `采用${tierLabel(reco.tier)}并切到 B`,
                onClick: () => adoptTier(reco.tier),
              }) : null
            )
          ));
        }
      }
    }

    root.appendChild(wrap);
    host.appendChild(root);
    if (store.focusId) {
      const id = store.focusId;
      store.focusId = '';
      const target = host.querySelector(`#${id}`);
      if (target instanceof HTMLElement) target.focus();
    }
  }

  store.loadData = loadData;
  store.render = render;
  render();
  if (store.projectName) loadData();
  return store;
}

/** 项目名单下发（projectTab.applyProjectsList 同步）。缺省选中第一个项目。 */
export function setDeliveryConfigProjects(pane, names) {
  const store = getStore(pane);
  if (!store) return;
  store.projectNames = Array.isArray(names) ? names.slice() : [];
  if (store.projectNames.length > 0 && !store.projectNames.includes(store.projectName)) {
    store.projectName = store.projectNames[0];
    store.reject = null;
    store.error = '';
    store.config = null;
    store.numbers = null;
    store.branches = [];
    store.currentBranch = '';
    store.gateCandidates = [];
    store.gateTiers = [];
    store.gateTierDecision = null;
    store.customDev = false;
    store.customInt = false;
    store.draftProtected = [];
    store.draftProtectedCustom = '';
    store.loadData();
  } else {
    store.render();
  }
}
