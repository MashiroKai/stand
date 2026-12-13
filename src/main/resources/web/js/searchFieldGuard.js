// searchFieldGuard.js — 搜索输入件的浏览器自动填充守卫（单一实现，
// autofill-guard 批 2026-12-12）
//
// 作者反馈（逐字，2026-12-12 21:33 + 附图）：「搜索框经常莫名奇妙进入这种搜索状态。」
// 附图：桌面「消息」面板顶部搜索框被填成 `kaimashiro@qq.com`，底色是浏览器自动填充的
// 浅蓝（= UA 的 `:-internal-autofill-selected` 着色，**不是**本应用写的值/样式），
// 同时下方范围条（全部/Bot/好友/设备/群聊）与「搜索中…」双双入场。
//
// ── 根因（本批查证到行；不是猜测）────────────────────────────────────────────
// ① `src/main/resources/web/index.html` 全文**没有 `<form>` 标签**⇒ 页面里散落的输入件
//    对浏览器是「无主输入」，会被并进同一个**合成表单**做启发式判定（页面里少数
//    局部 `<form>` 只属于项目树/画布等自有件，与搜索框无关）。
// ② 页面面里确实有 `type="password"`：设置面 STT key（js/sidebar.js）、社交凭据
//    （js/socialPanel.js）、迁移面板（js/migrationPanel.js）、AskUser 密钥选项
//    （js/chat.js）—— 实测：打开设置面后 DOM 里 `input[type="password"]` = 1（本批
//    回归 spec 的 [sag-evidence] 读数）。⇒ 浏览器把本页当「有账号面」，
//    无主的搜索框正是它旁边第一个用户名候选。
// ③ 搜索框当初是 `type='text'` + `autocomplete='off'` + 无 name（改前 js/panelSearch.js:44-45，
//    同 mobile/socialSearch.js:118-119、contacts.js:1015-1016、canvasFavoritesPage.js:171-172）
//    ⇒ 实测在启动态 DOM 的 12 个输入件里排第 3、`name=null`；而 Chrome/Edge 对**凭据候选**
//    直接无视 `autocomplete="off"`（已知行为：浏览器自认「我知道这是登录字段」时 off 不作数）。
// ④ 填充是静默的（不聚焦）但**会派发 input 事件** ⇒ 引擎 onValueInput ⇒ 300ms 去抖
//    ⇒ runSearch ⇒ `setStatus(t('mhsearch.searching'))` =「搜索中…」
//    （js/socialSearchCore.js:365-371 / :517）⇒ 作者看到的「卡在搜索中」。
//
// ── 三道防线（本文件 = 单一实现；装配点只有 buildFieldShell + 秘密面板两处）──
//   ① 属性加固 `hardenSearchInput`：type=search（个人资料类自动填充的候选集只含
//     email/tel/地址一类，search 不在其中；隐式 role=searchbox + 移动端回车键
//     「搜索」语义是正确的）+ `autocomplete="new-password"`（**凭据自动填充唯一
//     有效的退出码**：off 被无视，new-password 例外地让密码管理器跳过）
//     + 主流扩展忽略标记（data-lpignore / data-form-type=other / data-1p-ignore /
//     data-bwignore）+ `aria-autocomplete="none"`（本行没有弹层候选，读屏读数如实）。
//   ② 结构隔离 `createSearchForm`：搜索行自体就是一个只含它自己的 `<form>`——
//     密码管理器按 form 判定，一个没有 password 的 form 不是登录表单，也就不会被
//     并进页面级合成表单（submit 一律拦掉，Enter 语义仍归各宿主）。
//   ③ 事件守卫 `installSearchAutofillGuard`：**非用户驱动**的改值（编辑焦点不在本行
//     内）一律回滚到上一次用户值并拦下事件 ⇒ 引擎根本收不到，列表不会进「搜索中…」；
//     连 input 事件都不派发的静默填充由 resync 兜底（窗口重新获焦 / 页面回到前台）。
//
// ── 非破坏性（本批硬约束）────────────────────────────────────────────────
//   · 移动端软键盘：**不用** readonly 锁（readonly 在 iOS 上会让键盘不弹），只靠
//     属性 + 事件判据；
//   · 中文 IME：组字期的 input 事件是聚焦态下来自输入法的，判据放行，js/imeGuard.js
//     的 Enter/组字口径一字未动；
//   · 既有交互：清空键 / Esc 清场 / Mod+Shift+K / 回车提交全部照旧——应用自改值走
//     `setSearchValue`（同一 input 事件通路，守卫放行）而不是另立一套复位；
//   · 无障碍：语义由 type=search 的隐式 role 给出，aria-autocomplete 如实为 none，
//     aria-label/placeholder 由各宿主照旧提供。

/** 应用自改值标记：下一次 input 事件由本应用派发 ⇒ 守卫必须放行（并认作新基线）。 */
const OWN_EDIT = new WeakSet();

/** 防线①的固定属性集（值即判据，禁各处各写一份）。 */
const HARDEN_ATTRS = {
  autocomplete: 'new-password',
  autocapitalize: 'off',
  autocorrect: 'off',
  spellcheck: 'false',
  enterkeyhint: 'search',
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
};

/**
 * 防线①：给搜索输入件装防自动填充属性（幂等；重复调用零副作用）。
 * @param {HTMLInputElement} input
 * @param {{ariaAutocomplete?: string|null}} [opts]
 *   ariaAutocomplete 缺省 'none'（无弹层候选的搜索行）；
 *   带真实候选弹层的组合框（如全局搜索 role=combobox）传 'list'。
 * @returns {HTMLInputElement}
 */
export function hardenSearchInput(input, { ariaAutocomplete = 'none' } = {}) {
  input.type = 'search';
  for (const [name, value] of Object.entries(HARDEN_ATTRS)) input.setAttribute(name, value);
  if (ariaAutocomplete) input.setAttribute('aria-autocomplete', ariaAutocomplete);
  else input.removeAttribute('aria-autocomplete');
  return input;
}

/**
 * 防线②：搜索行壳（自体即 form，结构隔离）。submit 一律拦掉——Enter 语义归宿主
 * （回车提交 / 搜索键各有自己的 keydown 腿），绝不让 form 去导航或刷新。
 * @returns {HTMLFormElement}
 */
export function createSearchForm() {
  const form = document.createElement('form');
  form.setAttribute('autocomplete', 'off');
  form.noValidate = true;
  form.addEventListener('submit', (e) => e.preventDefault());
  return form;
}

/**
 * 应用侧改值（清空键 / Esc 清场 / 收起即清查询的唯一通路）：改值 + 派发同一条
 * input 事件 ⇒ 宿主的既有 input 腿收口（单一驱动，零第二套复位逻辑），守卫认作
 * 用户意图并放行。值未变则不派发（零副作用）。
 * @param {HTMLInputElement} input
 * @param {string} value
 * @returns {boolean} 是否真的改并派发了
 */
export function setSearchValue(input, value) {
  if (input.value === value) return false;
  input.value = value;
  OWN_EDIT.add(input);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * 防线③：非交互态改值守卫（自动填充兜底）。
 * @param {HTMLInputElement} input 已加固的搜索输入件。
 * @param {{container?: Element|null, onReject?: (input: HTMLInputElement)=>void}} [opts]
 *   container = 搜索行壳（焦点「在本行内」的判据面，缺省 input.parentElement）；
 *   onReject = 回滚后的宿主收尾（如把 shell 的 .has-text 与值对齐）。
 * @returns {{resync: ()=>void, dispose: ()=>void}}
 */
export function installSearchAutofillGuard(input, opts = {}) {
  const scope = opts.container || input.parentElement;
  const onReject = opts.onReject || null;
  const doc = input.ownerDocument;
  const win = doc.defaultView;
  /** 用户值基线：只有用户驱动的改值与 setSearchValue 能刷新它。 */
  let baseline = input.value;

  /** 编辑焦点是否在本行内（输入件自身/清空键/任何壳内子件 = 用户现场）。 */
  const focusedWithin = () => {
    const active = doc.activeElement;
    if (!active) return false;
    if (active === input) return true;
    return !!scope && (active === scope || scope.contains(active));
  };

  /** 回滚到基线（不派发事件：值回到基线即宿主状态回到基线）。 */
  const restoreBaseline = () => {
    if (input.value === baseline) return false;
    input.value = baseline;
    if (onReject) onReject(input);
    return true;
  };

  // capture 挂在壳上：自动填充派发的 input 事件在到达宿主监听之前就被拦下
  // （宿主零改动，也不依赖监听注册顺序）。
  const onInput = (event) => {
    if (event.target !== input) return;
    if (OWN_EDIT.has(input)) { OWN_EDIT.delete(input); baseline = input.value; return; }
    if (focusedWithin()) { baseline = input.value; return; }
    // 未获焦却被改值 = 浏览器自动填充（静默填充唯一可观测的信号）
    event.stopPropagation();
    restoreBaseline();
  };

  scope?.addEventListener('input', onInput, true);

  // 连 input 事件都不派发的填充：回到前台/窗口重新获焦时核对一次。
  const resync = () => { if (!focusedWithin()) restoreBaseline(); };
  const onVisibility = () => { if (!doc.hidden) resync(); };
  doc.addEventListener('visibilitychange', onVisibility);
  win?.addEventListener('focus', resync);

  return {
    resync,
    dispose() {
      scope?.removeEventListener('input', onInput, true);
      doc.removeEventListener('visibilitychange', onVisibility);
      win?.removeEventListener('focus', resync);
    },
  };
}
