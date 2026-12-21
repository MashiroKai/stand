// bgMergedPanel.js — 后台合并面板（后台任务 + 子智能体 → 一个后台面板载体）。
//
// 作者令（2026-10-23 ⑥）：后台任务与后台子智能体原是两个独立下拉 —— 归并为
// **一个后台面板**（分节组织），桌面端同步受益。形态（沿用 mobile P6 合并批
// 已验收的分节语言）：
//   · 载体 = #bg-dropdown；两下拉的渲染/取数/事件路径零触碰（main.js
//     renderBgDropdown / bgAgents.js renderBgAgentDropdown 原样）；
//   · 幽灵面 #bgagent-dropdown 永不可见（chat.css display:none），节点原地保留
//     作状态载体（旧脚本对其 .hidden 读写照常无害）。
//
// 面板分区批（2026-10-29 ③ · 作者报障「后台任务会和子智能体混在一起」）：两节
// 从平铺改为 **两个独立 section**（.bg-section）——
//   · .bg-section-tasks =「后台任务 · N」头 + 任务列表；
//   · .bg-section-agents =「智能体 · N」分组签（.mh-bg-grp）+ 子智能体列表；
//   · 各自独立滚动（chat.css：载体 flex column + 两列表各自 overflow-y，内容
//     少时按内容收缩）；
//   · 分区签带各自实时行数（MutationObserver 空节收签批语义保留：子智能体 0 行
//     → 签与节整体隐藏——无内容不摆空签）。
//
// 桌面/手机共用：本模块在 main.js 组装根调用一次（视口无关）——手机层旧
// bgStatusFace.js 的收编腿由此接管（该控制器只留键拦截/morph 呈现职责）。
//
// 合并面板单一化批（2026-12-12 · 作者令「电脑端的 Bot 后台智能体面板点开来也应该
// 像手机那样可以看到后台任务，之前单独的后台任务面板删掉」+「后台没有智能体的话，
// 点击之后会有一条白线」）：
//   ① 桌面不再有单族视图（旧 bg-view-tasks / bg-view-agents 拆分退役）——两节恒同
//      一面，与手机层（页面收编同一载体）零分叉；
//   ② 单独的后台任务键（#bg-indicator 绿色胶囊）整链退役——本载体只剩一个入口
//      （后台智能体键 / Bot 顶栏胶囊 / 临时会话「后台任务」键），任务数据面
//      （state.sessionBgTasks、WS backgroundTaskUpdate、渲染与取消/日志交互）零改动；
//   ③ 计数单点本文件出（isBgTaskTerminal / countLiveBgTasks）：桌面 pill、智能体
//      指示器、手机 pill 的徽章全读这一份判定，严禁第二套状态集合；
//   ④ 空态 = 载体级唯一文案：某节 0 行 ⇒ 整节不出镜（无空签、无空壳）；两节皆空 ⇒
//      唯一空态行（临时会话 = 任务语，其余 = 「暂无后台智能体与任务」）。细白线的
//      几何根因 = 载体 border(1px) + ::before(1px) 仍在画、而两节内容高度为 0。

import { t } from './i18n.js';
import state from './state.js';

// ── 计数单点（2026-12-12 批）────────────────────────────────────────────
// 徽章存在性 / 徽章数字 / 载体空态 / 自动收起判据全部读本两函数——面板行集与徽章
// 必须同源（§3「badge == rows」不变式；此前任务侧判定散在 main.js，智能体侧在
// bgAgents.js，合并后若各写一份就是作者禁的「两套分叉状态」）。
//
// 判定集与 renderBgDropdown 的可见行过滤逐字同源：running / cancelling + 留存期内
// 的终态行（completed / failed / cancelled）。留存期到点（evictAt）的行不算——
// 1s 清扫会把它从桶里摘掉，徽章不许比行集多活一拍。
// 后台处置批 B4（2026-12-15）：重启后由后端快照落成的终态展示行（interrupted-by-restart /
// broken）同属终态集——徽章计数 / 单元清扫 / 可见行过滤同源纳入；留存期与其它终态一致。
const BG_TERMINAL_STATUSES = ['completed', 'failed', 'cancelled', 'interrupted-by-restart', 'broken'];

/** 终态判定（任务行/帧/寿命扫描共用的唯一状态集合）。 */
export function isBgTaskTerminal(status) {
  return BG_TERMINAL_STATUSES.indexOf(status) !== -1;
}

/** 会话桶里**会渲染成行**的任务数（此即徽章数字，也是空态判据）。 */
export function countLiveBgTasks(sid) {
  const tasks = (sid && state.sessionBgTasks && state.sessionBgTasks[sid]) || null;
  if (!Array.isArray(tasks)) return 0;
  const now = Date.now();
  let n = 0;
  for (const task of tasks) {
    if (!task) continue;
    if (task.evictAt && now >= task.evictAt) continue;
    if (task.status === 'running' || task.status === 'cancelling' || isBgTaskTerminal(task.status)) n += 1;
  }
  return n;
}

/** @type {MutationObserver|null} 空节收签观察者（拆层无——面板结构恒久）。 */
let grpMo = null;
/** @type {HTMLElement|null} 分组签（locale 切换重写文案）。 */
let grpLabel = null;
/** @type {HTMLElement|null} 子智能体列表（计数源）。 */
let grpList = null;
/** @type {HTMLElement|null} 载体级空态行（两节皆空时的唯一内容）。 */
let emptyRow = null;
/** @type {HTMLElement|null} 常驻进程节（骨架属主 = 本文件；行渲染/签文案 = daemons.js）。 */
let dSec = null;

/**
 * 面板外框同步（空节收节 + 载体级空态）。
 *
 * 出镜规则（2026-12-12 批）：
 *   · 某节 0 行 ⇒ 该节整节 hidden（签、列表、内空态一并不出镜）；
 *   · 两节皆空 ⇒ 唯一空态行；临时会话（bg-temp-tasks：本就没有智能体侧）用任务语，
 *     其余用合并语。空态行自带 padding（chat.css），载体因此恒有真实高度。
 * 幂等、可反复调用（locale 切换、开面、列表重渲都会走它）。
 */
export function syncBgMergedChrome() {
  const carrier = document.getElementById('bg-dropdown');
  if (!carrier) return;
  const tSec = /** @type {HTMLElement|null} */ (carrier.querySelector('.bg-section-tasks'));
  const aSec = /** @type {HTMLElement|null} */ (carrier.querySelector('.bg-section-agents'));
  const dSecNow = /** @type {HTMLElement|null} */ (carrier.querySelector('.bg-section-daemons'));
  const tList = tSec ? tSec.querySelector('.bg-dropdown-list') : null;
  const aList = aSec ? aSec.querySelector('.bg-dropdown-list') : null;
  const dList = dSecNow ? dSecNow.querySelector('.bg-daemon-list') : null;
  const taskRows = tList ? tList.querySelectorAll('.bg-task-row').length : 0;
  const agentRows = aList ? aList.querySelectorAll('.bg-task-row').length : 0;
  const daemonRows = dList ? dList.querySelectorAll('.bg-daemon-row').length : 0;
  if (tSec) tSec.hidden = taskRows === 0;
  if (aSec) aSec.hidden = agentRows === 0;
  if (dSecNow) dSecNow.hidden = daemonRows === 0; // 空节收节（无内容不摆空壳）
  if (emptyRow) {
    const bothEmpty = taskRows === 0 && agentRows === 0 && daemonRows === 0;
    emptyRow.hidden = !bothEmpty;
    if (bothEmpty) {
      emptyRow.textContent = carrier.classList.contains('bg-temp-tasks') ? t('bg.empty') : t('bg.emptyMerged');
    }
  }
  syncAgentLabel(agentRows);
}

/** 智能体节分组签：行在才出镜；计数口径 = running 数（列表属性同源）。 */
function syncAgentLabel(agentRows) {
  if (!grpLabel || !grpList) return;
  const running = Number(grpList.getAttribute('data-bg-running-count')) || 0;
  grpLabel.hidden = agentRows === 0;
  grpLabel.textContent = t('bg.sectionAgents') + ' · ' + running;
}

/** 把子智能体列表收编进后台面板载体（幂等；重复调用/节点缺失静默跳过）。 */
export function initBgMergedPanel() {
  const carrier = document.getElementById('bg-dropdown');
  const ghost = document.getElementById('bgagent-dropdown');
  if (!carrier || !ghost) return;
  const cList = carrier.querySelector('.bg-dropdown-list');
  const gList = ghost.querySelector('.bg-dropdown-list');
  if (!cList || !gList || gList.closest('#bg-dropdown')) return; // 已收编 = 幂等跳过

  // 任务节：包裹既有头部（「后台任务 · N」，renderBgDropdown 权威写点不动）+ 任务列表。
  const tSec = document.createElement('div');
  tSec.className = 'bg-section bg-section-tasks';
  const header = carrier.querySelector('.bg-dropdown-header');
  if (header) carrier.insertBefore(tSec, header); else carrier.appendChild(tSec);
  if (header) tSec.appendChild(header);
  tSec.appendChild(cList);

  // 智能体节：分组签（.mh-bg-grp 同族小写字号语言，附实时计数）+ 收编列表。
  const aSec = document.createElement('div');
  aSec.className = 'bg-section bg-section-agents';
  grpLabel = document.createElement('div');
  // panel-ia 批（2026-11-03）：分组签收编 .ds-section-label（与 .bg-dropdown-header
  // 同语言——字号/字距/大写化/色走 design-system 组件类单源）。
  grpLabel.className = 'mh-bg-grp ds-section-label';
  carrier.appendChild(aSec);
  aSec.appendChild(grpLabel);
  aSec.appendChild(gList);
  grpList = /** @type {HTMLElement} */ (gList);

  // 常驻进程节（常驻进程统一批 2026-12-21，作者令「常驻进程是需要跟随stand启动
  // 而启动的」）：daemon 家族的唯一入口自本面板出——自动任务面板的常驻进程页签
  // 与旧顶栏 #daemon-panel（无入口死面）同时退役。骨架在此（与两节同构、空节收
  // 节同律）；行渲染/动作/签文案（含 running 计数）在 daemons.js。
  dSec = document.createElement('div');
  dSec.className = 'bg-section bg-section-daemons';
  const daemonLabelNode = document.createElement('div');
  daemonLabelNode.className = 'mh-bg-grp ds-section-label';
  dSec.appendChild(daemonLabelNode);
  const daemonListNode = document.createElement('div');
  daemonListNode.className = 'bg-dropdown-list bg-daemon-list';
  dSec.appendChild(daemonListNode);
  carrier.appendChild(dSec);

  // 载体级空态行（两节皆空时的唯一内容；结构常驻、显隐由 syncBgMergedChrome 定）。
  emptyRow = document.createElement('div');
  emptyRow.className = 'bg-dropdown-empty bg-merged-empty';
  emptyRow.hidden = true;
  carrier.appendChild(emptyRow);

  // 空节收节 + 空态：两列表的任何行集变化（渲染面写 innerHTML / 增删行）都会触发；
  // 计数随行数现算。
  // 野节点归置批（2026-11-05 腿③）：智能体签数改数**行**（.bg-task-row），不数列表
  // 子元素——野节点分组的组头是标签不是行（data-bg-orphan-group），数子元素会把
  // 标签算成一行，签与行集当场打架。口径与 data-bg-row-total / 头部计数同源。
  // 计数口径（2026-11-23 作者裁定）：签数 = running 数（列表属性 data-bg-running-count，
  // 与头部计数同源）——折叠不改它，已完成的收起委派不计入。节签显隐仍看「列表有无
  // 行」（本批：整节显隐同此判据）。
  const sync = () => syncBgMergedChrome();
  grpMo = new MutationObserver(sync);
  grpMo.observe(gList, { childList: true });
  grpMo.observe(cList, { childList: true });
  grpMo.observe(daemonListNode, { childList: true });
  sync();

  window.addEventListener('locale-changed', sync);

  // 全名可达性（三行结构批 2026-11-05 · 作者令「name 截断但必须能完整获取，不许
  // 出现「搜…」这种到死都看不到全名的形态」）：L1 主名恒单行截断，全名有两条路 ——
  //   ① title（桌面 hover，既有 nameTooltip 读取点，零改动）；
  //   ② 点击主名展开（**手机无 hover**，这条是触屏端的唯一路）：在 单行截断 ↔
  //      多行完整 之间翻转（.is-expanded，chat.css）。
  // 只在**真的被截断**时接管点击（scrollWidth > clientWidth）：没截断的名字点击
  // 照旧冒泡给行体（开详情弹窗），零行为漂移。事件挂载体一次（两节共用），
  // 行重渲染不丢（委派），幂等（重复 init 不重复挂）。
  if (!carrier.dataset.bgNameExpandBound) {
    carrier.dataset.bgNameExpandBound = '1';
    // 捕获相（第三参 true）是必需的：行自身挂了 click（开详情弹窗），冒泡相在载体
    // 上收到的点击已经太晚（弹窗已开、面板已隐）；捕获相先于行处理器 ⇒
    // stopPropagation 才真正把「展开全名」与「开详情」分开。
    carrier.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement|null} */ (e.target);
      const nameEl = target && target.closest ? target.closest('.bg-task-name') : null;
      if (!nameEl) return;
      const truncated = nameEl.scrollWidth > nameEl.clientWidth + 1;
      if (!truncated && !nameEl.classList.contains('is-expanded')) return;
      e.stopPropagation(); // 展开/收起全名 ≠ 开详情（行体点击语义不变）
      nameEl.classList.toggle('is-expanded');
      nameEl.setAttribute('aria-expanded', nameEl.classList.contains('is-expanded') ? 'true' : 'false');
    }, true);
  }
}
