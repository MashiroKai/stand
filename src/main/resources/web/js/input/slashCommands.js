import { setHtmlTree } from '../dom.js';
// input.js 拆分（FE组件化批次四 2026-09-27）：slash 命令族（命令表+封存闸+注册+派发+自动补全） 可复用模块（行为保持）。
// #76 摘除批随簇迁入本模块（2026-10-10 合并移植）：/clear /compact 退役语义原样落位。
import { key } from '../branding.js';
import { activeView } from '../chatView.js';
import { sendWs } from '../ws.js';
import { escapeHtml } from '../utils.js';
import { t } from '../i18n.js';
import { enterSkillMode } from './inputModes.js';
import { setComposerText } from './composer.js';
// 斜杠插件加载（slash-plugin-load 批 2026-12-21）：候选数据 + 挂载执行在 slashPlugins.js。
import state from '../state.js';
import {
  dispatchSlashPluginByName,
  ensureSlashPluginData,
  runSlashPluginMount,
  slashPluginDataReady,
  slashPluginItems,
} from './slashPlugins.js';

// ---------- Slash Commands ----------
/* SEALED / 封存待启用 (author ruling 2026-08-29 22:56): the /slash command
   menu is sealed - '/' is treated as plain text (zero popup, no command
   interception). Code kept intact for future re-enable:
     localStorage.setItem('nebflow_slash.enabled', '1')  // then reload
   WHITELIST SPLIT (author ruling 2026-09-17, D1-B): the master gate above stays
   OFF and keeps its old all-or-nothing meaning; on top of it, only the
   commands in SLASH_ALLOWED are reachable while it is off. Everything else
   (the dynamically registered skill/flow commands; /ask was retired in D2
   2026-12-17) stays exactly as sealed as before - the '/' dropdown lists the
   whitelist only and handleSlash returns false for every other name. */
const SLASH_ENABLED = () => { try { return localStorage.getItem(key('slash.enabled')) === '1'; } catch (e) { return false; } };
// Per-command whitelist (D1-B). Deliberately a standalone literal set, NOT a
// flag carried by the table entries: `registerSkillCommands` adds/deletes
// entries carrying `_skill` on every skillList frame, and a whitelist living in
// the table could be widened by such a re-registration. Keys = the command
// names exactly as typed (and exactly as used as table keys).
// 摘除（用户指令 2026-10-09 23:12）：/clear 与 /compact 已从命令面退役
// （白名单成员 + 内置表条目 + 引擎侧 case 一并摘除）；二者按封存面语义降级为
// 纯文本直发。内置表内只剩 /model（D2 2026-12-17 再退役 /ask）。
const SLASH_ALLOWED = new Set(['/model']);
/** May `cmd` be listed/dispatched? Whichever is in the whitelist · always;
 *  everything else only while the master gate is open. */
const slashAllowed = (cmd) => SLASH_ALLOWED.has(cmd) || SLASH_ENABLED();
const slashCommands = {
  // 内置表已清空：/clear /compact 于 2026-10-09 退役；/ask 于 2026-12-17 D2 退役
  // （主会话一次性问答入口退役；选区 Ask 走 selectionAsk.js 的共用帧，不再经斜杠命令）。
  // 前身逐字形态见 git 历史 `71afa4a9b^:src/main/resources/web/js/input.js:33-50`。
};

/**
 * Register a UI-only slash command (mirrors the registerSkillCommands
 * table-insertion pattern). uiOnly = the run() opens UI / flips local state
 * and never injects a message, so the busy-session pass-through (send path)
 * applies just like /model. The admission whitelist stays the literal
 * SLASH_ALLOWED set above — registering a command here never widens it.
 * @param {{ name: string, desc: () => string, uiOnly?: boolean, run: (text?: string) => void }} cmd
 */
export function registerCommand({ name, desc, uiOnly, run }) {
  if (!name || typeof run !== 'function') return;
  // Built-ins are never overridden by a late registration.
  if (slashCommands[name] && !slashCommands[name]._ui) return;
  slashCommands[name] = { _ui: !!uiOnly, desc, run };
}

// /model — UI-only: opens the model-chain panel, never injects a message
// (whitelisted alone since 2026-10-09: /clear /compact were removed from the
// command face by user instruction). The panel module is
// loaded on first use; failures are surfaced so /model never silently disappears.
registerCommand({
  name: '/model',
  desc: () => t('slash.model'),
  uiOnly: true,
  run: () => {
    import('../modelPanel.js')
      .then(m => m.openModelPanel())
      .catch((error) => {
        console.error('[slash /model] Failed to open model panel:', error);
        window.__showToast?.(`Could not open model panel: ${String(error?.message || error)}`, 'error');
      });
  },
});

// /agents retired (ui-train-threefix A, 2026-10-07): the executor picker entry
// left the user faces (settings section + this command + its locale keys).
// ExecutorRegistry/detect (scala) untouched.

/** Register skill commands from the server-provided skill list. */
export function registerSkillCommands(skills) {
  // Remove previously registered skill commands
  Object.keys(slashCommands).forEach(key => {
    if (key.startsWith('/') && slashCommands[key]._skill) {
      delete slashCommands[key];
    }
  });
  skills.forEach(skill => {
    const cmd = '/' + skill.name;
    // Don't override built-in commands
    if (!slashCommands[cmd] || slashCommands[cmd]._skill) {
      slashCommands[cmd] = {
        _skill: true,
        _source: skill.source,
        _skillName: skill.name,
        desc: () => skill.description || t('slash.skillDefault'),
        whenToUse: skill.whenToUse || '',
        argumentHint: skill.argumentHint || '',
        run: () => enterSkillMode(skill.name, skill.description, skill.argumentHint, skill.source)
      };
    }
  });
}

// ---------- Slash Command Handler ----------
export function handleSlash(text) {
  const cmd = text.trim().split(/\s/)[0]; // 解析**先于**判定（D1-B：白名单按命令名判）
  if (slashAllowed(cmd) && slashCommands[cmd] && slashCommands[cmd].run) {
    slashCommands[cmd].run(text);
    return true;
  }
  // 斜杠插件加载（slash-plugin-load 批 2026-12-21，作者令）：命令表未命中的
  // `/<插件名>` 与当前会话「有资格加载」的候选**精确匹配** ⇒ 执行挂载（数据未
  // 拉取时不猜——与下拉面同一数据源）。未命中保持封存面语义：'/' 纯文本直发。
  return dispatchSlashPluginByName(text);
}

// ---------- Slash Autocomplete ----------
// 异步补渲（slash-plugin-load 批 2026-12-21）：available 数据落地 → 查询未变且输入框
// 还在斜杠面 ⇒ 重跑同函数补出插件组；seq 防过期回写（连击/切会话竞态）。
let slashPluginRefreshSeq = 0;

function kickSlashPluginRefresh(query) {
  const seq = ++slashPluginRefreshSeq;
  const sid = state.activeSessionId ? String(state.activeSessionId) : '';
  ensureSlashPluginData(sid).then((data) => {
    if (!data || seq !== slashPluginRefreshSeq) return;
    const input = activeView?.dom?.input;
    if (!input || !input.value.startsWith('/')) return;
    if (input.value.slice(1).toLowerCase() !== query) return;
    updateSlashDropdown();
  });
}

export function updateSlashDropdown() {
  const input = activeView.dom.input;
  const text = input.value;
  if (!text.startsWith('/')) {
    closeSlashDropdown();
    return;
  }
  const query = text.slice(1).toLowerCase();
  const cmdMatches = Object.entries(slashCommands)
    .filter(([cmd]) => slashAllowed(cmd) && cmd.slice(1).toLowerCase().startsWith(query))
    .map(([cmd, info]) => ({ cmd, desc: typeof info.desc === 'function' ? info.desc() : info.desc, whenToUse: info.whenToUse || '', isSkill: !!info._skill, source: info._source || '', skillName: info._skillName || '' }));
  // 斜杠插件加载（slash-plugin-load 批 2026-12-21）：候选 = 当前会话「有资格加载」的
  // 插件（bot 会话只列 bot 型；temp/标准会话列非 bot 且非 canvas——过滤纯函数在
  // slashPluginFilter.js）。数据未就绪时先出命令组，落地后按原查询补渲插件组。
  const pluginMatches = slashPluginItems(query);
  if (pluginMatches.length === 0 && !slashPluginDataReady()) kickSlashPluginRefresh(query);
  // 命令项与插件项是两种形态（cmd/… vs name/mounted/…）并存的联合数组：
  // Array#concat 的 ConcatArray 重载要求单一元素类型（checkJs TS2769），展开按联合收敛。
  activeView.slashMatches = [...cmdMatches, ...pluginMatches];
  if (activeView.slashMatches.length === 0) {
    closeSlashDropdown();
    return;
  }
  const slashDropdown = activeView.dom.slashDropdown;
  setHtmlTree(slashDropdown, '');
  // 分组标题（换装批 2026-10-31）：类别签纯呈现 —— aria-hidden 非 option，
  // 行序/键盘导航（.slash-item 索引）零影响。命令组为空时不出空组头。
  if (cmdMatches.length > 0) {
    const ddTitle = document.createElement('div');
    ddTitle.className = 'dd-group-title';
    ddTitle.setAttribute('aria-hidden', 'true');
    ddTitle.textContent = t('slash.title');
    slashDropdown.appendChild(ddTitle);
  }
  let pluginGroupShown = false;
  activeView.slashMatches.forEach((item, i) => {
    if (item.isPlugin && !pluginGroupShown) {
      pluginGroupShown = true;
      const pgTitle = document.createElement('div');
      pgTitle.className = 'dd-group-title';
      pgTitle.setAttribute('aria-hidden', 'true');
      pgTitle.textContent = t('slash.pluginGroup');
      slashDropdown.appendChild(pgTitle);
    }
    const div = document.createElement('div');
    // #5895（作者令 2026-12-22「主要是这个上拉面板 我们不是有统一设计吗」）：行格阵
    // 退役自造版，与 @ 候选弹层同换**站内统一行家族** `.fm-row`（几何/hover/选中态
    // 单源 css/friends.css；选中态走 §10 `aria-selected` → `--ds-row-active`）。
    // `.slash-item` 保留为行为/测试标记（键盘索引、删除钮锚），仅留 position:relative
    // 供 .slash-delete 绝对定位，其余样式整块退役。
    div.className = 'slash-item fm-row' + (i === 0 ? ' active' : '');
    if (i === 0) div.setAttribute('aria-selected', 'true');
    if (item.isPlugin) {
      const badge = '<span class="slash-badge plugin">' + escapeHtml(t('slash.pluginBadge')) + '</span>';
      const loadedBadge = item.mounted
        ? '<span class="slash-badge skill">' + escapeHtml(t('slash.pluginLoadedBadge')) + '</span>'
        : '';
      setHtmlTree(div, '<div class="fm-row-meta"><div class="fm-conv-top"><span class="fm-row-name">/' + escapeHtml(item.name) + '</span>' + badge + loadedBadge + '</div><div class="fm-conv-bottom"><span class="fm-conv-summary" title="' + escapeHtml(item.desc) + '">' + escapeHtml(item.desc) + '</span></div></div>');
      div.onclick = () => { pickSlashCommand(i); };
      div.onmouseenter = () => { setSlashHighlight(i); };
      slashDropdown.appendChild(div);
      return;
    }
    const badge = item.isSkill ? '<span class="slash-badge skill">' + escapeHtml(t('slash.skillBadge')) + '</span>' : '';
    // #5883（作者令 2026-12-22「/命令 要有可见说明限制 最多一行」）：说明可见面 =
    // 一行 —— 单行钳由统一行家族摘要槽 `.fm-conv-summary` 自带（flex:1+min-width:0
    // +nowrap+ellipsis，css/friends.css 单源），完整说明走 title 悬浮（手机长按
    // 同面临时读），不撑高列表项。
    const deleteHtml = (item.isSkill && item.source === 'user')
      ? '<span class="slash-delete" title="' + escapeHtml(t('slash.deleteSkill')) + '" data-skill="' + escapeHtml(item.skillName) + '"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></span>'
      : '';
    const descTitle = ' title="' + escapeHtml(item.desc) + '"';
    const whenTitle = item.whenToUse ? ' title="' + escapeHtml(item.whenToUse) + '"' : '';
    setHtmlTree(div, '<div class="fm-row-meta"><div class="fm-conv-top"><span class="fm-row-name">' + escapeHtml(item.cmd) + '</span>' + badge + '</div><div class="fm-conv-bottom"><span class="fm-conv-summary"' + descTitle + '>' + escapeHtml(item.desc) + '</span></div>' + (item.whenToUse ? '<span class="slash-when"' + whenTitle + '>' + escapeHtml(item.whenToUse) + '</span>' : '') + '</div>' + deleteHtml);
    div.onclick = () => { pickSlashCommand(i); };
    div.onmouseenter = () => { setSlashHighlight(i); };
    if (deleteHtml) {
      const delBtn = div.querySelector('.slash-delete');
      if (delBtn) {
        (/** @type {HTMLElement} */ (delBtn)).onclick = (e) => {
          e.stopPropagation();
          handleDeleteSkill(item.skillName);
        };
      }
    }
    slashDropdown.appendChild(div);
  });
  activeView.slashSelectedIndex = 0;
  slashDropdown.classList.add('on');
}

export function closeSlashDropdown() {
  if (!activeView?.dom?.slashDropdown) return;
  activeView.dom.slashDropdown.classList.remove('on');
  activeView.slashSelectedIndex = -1;
  activeView.slashMatches = [];
}

export function setSlashHighlight(index) {
  activeView.slashSelectedIndex = index;
  const items = activeView.dom.slashDropdown.querySelectorAll('.slash-item');
  // 选中态双写：.active = 行为标记（键盘索引），aria-selected = 统一行家族
  // `.fm-row[aria-selected="true"]` → `--ds-row-active`（panel-spec §10）的样式钩子。
  items.forEach((el, i) => {
    el.classList.toggle('active', i === index);
    el.setAttribute('aria-selected', String(i === index));
  });

  const active = items[index];
  if (!active) return;

  const dd = activeView.dom.slashDropdown;
  // Calculate element's offset relative to the dropdown content area
  let relTop = 0;
  let el = active;
  while (el && el !== dd) {
    relTop += el.offsetTop;
    el = el.offsetParent;
  }
  const relBottom = relTop + active.offsetHeight;
  const scrollTop = dd.scrollTop;
  const visibleBottom = scrollTop + dd.clientHeight;

  if (relTop < scrollTop) {
    dd.scrollTop = relTop;
  } else if (relBottom > visibleBottom) {
    dd.scrollTop = relBottom - dd.clientHeight;
  }
}

export function pickSlashCommand(index) {
  if (index < 0 || index >= activeView.slashMatches.length) return;
  const item = activeView.slashMatches[index];
  // 程序化清空走唯一入口（输入框显示缺陷批 2026-11-21）：清空也要量高，
  // 否则上一版草稿留下的 200px 空盒会在界面上留一块空白。
  setComposerText(activeView.dom.input, '');
  closeSlashDropdown();
  activeView.dom.input.focus();
  // 斜杠插件加载（slash-plugin-load 批 2026-12-21）：插件行 ⇒ 执行挂载（toast +
  // 会话内系统气泡反馈在 slashPlugins.runSlashPluginMount）。
  if (item.isPlugin) {
    runSlashPluginMount(item.name);
    return;
  }
  if (slashCommands[item.cmd] && slashCommands[item.cmd].run) slashCommands[item.cmd].run();
}

/** Delete a user-level skill after confirmation. */
function handleDeleteSkill(skillName) {
  const msg = t('slash.confirmDelete').replace('{skill}', skillName);
  window.__showConfirm?.('Delete Skill', msg, () => {
    sendWs({ type: 'deleteSkill', name: skillName });
    closeSlashDropdown();
  });
}
