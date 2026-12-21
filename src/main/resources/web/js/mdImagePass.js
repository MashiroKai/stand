// mdImagePass.js — markdown 正文图片的「候选路径构造＋铸票＋失败处理」单源
// （ask-image-ticket 批 2026-11-24 · 作者报「Ask 回答正文相对路径图片看不了」）。
//
// 修前形态：这套管线只活在 viewers/markdown.js 的**字符串级** pass 里（文档查看器
// 专用）；Ask 对话内核（askDialog.setMarkdownHtml）走通用 markdown 渲染，相对路径
// 图片按页面 URL 解析 ⇒ `/attachments/<目录>/x.png` 404 text/plain（作者 2026-11-24
// 实测样本）。本批把「候选表 / 铸票判决 / 失败占位 / onerror 级联自愈」抽成共享
// 模块，两个消费面零第二套实现：
//   · viewers/markdown.js —— **字符串级** pass（marked 输出在进 DOM 前改写 src；
//     行为逐字保留，只换模块边界）；
//   · askDialog.js —— **DOM 级** pass（resolveRelativeImages：setMarkdownHtml
//     落地后对气泡体里的 <img> 就地铸票换 src；基准目录 = cfg.docPath() 所指
//     文档所在目录——「所问文档所在目录」正是回答正文相对路径的语义）。
//
// 纪律（两消费面同守，与文档查看器批 2026-11-05 同源）：
//   · 字节出口零新增：终局 URL = **既有**内容寻址出口 `/api/nf-obj/<cid>/<name>[?w=]`
//     （铸票应答带回 cid 且非流式件时优先；可复用的既有端点，不新增端点），
//     无 cid / 流式件回落**既有** `/api/nf-file?path&ticket`；票据经既有
//     POST /api/nf-ticket 批量铸；凭据不进 URL（cookie / Authorization 头）；
//     直连文件系统一律不经前端。
//     （作者裁定 2026-12-16 聊天图片 cid 腿批：原纪律「终局 URL 始终
//      `/api/nf-file?path&ticket`」与「不新增端点」在本批按下述解释统一：
//      「不新增端点」= 复用既有 `/api/nf-obj` 出口，不新建字节路由；原句按此更新，
//      无 cid / 视频 / >64MiB / 失败回落仍逐字走票据 URL。）
//   · 失败不许静默：路径解析不到 / 404 / 票据被拒 ⇒ 一块明确的失败占位
//     （nf-md-img-fail 族，class 与文档查看器共用一份），绝不留白。
//   · 无文档上下文（选区档 Ask 无 cfg.docPath）且引用是相对路径 ⇒ 同样落
//     明确占位（canvas.imgFailNoDoc），**零网络**——不发明注定 404 的页面相对请求。
//
// 本模块不认识任何消费面（不查画布 DOM、不开面级事件）；作用域一律由调用方传入。

import { mintTickets, ticketRejects, reMint, cachedContentUrl, byteUrl, stripCredentialParams, decodePathParam, ticketSizeOf } from './nfTicket.js';
// 媒体压缩批 P0（Q8）：markdown 正文图也走 ?w= 缩略（宽度单源 = mediaThumbWidth 叶子）。
import { thumbWidthForPath } from './mediaThumbWidth.js';
// 账本单点（二次加载清剿批 2026-10-24 语义原样）：nfViewerUrl 命中零抓取 / 未命中
// 取数即入账；blob 解码失败自愈逐出（nfCacheDrop，见下方 mdImgFail ①）。
import { nfViewerUrl, nfCacheDrop, previewWidth } from './nfFileCache.js';
import { t } from './i18n.js';

/** 图片扩展名（决定 `![[…]]` 是「图片嵌入」还是「文档引用」）。 */
export const MD_IMG_EXT_RE = /\.(png|jpe?g|jfif|gif|webp|avif|bmp|svg|ico|tiff?)$/i;

/** 「浏览器本分」的 src（远端 / data: / blob: / 已代理 / 协议头排除）—— 这些不
 *  归 pass 管也**不许摘**：摘了远端图就不出。三个判定点共用一枚（候选表、
 *  DOM 级 Pass 1、落 DOM 前的中和腿）——判据分裂 = 一处摘一处留。 */
const MD_IMG_BROWSER_RE = /^(https?:|data:|blob:|\/api\/|javascript:|mailto:)/i;

/** vault 根 = 文档库的注册根。wiki-docs 纪律的布局口径（SKILL.md「Vault layout」）：
 *  vault 根 = `<data_root>/projects/<project>/.stand/docs/`，附件按惯例放
 *  `<vault>/attachments/` 或 `<vault>/assets/`（`docs/attachments/…`）。
 *  `/…/.stand/docs/design/x.md` ⇒ `/…/.stand/docs`；
 *  不在 `docs/` 下但仍在 `.stand/` 里（少见）⇒ `/…/.stand`；
 *  两者都不在（repo reports/、/tmp 夹具）⇒ ''，候选表自然少几层，不猜。 */
export function vaultRootOf(absPath) {
  if (!absPath) return '';
  const norm = String(absPath).replace(/\\/g, '/');
  const docsIdx = norm.lastIndexOf('/.stand/docs/');
  if (docsIdx >= 0) return String(absPath).slice(0, docsIdx + '/.stand/docs'.length);
  const standIdx = norm.lastIndexOf('/.stand/');
  if (standIdx >= 0) return String(absPath).slice(0, standIdx + '/.stand'.length);
  return '';
}

/** 文档自身所在目录（相对路径图片的第一优先级基准）。`a/b/x.md` ⇒ `a/b`；
 *  无路径分隔符 ⇒ ''（无目录上下文）。 */
export function docDirOf(absPath) {
  if (!absPath) return '';
  return String(absPath).substring(0, String(absPath).lastIndexOf(String(absPath).includes('\\') ? '\\' : '/'));
}

/** 属性值转义（候选路径/原路径要进 data-*，引号与尖括号必须先折叠）。 */
export function escapeAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 原始 src → 已解码引用（marked 会 percent-encode：`assets/截屏 1.png` 与
 *  `<assets/x 2.png>` 都到这里变成 `assets/%E6%88%AA…%201.png`。先解码，否则下面
 *  再转义一次、端点去找一个字面 `%E6…` 的文件。非法转义（名字里的真 `%`）原样用）。 */
export function decodeImgRef(raw) {
  try { return decodeURIComponent(raw); } catch (e) { return raw; }
}

/** `file://` 前缀剥离（markdown-image-path-robustness 批 2026-12-21）：正文写
 *  `file:///D:/a/b.png` / `file:///home/u/a.png` 时剥成普通路径档进票据管线
 *  （浏览器对 http 页面的 file: src 本来就不取数，票据端点是唯一可走路径）。
 *  `file://` 三斜杠的第三条是空 host 分隔，盘符形态折叠掉；非 file:// 原样返回。 */
export function stripFileScheme(ref) {
  const s = String(ref == null ? '' : ref);
  if (!/^file:\/\//i.test(s)) return s;
  let out = s.replace(/^file:\/\//i, '');
  if (/^\/[A-Za-z]:/.test(out)) out = out.slice(1); // file:///D:/x → D:/x
  return out;
}

/** 绝对路径候选链（markdown-image-path-robustness 批 2026-12-21）：同一目标文件
 *  的等价拼写依次入表，全部都交给既有铸票/白名单端点逐一判（判据在端点一侧，
 *  这里零放宽）——①原文 ②percent-decode（前端保护批写入的 %5C/%20/%28/%29/
 *  %23/%3F 解回原字符）③④反斜杠归一正斜杠（Windows 两侧都收，顺带把解出的
 *  反斜杠变成本库 normalizeSeparators 的形状）。去重保序；非法转义原文兜底。 */
function absPathCandidateList(src) {
  /** @type {string[]} */
  const out = [];
  const push = (p) => { if (p && !out.includes(p)) out.push(p); };
  push(src);
  let d = src;
  try { d = decodeURIComponent(src); } catch (e) { /* 非法转义 → 原文 */ }
  push(d);
  push(d.replace(/\\/g, '/'));
  push(src.replace(/\\/g, '/'));
  return out;
}

/** 一张图 src 的**候选绝对路径**表（按作者令的优先级排，去重后交给级联）。
 *
 *  ①`文档自身所在目录 + ref`
 *  ②`vault 根 + ref`（vault 根 = `…/.stand/docs`）
 *  ③`<vault>/attachments/<ref>`、`<vault>/assets/<ref>` —— **vault 的附件惯例目录**。
 *    作者第二份复现样本就是这一条：正文写的是裸文件名 `![[x.png]]`，图却在
 *    `docs/attachments/x.png`（既不在文档同目录、也不在 vault 根），只按 ①② 解析
 *    必然 404 —— 这正是「截图在里面但不渲染」的那条离线路径。
 *  ④绝对路径 / `~`（`~` 由 /api/nf-file 端点展开成 user.home）= 候选链（absPathCandidateList：
 *    原文 → percent-decode → 斜杠归一；markdown-image-path-robustness 批——
 *    Windows 反斜杠/`file://`/编码形态的同一文件按等价拼写再试，全部被端点拒绝
 *    才落失败占位。遍历（`..`）与 NUL 仍一律拒，铸票端点的凭据/白名单判据原样）
 *  ⑤此表之外的字节出口 = 既有内容寻址出口 `/api/nf-obj/<cid>/<name>[?w=]`
 *    （有 cid 且非流式件优先）或既有 `/api/nf-file?path&ticket`（无 cid / 流式件 /
 *    >64MiB / 失败回落）；不新增端点、凭据不进 URL、直连文件系统一律不经前端。
 *  @param {string} ref 文档里写的原始引用
 *  @param {string} docDir 文档自身目录（'' = 无路径上下文）
 *  @param {string} vaultRoot vault 根（'' = 不在 vault 里）
 *  @returns {string[]|{device: string, path: string}[]} 空数组 = 远端 / data: / 已代理 URL（原样留给浏览器） */
/** @param {string} ref @param {string} docDir @param {string} vaultRoot @param {{device: string, path: string}|null} [remotePointer] */
export function imageCandidates(ref, docDir, vaultRoot, remotePointer = null) {
  const src0 = String(ref == null ? '' : ref).trim();
  if (!src0) return [];
  if (MD_IMG_BROWSER_RE.test(src0)) return [];
  // file:// 形态剥前缀成普通路径档（候选链从剥后形态出发；原文仍由调用方的
  // 失败占位展示，不经此处）。
  const src = stripFileScheme(src0);
  const rawPath = src.split(/[?#]/, 1)[0];
  if (rawPath.includes('\\\\') || rawPath.includes('\\0') || /%00/i.test(rawPath)) return [];
  // 分类解码（decodeImgRef 同口径）：前端保护批写入的 %5C 系解回原字符后再判
  // 绝对性/遍历；非法转义保持原文。
  const classDecoded = (() => { try { return decodeURIComponent(rawPath); } catch (e) { return rawPath; } })();
  const classPath = classDecoded.replace(/\\/g, '/');
  if (src.includes('\0') || /%00/i.test(src) || classPath.split('/').includes('..')) return [];
  const isAbsolute = classPath.startsWith('/') || classPath.startsWith('~') || /^[A-Za-z]:/.test(classPath);
  if (isAbsolute) return remotePointer ? [] : absPathCandidateList(src);
  // Relative references are confined to the source document tree; reject traversal,
  // encoded traversal, backslash paths and NUL before any fallback.
  if (/%(?:2f|5c)/i.test(rawPath)) return [];
  const rel = classPath.replace(/^\.\//, '');
  /** @type {(string|{device: string, path: string})[]} */
  const out = [];
  const push = (p) => { if (p && !out.includes(p)) out.push(p); };
  // ① 文档自身所在目录（`![](assets/x.png)` 的标准 markdown 语义）
  if (remotePointer) return [{ device: remotePointer.device, path: `${String(remotePointer.path).replace(/\\/g, '/').replace(/[^/]*$/, '')}${rel}` }];
  if (docDir) push(docDir + '/' + rel);
  // ② vault 根
  if (vaultRoot) push(vaultRoot + '/' + rel);
  // ③ vault 的附件惯例目录（裸文件名的 Obsidian 嵌入语义 + 本库布局）
  if (vaultRoot) {
    push(vaultRoot + '/attachments/' + rel);
    push(vaultRoot + '/assets/' + rel);
  }
  // 文档在 vault 子目录里时，同级的 attachments/assets 也试一档（`docs/design/x.md`
  // 引用 `docs/attachments/a.png` 的写法）
  if (docDir && vaultRoot && docDir !== vaultRoot) {
    push(docDir + '/attachments/' + rel);
    push(docDir + '/assets/' + rel);
  }
  if (!out.length) push(rel);
  return out;
}

/** 读 `data-nf-md-alt` 里剩下的候选 URL 表（encodeURIComponent(JSON) 载体）。 */
export function readAltUrls(ds) {
  try {
    const parsed = JSON.parse(decodeURIComponent(ds.nfMdAlt || ''));
    return Array.isArray(parsed) ? parsed.filter((u) => typeof u === 'string' && u) : [];
  } catch (e) { return []; }
}

/** 读 `data-nf-md-alt-paths`（与 alt URL 表同序并行；cid URL 本身不含 path，
 *  级联切换后仍需把真实生效路径写回 `nfMdPath` 供灯箱/点击路由使用）。 */
export function readAltPaths(ds) {
  try {
    const raw = ds && ds.nfMdAltPaths;
    if (!raw) return [];
    const parsed = JSON.parse(decodeURIComponent(raw));
    return Array.isArray(parsed) ? parsed.filter((p) => typeof p === 'string' && p) : [];
  } catch (e) { return []; }
}

/** 服务端 reason → 状态码（失败占位据此说人话）。 */
export function remotePointerUrl(device, path) {
  const raw = String(path || '');
  const normalized = raw;
  const decoded = (() => { try { return decodeURIComponent(raw); } catch { return raw; } })();
  const parts = decoded.split('/');
  if (!device || !normalized || raw.indexOf('\0') >= 0 || raw.includes('%00') || raw.includes('\\') || parts.includes('..')) throw new Error('Invalid remote pointer path');
  return `/api/remote-file?device=${encodeURIComponent(device)}&path=${encodeURIComponent(normalized)}`;
}

export async function fetchRemotePointerBlob(device, path, signal) {
  const { authHeaders } = await import('./flowHelpers.js');
  const response = await fetch(remotePointerUrl(device, path), { headers: authHeaders(), credentials: 'same-origin', cache: 'no-store', signal });
  if (!response.ok) {
    const error = /** @type {Error & {status?: number}} */ (new Error(await response.text().catch(() => response.statusText)));
    error.status = response.status;
    throw error;
  }
  const blob = await response.blob();
  return { blob, url: URL.createObjectURL(blob), etag: response.headers.get('ETag') || '' };
}

/** 服务端 reason → 状态码（失败占位据此说人话）。
 *  `pickup-expired`（nf-ticket refetch 批 2026-12-20，台账 #5667）= 引擎侧文件的
 *  本地 pickup 副本被 7 天 TTL 清扫且设备重取未成功——归 404 族（资源当前不可读），
 *  但文案单列（见 [[mdImageFailReason]]），不说成「文件不存在」。 */
export function reasonStatus(reason) {
  const r = String(reason || '');
  if (r === 'not-found' || r === 'missing' || r === 'pickup-expired') return 404;
  if (r.startsWith('credential') || r === 'denied') return 403;
  if (r === 'extension-not-allowed') return 415;
  return 0;
}

/** 失败占位的**原因文案**：HTTP 状态码 → 作者能据以行动的一句话。
 *  `detail` = 服务端判决 reason 原文（铸票面当场判决 / onerror 探针回填都有）：
 *  `pickup-expired`（nf-ticket refetch 批 2026-12-20，台账 #5667）单列如实文案——
 *  「本地副本已过期清理、设备重取未成功 + 可行动的下一步」，不落 404 的
 *  「文件不存在」档（指针还在设备上，只是本地副本被 TTL 清扫了）。
 *  @param {number} status @param {string} [detail] */
export function mdImageFailReason(status, detail) {
  const s = Number(status) || 0;
  if (s === 404 || s === 410) {
    if (String(detail || '').trim() === 'pickup-expired') return t('canvas.imgFailPickupExpired');
    return t('canvas.imgFailMissing', { status: String(s) });
  }
  // 401 / 403 **分叉**（作者裁 2026-11-19「区分」）：401 = 请求根本没带票（真因 =
  // 没有凭据：铸票面没给票 / 退避窗内无票 / URL 形状问题），403 = 带了票但票被判据
  // 拒绝（`X-Nf-Reason`：invalid-ticket / expired / path-mismatch / credential-*）。
  // 共用一句会把「没有票」误报成「票被拒」—— 服务端语义未动，只拆文案与分支。
  if (s === 403) return t('canvas.imgFailDenied', { status: String(s) });
  if (s === 401) return t('canvas.imgFailNoCredential', { status: String(s) });
  if (s === 429 || s === 503) return t('canvas.imgFailBusy', { status: String(s) });
  if (s === 400) return t('canvas.imgFailBadPath', { status: String(s) });
  if (s === 415) return t('canvas.imgFailUnsupported', { status: String(s) });
  if (s === 0) return t('canvas.imgFailUnreachable');
  return t('canvas.imgFailUnknown', { status: String(s), detail: detail || '' });
}

/** 尽力探一次终局 URL 的 HTTP 状态（只为把「为什么失败」写准；失败面已经在）。 */
export async function probeMdImageUrl(url) {
  if (!url) return 0;
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    return res.status;
  } catch (e) { return 0; }
}

/** 失败占位的 **HTML 串**形态（**铸票面当场判决**用：全部候选都被端点拒绝
 *  ⇒ 连 <img> 都不发，直接落一块明确占位，原因来自服务端 `rejected` 判决）。
 *  与 showMdImageFailure 产物同构（同一组 class + 同一个 data 标记），样式与
 *  测试选择器两边共用一份。
 *  @param {string} ref 文档里写的原路径原文
 *  @param {number} status 由服务端 reason 映射来的状态码（404/403/415/0）
 *  @param {string} [detail] 服务端 reason 原文（诊断留痕）
 *  @returns {string} */
export function mdImageFailHtml(ref, status, detail) {
  return '<div class="nf-md-img-fail" data-nf-md-img-fail="1"'
    + ` data-nf-md-img-status="${escapeAttr(String(status || 0))}"`
    + (detail ? ` data-nf-md-img-reason="${escapeAttr(detail)}"` : '')
    + '>'
    + `<div class="nf-md-img-fail-title">${escapeAttr(t('canvas.imgFailTitle'))}</div>`
    + `<div class="nf-md-img-fail-reason">${escapeAttr(mdImageFailReason(status, detail))}</div>`
    + `<code class="nf-md-img-fail-path">${escapeAttr(ref)}</code>`
    + '</div>';
}

/** 终局失败面：把坏掉的 <img> 换成一块**明确**的占位（原因 + 原路径），
 *  绝不留白。视频/文档里作者能立刻读到「哪张图、哪条路径、为什么」。
 *  返回换上的占位节点（调用方据此挂自愈腿；提前返回/链接回退时为 null）。
 *  @param {HTMLImageElement} img
 *  @returns {HTMLElement|null} */
export function showMdImageFailure(img) {
  if (!img || !img.isConnected) return null;
  const ds = img.dataset || {};
  // 链接图（md-link-image 批）：失败回退成原普通链接，不落图片失败占位。
  if (ds.nfLinkHref && replaceWithLinkImageFallback(img)) return null;
  const authored = ds.nfMdEmbed ? `![[${ds.nfMdEmbed}]]` : (ds.nfMdSrc || img.getAttribute('src') || '');
  const box = document.createElement('div');
  box.className = 'nf-md-img-fail';
  box.setAttribute('data-nf-md-img-fail', '1');
  if (ds.nfMdEmbed) box.setAttribute('data-nf-md-embed', ds.nfMdEmbed);
  const head = document.createElement('div');
  head.className = 'nf-md-img-fail-title';
  head.textContent = t('canvas.imgFailTitle');
  const reason = document.createElement('div');
  reason.className = 'nf-md-img-fail-reason';
  const known = Number(ds.nfMdErr || 0);
  reason.textContent = mdImageFailReason(known, ds.nfMdErrText);
  const pathEl = document.createElement('code');
  pathEl.className = 'nf-md-img-fail-path';
  pathEl.textContent = authored;
  box.append(head, reason, pathEl);
  img.replaceWith(box);
  // 原因精修：渲染期没拿到状态码（直取票据 URL 失败）⇒ 探一次状态码写回。
  if (!known) {
    const probeUrl = ds.nfMdFb || img.getAttribute('src') || '';
    probeMdImageUrl(probeUrl).then((status) => {
      if (!box.isConnected) return;
      box.setAttribute('data-nf-md-img-status', String(status));
      reason.textContent = mdImageFailReason(status, '');
    }).catch(() => { /* 占位已经在，探测器失败不改结论 */ });
  }
  return box;
}

/** 失败占位的 **DOM 节点**形态（DOM 级 pass 用——askDialog 那条腿改的是已落地的
 *  节点，不是 HTML 字符串）。与 mdImageFailHtml 同构（同一解析产物）。
 *  @param {string} ref @param {number} status @param {string} [detail]
 *  @returns {HTMLElement} */
export function mdImageFailNode(ref, status, detail) {
  const parsed = new DOMParser().parseFromString(mdImageFailHtml(ref, status, detail), 'text/html');
  const node = parsed.body.firstElementChild;
  return /** @type {HTMLElement} */ (node || document.createElement('div'));
}

/** 无文档上下文的占位（Ask 选区档：没有「所问文档」，相对引用无从解析）。
 *  形态与失败占位同族（同 class / 同 data 标记 + 专属 data-nf-md-img-nodoc），
 *  原因一句话说清「这份回答没有文档上下文」，原路径原文照给人看。零网络。
 *  @param {string} ref 回答正文里写的原路径原文
 *  @returns {HTMLElement} */
export function mdImageNoDocNode(ref) {
  const box = document.createElement('div');
  box.className = 'nf-md-img-fail';
  box.setAttribute('data-nf-md-img-fail', '1');
  box.setAttribute('data-nf-md-img-nodoc', '1');
  box.setAttribute('data-nf-md-img-status', '0');
  const head = document.createElement('div');
  head.className = 'nf-md-img-fail-title';
  head.textContent = t('canvas.imgFailTitle');
  const reason = document.createElement('div');
  reason.className = 'nf-md-img-fail-reason';
  reason.textContent = t('canvas.imgFailNoDoc');
  const pathEl = document.createElement('code');
  pathEl.className = 'nf-md-img-fail-path';
  pathEl.textContent = ref;
  box.append(head, reason, pathEl);
  return box;
}

// ── 链接形式图片的回退（md-link-image 批，2026-12-16）─────────────────────────
// markdown 把图片写成链接（`[说明](https://…/x.png)` / 裸图片 URL）时，渲染器
// （utils.js + mdLinkImages.js）产出 `<img class="nf-zoom-img nf-md-link-img" …>`，
// 并用 data-nf-link-* 记住原链接三要素（href / 文本 / title）。**链接图失败 ⇒
// 退回原普通链接**（作者要求「失败时要有优雅回退（显示为普通链接）」），而标准
// 图片语法 `![alt](url)` 仍走既有 nf-md-img-fail 明确占位（零行为变更）。
//   · 远端链接图经同源代理 `/api/link/img?u=` 取字节（CSP / SSRF / content-type
//     嗅探与缓存都在既有端点一侧）——代理失败 ⇒ 文档级 error 捕获立刻换回 <a>；
//   · 本地/相对路径链接图走既有候选级联（vault 根自愈保留），走到终局失败时
//     （铸票全拒 / 无文档上下文 / 级联终局）换回 <a>；
//   · Canvas viewer 的字符串级铸票失败面用 linkFallbackHtmlFromTag 同口径。

/** 回退链接 href 纵深校验：http(s) 或安全相对/本机路径；其余（javascript:/data:/
 *  protocol-relative / 控制字符）一律拒绝。 */
export function isSafeLinkImageHref(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 2048) return false;
  if (/[\u0000-\u001f\u007f]/.test(s)) return false;
  if (s.startsWith('//') || s.startsWith('\\')) return false;
  if (/^[A-Za-z]:(?:[\\/]|%5c|%2f)/i.test(s)) return true; // Windows 绝对路径（非 scheme）
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
  if (m) return /^(https?)$/i.test(m[1]);
  return true; // 相对路径
}

/** 解 HTML 属性转义（linkFallbackHtmlFromTag 读回的 data-* 值）。 */
function decodeHtmlAttrValue(raw) {
  return String(raw == null ? '' : raw)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** 由一枚链接图 <img> 构造回退 <a>（不替换节点；非链接图 / href 不安全 ⇒ null）。 */
export function linkImageFallbackAnchor(img) {
  if (!img || !img.dataset) return null;
  const href = String(img.dataset.nfLinkHref || '');
  if (!href || !isSafeLinkImageHref(href)) return null;
  const a = document.createElement('a');
  a.className = 'nf-md-link-img-fallback';
  a.setAttribute('href', href);
  a.setAttribute('target', '_blank');
  a.setAttribute('rel', 'noopener noreferrer nofollow');
  const title = String(img.dataset.nfLinkTitle || '');
  if (title) a.setAttribute('title', title);
  a.textContent = String(img.dataset.nfLinkText || href);
  return a;
}

/** 把链接图 <img>（连同聊天块级图外壳 .nf-md-figure / .nf-md-img-wrap）换回普通
 *  链接 <a>。成功 true；非链接图 / 无父节点 ⇒ false（调用方继续既有失败面）。 */
export function replaceWithLinkImageFallback(img) {
  if (!img || !img.dataset || !img.dataset.nfLinkHref) return false;
  const a = linkImageFallbackAnchor(img);
  if (!a) return false;
  const fig = img.closest ? img.closest('.nf-md-figure') : null;
  if (fig && fig.parentNode) { fig.replaceWith(a); return true; }
  const wrap = img.closest ? img.closest('.nf-md-img-wrap') : null;
  if (wrap && wrap.parentNode) { wrap.replaceWith(a); return true; }
  if (img.parentNode) { img.replaceWith(a); return true; }
  return false;
}

/** 字符串级回退：从一枚链接图 <img ... data-nf-link-href="…"> 的标签片段产出
 *  与原链接等价的 <a> HTML；非链接图 / href 不安全 ⇒ null。 */
export function linkFallbackHtmlFromTag(tagHtml) {
  const src = String(tagHtml == null ? '' : tagHtml);
  const hrefM = /data-nf-link-href="([^"]*)"/.exec(src);
  if (!hrefM) return null;
  const href = decodeHtmlAttrValue(hrefM[1]);
  if (!isSafeLinkImageHref(href)) return null;
  const textM = /data-nf-link-text="([^"]*)"/.exec(src);
  const titleM = /data-nf-link-title="([^"]*)"/.exec(src);
  const text = textM ? decodeHtmlAttrValue(textM[1]) : href;
  const title = titleM ? decodeHtmlAttrValue(titleM[1]) : '';
  return `<a class="nf-md-link-img-fallback" href="${escapeAttr(href)}"`
    + (title ? ` title="${escapeAttr(title)}"` : '')
    + ` target="_blank" rel="noopener noreferrer nofollow">${escapeAttr(text || href)}</a>`;
}

let _linkImgFallbackBound = false;

/** 文档级 error 捕获：远端链接图（经 /api/link/img?u= 同源代理）加载失败 ⇒ 立即
 *  退回普通链接。本地/相对链接图的失败由候选级联走到终局后回退（保留 vault 根
 *  自愈腿），这里只接管代理腿并拦下后续失败面（不让它再落 nf-md-img-fail）。 */
export function installMdLinkImageFallback() {
  if (_linkImgFallbackBound || typeof document === 'undefined') return;
  _linkImgFallbackBound = true;
  document.addEventListener('error', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) return;
    const ds = target.dataset || {};
    if (!ds.nfLinkHref) return;
    const src = target.getAttribute('src') || '';
    if (!src.startsWith('/api/link/img?')) return;
    if (replaceWithLinkImageFallback(target)) event.stopPropagation();
  }, true);
}

let _remoteMdImgFallbackBound = false;

// ── 远端标准图片的失败占位（card-external-image-load 批，2026-12-21）────────
// `![alt](https://…)` 经同源代理渲染（mdLinkImages.renderImageTokenMarkup）后，
// 代理失败（404 / 415 非图 / 5xx 上游死）⇒ 落**既有 nf-md-img-fail 明确占位**
// （作者裁定 2026-12-16：标准图片语法走明确占位、不回退普通链接）。零第二套
// 失败面：showMdImageFailure 的 probe 腿会把代理应答状态码映射进原因文案，
// data-nf-md-src（原 URL）就是占位里显示的「原路径」。
export function installRemoteMdImageFallback() {
  if (_remoteMdImgFallbackBound || typeof document === 'undefined') return;
  _remoteMdImgFallbackBound = true;
  document.addEventListener('error', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) return;
    const ds = target.dataset || {};
    if (ds.nfMdRemote !== '1') return;
    const src = target.getAttribute('src') || '';
    if (!src.startsWith('/api/link/img?')) return;
    if (showMdImageFailure(target)) event.stopPropagation();
  }, true);
}

// ── onerror 级联（与文档查看器逐字同源）─────────────────────────────────────
// 顺序：①账本 blob 解码失败的自愈腿（逐出账本 + 回落票据 URL 恰一次）→ ①′ 票据
// 自愈（401/403 重铸 ≤3 次）→ ②候选级联（文档目录腿失败 ⇒ vault 根腿，一次一张、
// 不成环）→ ③终局失败占位（原因 + 原路径，绝不留白）。
// （仍发布在 window.__nfMdImgFail：字符串级 pass 的 onerror 是内联属性、求值于全局
//   作用域——模块 import 不可见。DOM 级 pass 直接持模块引用。）

/**
 *  @param {HTMLImageElement} img
 *  @returns {void}
 */
function mdImgFail(img) {
  if (!img || !img.dataset) return;
  const ds = img.dataset;
  const fallback = ds.nfMdFb || '';
  // ① 账本 blob 解码失败：坏字节逐出账本，回落（cid 优先的）候选 URL 恰一次。
  // 路径优先取 ds.nfMdPath（cid URL 没有 path= 参数，解析 fallback 拿不到路径）。
  if (img.src && img.src.startsWith('blob:') && fallback && !ds.nfMdRetried) {
    ds.nfMdRetried = '1';
    const q = /[?&]path=([^&]*)/.exec(fallback);
    const p = ds.nfMdPath || (q ? decodePathParam(q[1]) : null);
    if (p) {
      const drops = [nfCacheDrop('nf:' + p).catch(() => {})];
      const w = previewWidth();
      drops.push(nfCacheDrop('nf:' + p + '@w' + w).catch(() => {}));
      void Promise.all(drops);
    }
    img.src = fallback;
    return;
  }
  // ①′ 票据自愈（B1，票据自愈批 2026-11-19 · 作者令「文档里的图片，重启/票过期后
  // 必须自愈恢复，不许长期停在错误态」）：<img>/<video> 元素腿此前只有「①账本坏字节
  // 逐出 + 回落那枚**可能已过期**的候选 URL」与「②候选级联」两条腿 —— 网关重启
  // 清空票仓、或票 TTL 过期后，回落的那枚旧票 URL 同样 401/403，于是（② 的候选全都
  // 骑同一批失效票）直落 ③ 终局占位（作者实拍「无权读取，票据被拒（HTTP 401）」停住）。
  // 这里补一条腿：**重铸新票**并重试。覆盖面 = 401 与 403 的**全部** reason
  // （invalid-ticket / expired / path-mismatch / credential-* —— 只按**状态类**判，
  // 不筛服务端 reason，因为元素腿拿不到 reason 时要照旧自愈）。
  //   · 闸① **只对票的失败动手**：onerror 不带状态，所以用 probeMdImageUrl
  //     探一次；探到 401/403 才重铸。404/400/415 等非票因 ⇒ 逐字交回既有 ② 候选
  //     级联（否则会把「文件不存在」误当票据问题去重铸，并对不存在路径打转）。
  //   · 闸② **每次失败至多重铸 3 次**（nfMdRerolls 计数）：任何情形都不成环。
  //   · 探到的状态回填 nfMdErr ⇒ ③ 不必再白探一次。
  // 服务端票仓语义与校验强度**一个字不动**：这只是把客户端已有的「重铸 + 重试」
  // 自愈腿补齐到元素腿。
  const rerolls = Number(ds.nfMdRerolls || 0);
  const carryingBlob = (img.getAttribute('src') || '').startsWith('blob:');
  if (rerolls < 3 && !carryingBlob) {
    const p = ds.nfMdPath || '';
    const failing = img.getAttribute('src') || '';
    // #5381：状态码只对**被诊断的那枚 URL** 有效（nfMdErrUrl）。同一 URL 的后续重试复用
    // 读数（不重复白探）；URL 一旦换掉（重铸后新票 URL / 外部重赋 src）旧读数作废、重新探。
    const known = (ds.nfMdErrUrl && ds.nfMdErrUrl === failing) ? Number(ds.nfMdErr || 0) : 0;
    if (p && (known === 0 || known === 401 || known === 403)) {
      ds.nfMdRerolls = String(rerolls + 1);
      const decide = known ? Promise.resolve(known) : probeMdImageUrl(failing).catch(() => 0);
      decide.then((s) => {
        if (!img.isConnected) return;
        const st = Number(s) || 0;
        if (st === 401 || st === 403) {
          // #5381：401/403 也是「已知状态」，必须回填 ds.nfMdErr —— 否则重铸耗尽
          // （或重铸拿不到新 URL 直接交回 ②/③）时 ③ 仍读到 0，把「没拿到票」误报成
          // 「读不到这张图（路径无效或无权限）」（作者 2026-12-18 实拍）；同时避免
          // 每次重试都再白探一遍（同 URL ⇒ known 非 0，decide 直接复用）。
          ds.nfMdErr = String(st);
          ds.nfMdErrUrl = failing;
          // 自愈后的 URL：cid 优先（重铸带回 cid），无 cid/流式回落新票 URL。
          // 但若失败的就是 cid URL（内容寻址不可变，同 URL 再请求只在凭据面变了才
          // 可能恢复），先走新票 URL（既有端点，凭据随 URL）确保能恢复。
          const failingWasObj = /\/api\/nf-obj\//.test(failing);
          return reMint(p)
            .then((ticketUrl) => {
              if (!img.isConnected) return;
              const cidUrl = failingWasObj ? '' : cachedContentUrl(p, previewWidth());
              const next = cidUrl || String(ticketUrl || '');
              if (next && next !== img.getAttribute('src')) img.src = next; // 新 URL ⇒ 再试
              else if (/** @type {any} */ (window).__nfMdImgFail) /** @type {any} */ (window).__nfMdImgFail(img); // 拿不到新 URL ⇒ 走 ②/③
            })
            .catch(() => { if (/** @type {any} */ (window).__nfMdImgFail) /** @type {any} */ (window).__nfMdImgFail(img); });
        }
        if (st) { ds.nfMdErr = String(st); ds.nfMdErrUrl = failing; } // 回填（③ 不再白探）
        if (/** @type {any} */ (window).__nfMdImgFail) /** @type {any} */ (window).__nfMdImgFail(img); // 非票因 ⇒ 交回 ②/③
      });
      return;
    }
  }
  // ② 候选级联：vault 根腿（或反过来的文档目录腿）再试恰一次/候选。
  const alts = readAltUrls(ds);
  if (alts.length) {
    const altPaths = readAltPaths(ds);
    ds.nfMdAlt = encodeURIComponent(JSON.stringify(alts.slice(1)));
    if (ds.nfMdAltPaths) ds.nfMdAltPaths = encodeURIComponent(JSON.stringify(altPaths.slice(1)));
    // 这个候选就是**真实生效**的路径了：看原图（lightbox）要拿它。
    // 并行路径表优先（cid URL 无 path= 参数）；老 DOM 退回从 URL 解析。
    const q2 = /[?&]path=([^&]*)/.exec(alts[0]);
    const np = altPaths[0] || (q2 ? decodePathParam(q2[1]) : null);
    if (np) ds.nfMdPath = np;
    img.src = alts[0];
    return;
  }
  // ③ 终局：明确失败占位（原因 + 原路径，绝不留白）；占位落位后再挂
  // **最后一次**有界自愈腿（见 scheduleTerminalHeal——隧道瞬断窗内级联整体
  // 失明时的恢复路径，md-embed-image-load 批 2026-12-20）。
  img.title = t('canvas.imgFailed') + ': ' + stripCredentialParams(ds.nfMdSrc || img.src || '');
  const box = showMdImageFailure(img);
  scheduleTerminalHeal(img, box);
}

/**
 * 终局占位的**最后一次自愈腿**（md-embed-image-load 批 2026-12-20 · 作者报
 * 「图文并茂里嵌入的图片突然会失效」， PsCube Bot 会话 8 图消息末位的
 * fig5_channel_cost.png 实证）：
 *
 * 生产 relay 日志还原（2026-12-20）：手机经门户隧道渲染该消息，8 张图各自
 * **恰一次**字节请求、无一重试（13:02:32.9→36.4 串行出票+取数，网关侧全部
 * 200）；紧随其后的失败级联**零追加请求** ⇒ 占位带着 **status 0**（无任何
 * HTTP 诊断）冻结在旧文案「路径无效或无权限」——而同一路径在桌面端同版
 * bundle 下实测出图、服务端四条腿（铸票/describe/nf-file/nf-obj）逐条 200。
 * 同日 13:29:44 同一消息的 fig1/fig1b **首击失败、重试即愈**——同一条隧道的
 * 瞬断是常态；级联耗尽恰逢断窗（13:02:36.4→40.9 之间隧道无任何活动）才是
 * 罕见态：断窗里连重铸/探测也死，级联的每条腿都在窗内打空。
 *
 * 修法：终局占位落位后，若失败**无诊断状态**（status 0）或 401/403（重铸
 * 耗尽——断窗里铸票腿同样死了），安排**恰一次**延迟重试（默认 5s，覆盖观测
 * ≈4.5s 断窗；测试 seam `window.__NF_MD_TERMINAL_HEAL_MS`）：重铸新票 ⇒ 成功
 * 则把**原 <img> 节点**（监听与 dataset 原样——wrapFigure 的 load/error 记
 * 账、级联、灯箱路由全部保持）换回占位处并赋新票 URL；重铸失败/占位已不在
 * ⇒ 占位原样保留。确定性拒（404/415 等已知非瞬态）不重试。有界：每图至多
 * 一次（nfMdLastResort），换回后的 <img> 再失败走既有终局（无第二次排程）。
 *
 * @param {HTMLImageElement} img 已被 showMdImageFailure 摘下的原节点（脱管但存活）
 * @param {HTMLElement|null} placeholder 终局占位（showMdImageFailure 的返回值）
 * @returns {void}
 */
function scheduleTerminalHeal(img, placeholder) {
  if (!img || !img.dataset || !placeholder) return;
  const ds = img.dataset;
  const known = Number(ds.nfMdErr || 0);
  if (!ds.nfMdPath || ds.nfMdLastResort === '1') return;
  if (known !== 0 && known !== 401 && known !== 403) return;
  ds.nfMdLastResort = '1';
  const path = ds.nfMdPath;
  const delay = Math.max(
    0,
    Number(
      (typeof window !== 'undefined' && /** @type {any} */ (window).__NF_MD_TERMINAL_HEAL_MS) || 5000
    )
  );
  setTimeout(() => {
    // 占位探测器（showMdImageFailure 的 !known 腿）若在延迟窗内把失败确诊为
    // **确定性拒**（404/410/415/400），重铸必然同拒 ⇒ 就地收手，占位原样保留。
    const diagnosed = Number(placeholder.getAttribute('data-nf-md-img-status') || 0);
    if (diagnosed === 404 || diagnosed === 410 || diagnosed === 415 || diagnosed === 400) return;
    reMint(path)
      .then((ticketUrl) => {
        const fresh = String(ticketUrl || '');
        if (!fresh || !placeholder.isConnected) return; // 拿不到新票 / 占位已不在 ⇒ 原样保留
        // 自愈计数清零：换回的 <img> 的级联从头起（nfMdLastResort 已置位 ⇒ 不再排程）。
        delete ds.nfMdRetried;
        delete ds.nfMdRerolls;
        delete ds.nfMdErr;
        delete ds.nfMdErrUrl;
        // 先回位再赋 src：加载/失败事件都在**在册**节点上发生 —— 失败 ⇒ 既有级联
        // 落回新占位（不产生脱管 img 的静默坏态）。
        placeholder.replaceWith(img);
        img.setAttribute('src', fresh);
      })
      .catch(() => { /* 隧道仍死 ⇒ 占位原样保留，等下一次渲染 */ });
  }, delay);
}

/** 把级联发布到 window.__nfMdImgFail（幂等）。字符串级 pass 注入的内联 onerror
 *  求值于全局作用域，靠它找到本实现；DOM 级 pass 直接持模块引用，无需全局，
 *  但级联自身的再入（①′/② 交回）走全局间接，两消费面都装上它最稳。 */
export function installMdImgFailGlobal() {
  /** @type {any} */ (window).__nfMdImgFail = mdImgFail;
}

// ── DOM 级 pass（Ask 回答正文）──────────────────────────────────────────────

/**
 * 落 DOM 前的**摘 src**腿（askDialog.setMarkdownHtml 在 DOMParser 之后、
 * importNode/replaceChildren 之前调）：把「会被页面相对解析」的 `<img>` 的
 * src 属性同步摘掉、原引用原文搬进 `data-nf-md-src`。
 *
 * 为什么必须在 importNode 之前（本批红实证，双核形态不同）：解析产物一旦经
 * `document.importNode` 落进**活文档**（节点文档 = fully active 的主文档——与
 * 是否已插列无关），src 就会触发图片取数：WebKit 在 clone/落地拍即发请求；
 * Chromium 排队到任务拍才判——但无文档上下文分支走 `replaceWith`（不摘 src），
 * 排队任务照样把请求发出去。两形态都会对相对路径发一轮**注定 404** 的页面
 * 相对请求（作者报障的原始形态）。摘掉后，终局 src 一律由 DOM 级 pass 就地
 * 换上（票 URL / 账本 blob / 失败占位）。
 *
 * 「浏览器本分」的 src（远端 / data: / blob: / 已代理）不摘——摘了远端图
 * 就不出；判定与候选表/DOM 级 pass 同一枚 MD_IMG_BROWSER_RE。
 *
 * data-nf-md-src 存**原始未解码**的引用原文（与字符串级 pass 的 data-nf-md-src
 * 同义）：解码统一在 Pass 1（decodeImgRef 单点，不二次解码）。
 *
 * @param {Element} root 解析产物容器（DOMParser 的 body）
 * @returns {void}
 */
export function neutralizePendingImages(root) {
  if (!root || !root.querySelectorAll) return;
  for (const el of Array.from(root.querySelectorAll('img'))) {
    const img = /** @type {HTMLImageElement} */ (el);
    const raw = img.getAttribute('src');
    if (raw == null || !raw) continue;
    if (MD_IMG_BROWSER_RE.test(String(decodeImgRef(raw)).trim())) continue; // 浏览器本分
    img.removeAttribute('src');
    img.dataset.nfMdSrc = raw;
  }
}

/**
 * 对**已落地**的 markdown 正文 DOM 就地解析相对路径图片：候选 → 批量铸票 →
 * 账本单点解析终局 src → onerror 级联（复用上方的共享实现，零第二套）。
 *
 * 与字符串级 pass 的两点形态差异（语义同源）：
 *   · **同步摘 src**：收集候选的同拍把 `src` 属性摘掉——否则浏览器会立刻按页面
 *     URL 对相对路径发一轮**注定 404** 的请求（作者报障的原始形态）。
 *   · **竞争闸 alive()**：Ask 的正文会多次重渲（流式 done / askState 回放 / 切文档
 *     都重建气泡）。每一渲染轮持一个 epoch；迟到的铸票/取数结果若属旧轮
 *     （节点已被新轮替换、或文档已切换），一律**弃写**——旧请求结果不得回填
 *     新 DOM，也不得对已弃图再发字节请求。
 *
 * 远端 / data: / blob: / 已代理 URL 原样留给浏览器；无文档上下文且引用为相对
 * 路径 ⇒ mdImageNoDocNode 占位（零网络）。
 *
 * @param {Element} scope 正文容器（气泡体）
 * @param {{ docPath?: string, pane?: Element, alive?: () => boolean }} [opts]
 *   docPath — 基准文档的绝对路径（'' = 无文档上下文）
 *   pane    — 账本 blob URL 的归属面（缺省 = scope）
 *   alive   — 竞争闸：本渲染轮是否仍是当前轮（缺省 = 恒真）
 * @returns {Promise<void>}
 */
export async function resolveRelativeImages(scope, opts = {}) {
  if (!scope || !scope.querySelectorAll) return;
  const docPath = opts.docPath || '';
  const pane = opts.pane || scope;
  const alive = opts.alive || (() => true);
  installMdImgFailGlobal();
  const docDir = docDirOf(docPath);
  const vaultRoot = vaultRootOf(docPath);

  // Pass 1（同步）— 收集 + 摘 src + 无上下文判决。引用读取顺序：先 data-nf-md-src
  // （落 DOM 前中和腿搬进来的原文），缺再看 src 属性（未经中和的直落形态——如
  // 基点行为兼容腿）。两处都存**未解码原文**，解码在此单点。
  /** @type {{ img: HTMLImageElement, ref: string, cands: string[] }[]} */
  const targets = [];
  for (const el of Array.from(scope.querySelectorAll('img'))) {
    const img = /** @type {HTMLImageElement} */ (el);
    // 已在处理中 / 已落位（同一气泡内增补渲染对同一 root 再跑一次 pass 时幂等跳过）。
    if (img.dataset.nfMdInFlight === '1' || img.dataset.nfMdPath) continue;
    const raw = img.dataset.nfMdSrc != null ? String(img.dataset.nfMdSrc) : img.getAttribute('src');
    if (raw == null || !raw) continue;
    const ref = decodeImgRef(raw);
    if (!ref) continue;
    if (MD_IMG_BROWSER_RE.test(String(ref).trim())) continue; // 浏览器的事
    // file:// 形态也算「有绝对指向」（markdown-image-path-robustness 批）：
    // 剥前缀后的本地路径照走候选链 + 铸票端点（凭据/白名单判据原样）。
    const absolute = ref.startsWith('/') || ref.startsWith('~') || /^[A-Za-z]:[\\/]/.test(ref) || /^file:\/\//i.test(ref);
    // 无文档上下文 + 相对引用 ⇒ 明确占位，零网络（不发明页面相对 404）。
    // 链接形式图片（[说明](x.png)）无文档上下文 ⇒ 退回普通链接。
    if (!docDir && !vaultRoot && !absolute) {
      if (!replaceWithLinkImageFallback(img)) img.replaceWith(mdImageNoDocNode(ref));
      continue;
    }
    // 同步摘 src（见头注）；dataset 载荷与字符串级 pass 同名同义（nf-md-src 一律
    // 存未解码原文，与中和腿一致）。
    img.removeAttribute('src');
    img.dataset.nfMdSrc = raw;
    img.dataset.nfMdErr = '';
    img.dataset.nfMdInFlight = '1';
    targets.push({ img, ref, cands: imageCandidates(ref, docDir, vaultRoot).filter((candidate) => typeof candidate === 'string') });
  }
  if (!targets.length) return;

  // Pass 2 — 一次批量铸票（候选一起去，级联时不再多发一次铸票）。
  const candidates = new Set();
  for (const t of targets) for (const p of t.cands) candidates.add(p);
  const tickets = await mintTickets([...candidates]);
  if (!alive()) return;
  // 铸票判决（`rejected` 表）：被端点拒绝的候选 = 确定读不到，直接跳过
  // （零请求、零「文件不存在被读成票据被拒」）。
  const rejects = ticketRejects();

  // Pass 3 — 逐图落位（终局 src 经账本单点；失败 ⇒ 级联数据 + 旧腿 URL）。
  await Promise.all(targets.map(async (t) => {
    if (!t.img.isConnected || !alive()) return; // 旧轮弃写
    const all = t.cands;
    const live = all.filter((p) => tickets.get(p));
    const unknown = all.filter((p) => !tickets.get(p) && !rejects.has(p));
    const usable = live.concat(unknown);
    if (!usable.length) {
      // 全部候选被端点拒绝 ⇒ 零请求，当场给明确失败占位（原因来自服务端判决）；
      // 链接形式图片退回原普通链接（md-link-image 批）。
      if (replaceWithLinkImageFallback(t.img)) return;
      const first = all.find((p) => rejects.has(p)) || all[0];
      t.img.replaceWith(mdImageFailNode(t.ref, reasonStatus(rejects.get(first)), rejects.get(first)));
      return;
    }
    const width = previewWidth();
    /** @param {string} p */
    const urlOf = (p) => {
      const tk = tickets.get(p);
      return byteUrl(p, tk || '', width); // cid 优先（既有 /api/nf-obj 出口）；无 cid 回落票据
    };
    const urls = usable.map(urlOf);
    t.img.dataset.nfMdPath = usable[0];
    t.img.dataset.nfMdAlt = encodeURIComponent(JSON.stringify(urls.slice(1)));
    t.img.dataset.nfMdAltPaths = encodeURIComponent(JSON.stringify(usable.slice(1)));
    // 级联入口（onerror）：DOM 级直接持模块引用（不依赖全局发布）。
    t.img.addEventListener('error', () => mdImgFail(t.img));
    try {
      const mdWidth = thumbWidthForPath(usable[0], ticketSizeOf(usable[0]), previewWidth());
      const finalUrl = await nfViewerUrl({ absPath: usable[0], objectUrl: null, pane, width: mdWidth });
      if (!t.img.isConnected || !alive()) return; // 迟到 ⇒ 弃写
      // blob 回落腿（与字符串级 pass 同义）：账本 src 失败时回落的那枚票据 URL。
      if (finalUrl && finalUrl !== urls[0]) t.img.dataset.nfMdFb = urls[0];
      if (finalUrl) t.img.setAttribute('src', finalUrl);
      else t.img.setAttribute('src', urls[0]);
    } catch (err) {
      if (!t.img.isConnected || !alive()) return; // 迟到 ⇒ 弃写
      const anyErr = /** @type {any} */ (err);
      t.img.dataset.nfMdErr = String(Number(anyErr.status || 0) || 0);
      t.img.setAttribute('src', urls[0]);
    }
  }));
}
