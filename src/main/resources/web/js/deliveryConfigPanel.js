// deliveryConfigPanel.js — 交付配置面板（#4801 批 2026-12-14，作者裁定引用卡〔引用 · 交付配置面板裁定 · 来自 作者 · 2026-12-14 14:06〕「按样张做，去掉小字说明」）：
// 项目 tabs + 两数字（本地分支/工作树）+ 模式开关（A·手动开发 / B·Auto FIFO Merge，随所选模式一句话说明）+
// 四项配置（基线 developmentLine / 目标 integrationLine / 保护目标（多选可改 + 自定义通配）/ 门禁 acceptCheck）+ 保存。
// 读 = GET /api/projects/<name>/delivery-config（Git 实读数字）；写 = PUT（expectedVersion CAS），
// 校验在 DeliveryConfigStore（A→B 需目标线/基线/门禁齐备）——409 拒绝框只给人话：不出现 HTTP 码、error code、文件名。
import { fetchDeliveryConfig, putDeliveryConfig } from './nodeData.js';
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
  B: '派发即绑定托管树，完成入队 FIFO，strict 门禁全绿自动合入并回收。',
};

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

/** 服务端配置 → 面板草稿（输入框的当前值）。 */
function syncDraft(store) {
  const c = store.config;
  store.draftMode = c && (c.mode === 'B') ? 'B' : 'A';
  store.draftDev = (c && c.developmentLine) || '';
  store.draftInt = (c && c.integrationLine) || '';
  store.draftGate = (c && c.acceptCheck) || '';
  store.draftProtected = Array.isArray(c && c.protectedTargets)
    ? c.protectedTargets.filter((v) => typeof v === 'string')
    : [];
  store.draftProtectedCustom = '';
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
      gateCandidates: [],
      customDev: false,
      customInt: false,
      focusId: '',
      fieldPickers: [],
      loading: false,
      loadSeq: 0,
      saving: false,
      error: '',
      reject: null,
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
      store.gateCandidates = Array.isArray(data && data.gateCandidates)
        ? data.gateCandidates.filter((c) => c && typeof c.command === 'string' && c.command.trim())
        : [];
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
    store.gateCandidates = [];
    store.customDev = false;
    store.customInt = false;
    store.draftProtected = [];
    store.draftProtectedCustom = '';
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

  /**
   * 单行输入块（mono；oninput 只写草稿不重渲——保持输入焦点与光标）。
   * @param {string} label
   * @param {string} value
   * @param {string} testId
   * @param {string} placeholder
   * @param {(v: string) => void} onInput
   */
  function dcpField(label, value, testId, placeholder, onInput) {
    const input = el('input', {
      type: 'text',
      className: 'dcp-field-input cq-mono',
      id: testId,
      value,
      placeholder,
      spellcheck: 'false',
      onInput: (e) => onInput(/** @type {HTMLInputElement} */ (e.target).value),
    });
    return el('div', { className: 'dcp-field' },
      el('label', { className: 'dcp-field-label', for: testId, textContent: label }),
      input);
  }

  /**
   * 分支字段（基线 developmentLine / 目标 integrationLine）：
   * 单选标准选择器（选项 = 本地分支名单，数据源 GET branches）＋末尾「自定义…」
   * 带出既有单行输入（填列表外分支名，不新造控件）。
   * 当前值不在分支名单里时不丢：作为保留项留在菜单里并标注「当前值，不在本地分支里」。
   * @param {string} label
   * @param {string} testId
   * @param {'draftDev'|'draftInt'} draftKey
   * @param {'customDev'|'customInt'} customKey
   */
  function branchField(label, testId, draftKey, customKey) {
    const branches = Array.isArray(store.branches) ? store.branches : [];
    const current = store[draftKey] || '';
    const customOpen = !!store[customKey];
    const cur = current.trim();
    // 无任何本地分支且当前值为空：退回单行输入（旧行为）
    if (!branches.length && !cur && !customOpen) {
      return dcpField(label, current, testId, t('deliveryConfig.customBranchPlaceholder'), (v) => { store[draftKey] = v; });
    }
    const options = branches.map((b) => ({ value: b, label: b }));
    if (!customOpen && cur && !branches.includes(cur)) {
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
      wrap.appendChild(el('div', { className: 'cq-panel cq-empty', textContent: `加载失败：${store.error}` }));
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
        wrap.appendChild(el('div', { className: 'cq-panel cq-empty', textContent: '加载中…' }));
      } else if (c) {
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

        wrap.appendChild(el('section', { className: 'cq-panel' },
          el('div', { className: 'cq-section' },
            modeBar,
            el('p', { className: 'dcp-mode-note', id: 'dcp-mode-note', textContent: MODE_NOTES[store.draftMode] })
          ),
          el('div', { className: 'cq-section dcp-fields' },
            branchField('基线 developmentLine', 'dcp-dev-line', 'draftDev', 'customDev'),
            branchField('目标 integrationLine', 'dcp-int-line', 'draftInt', 'customInt'),
            gateField()
          ),
          protectedField(),
          el('div', { className: 'cq-section dcp-save-row' },
            el('button', {
              type: 'button',
              className: 'cq-btn cq-btn-primary',
              id: 'dcp-save',
              disabled: store.saving,
              textContent: store.saving ? '保存中…' : '保存',
              onClick: () => save(),
            })
          )
        ));

        if (store.reject) {
          wrap.appendChild(el('div', { className: 'dcp-reject', id: 'dcp-reject', role: 'alert' },
            el('span', { className: 'dcp-reject-x', 'aria-hidden': 'true', textContent: '✕' }),
            el('div', { className: 'dcp-reject-body' },
              el('div', { className: 'dcp-reject-title', textContent: store.reject.title }),
              el('div', { className: 'dcp-reject-reason', textContent: store.reject.reason }),
              el('div', { className: 'cq-muted cq-fs-sm dcp-reject-result', textContent: store.reject.result })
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
    store.gateCandidates = [];
    store.customDev = false;
    store.customInt = false;
    store.draftProtected = [];
    store.draftProtectedCustom = '';
    store.loadData();
  } else {
    store.render();
  }
}
