// messageIdentity.js — 聊天消息身份 `mid` 的**前端单点配方**（聊天检索统一批1，
// 2026-12-12）。
//
// 与 `nebflow.shared.ChatMessageIdentity`（Scala）**逐字节互逆**：同一份文本、同一套
// 归一化，双端算出的 `mid` 完全相同。任何一侧改口径，另一侧同批改，并由两侧各一组
// **相同测试向量**钉住（Scala: ChatMessageIdentitySpec；Node: tests/message-identity.test.mjs）。
//
// 配方（两侧共同定义，不得各自发挥）：
//   mid = `<ts>:<role>:<fingerprint>`
//     ts   = 消息自身时间戳（旧行无戳 ⇒ 0）
//     role = 'user' | 'assistant'（type==='user' ⇒ user；ai/agent/ask ⇒ assistant）
//     fingerprint = fnv1a64Hex(normalizeForFingerprint(text))  ← 16 位小写十六进制
//   normalizeForFingerprint：只留 Unicode L*（字母）与 Nd（十进制数字）码点，
//   其余（空白/标点/markdown 符号/emoji）全部丢弃，**再**整体小写（顺序不可换）。
//
// 为什么不用 crypto.subtle：它是异步 API，而打标/构符都在同步渲染腿上；FNV-1a 是
// 纯算术，双端可逐字节复刻。指纹只是复合键（会话 + ts + 角色 + 正文）的第三段，
// 不单独承担唯一性。
//
// 本模块零依赖、零 DOM —— 可被 node --test 直接 import（双端一致性测试就这样跑）。

export const MID_ROLES = Object.freeze(['user', 'assistant']);
export const MID_MAX_LENGTH = 96;

/**
 * 身份容差上限（毫秒）——与 Scala `nebflow` 侧 `SessionStore.MidTsToleranceMs` 同值。
 *
 * LLM 侧落戳（索引行）与 UI 侧落戳（`.ui.json` 行）不同源，实测会差 1–5ms，逐字节
 * `mid` 在这种差下必然失配；「同角色 + 同指纹 + |Δts| ≤ 本值取最近」才是同一行的
 * 可信证据。上限必须**有界**（同文案可能跨轮重复），也不得在调用处散写字面量——
 * 前端一切身份容差判定都从这里取。
 */
export const MID_TS_TOLERANCE_MS = 2000;

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;

/**
 * 指纹前归一化：只留字母（L*）与十进制数字（Nd），再整体小写。
 * @param {string} text
 * @returns {string}
 */
export function normalizeForFingerprint(text) {
  const s = typeof text === 'string' ? text : '';
  // \p{L} = L*，\p{Nd} = 十进制数字；顺序不可换（先过滤再小写）。
  return s.replace(/[^\p{L}\p{Nd}]/gu, '').toLowerCase();
}

/**
 * FNV-1a 64（UTF-8 字节流），输出 16 位小写十六进制（zero-padded）。
 * @param {string} normalized 已归一化文本
 * @returns {string}
 */
export function fnv1a64Hex(normalized) {
  const bytes = new TextEncoder().encode(typeof normalized === 'string' ? normalized : '');
  let h = FNV_OFFSET_BASIS;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * FNV_PRIME) & MASK64;
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * 正文指纹。
 * @param {string} text
 * @returns {string}
 */
export function messageFingerprint(text) {
  return fnv1a64Hex(normalizeForFingerprint(text));
}

/**
 * 构造 `mid`。`role` 不在 MID_ROLES 内时按 assistant 收口（与 Scala 侧同款宽进）。
 * @param {{ts?: number, role?: string, text?: string}} input
 * @returns {string}
 */
export function messageMid(input) {
  const o = input && typeof input === 'object' ? input : {};
  const role = MID_ROLES.includes(o.role) ? o.role : 'assistant';
  const ts = Number.isFinite(Number(o.ts)) && Number(o.ts) > 0 ? Math.trunc(Number(o.ts)) : 0;
  return `${ts}:${role}:${messageFingerprint(typeof o.text === 'string' ? o.text : '')}`;
}

/**
 * 拆解 `mid`；形状/角色不合法 ⇒ null（调用方据此回落到旧定位腿）。
 * @param {string} mid
 * @returns {{ts: number, role: string, fingerprint: string} | null}
 */
export function parseMid(mid) {
  if (typeof mid !== 'string' || !mid || mid.length > MID_MAX_LENGTH) return null;
  const parts = mid.split(':');
  if (parts.length !== 3) return null;
  const [tsPart, role, fingerprint] = parts;
  if (!MID_ROLES.includes(role)) return null;
  if (!fingerprint || fingerprint.length > 32) return null;
  if (!/^\d+$/.test(tsPart)) return null;
  return { ts: Number(tsPart), role, fingerprint };
}

/**
 * 是否为合法 `mid` 形状。
 * @param {string} mid
 * @returns {boolean}
 */
export function isMid(mid) {
  return parseMid(mid) !== null;
}

/**
 * 消息对象 → 角色词汇（`user` | `assistant`）。
 * 单一映射点：`type==='user'` ⇒ user，其余消息面（ai/agent/ask）⇒ assistant。
 * @param {{type?: string}} m
 * @returns {string}
 */
export function midRoleOfMessage(m) {
  return m && m.type === 'user' ? 'user' : 'assistant';
}

/**
 * 消息对象 → `mid`（DOM 打标与定位符构造的唯一入口）。
 * @param {{type?: string, timestamp?: number, text?: string}} m
 * @returns {string}
 */
export function midOfMessage(m) {
  const o = m && typeof m === 'object' ? m : {};
  return messageMid({ ts: o.timestamp, role: midRoleOfMessage(o), text: typeof o.text === 'string' ? o.text : '' });
}

/**
 * 可承载 `mid` 的消息类型——与 Scala 侧 `ChatMessageIdentity.partsOf` 的承载面
 * **同一集合**（user / ai / agent 三类 = 检索 `kinds=message` 能命中的消息行）。
 * 其余行（tool/ask/askUser/system…）两侧正文投影不同，打标也只会制造幽灵
 * 身份，故不打 `data-mid`，定位走旧 textPrefix 兼容腿。
 */
export const MID_CARRIER_TYPES = Object.freeze(['user', 'ai', 'agent']);

/**
 * 该消息行是否承载 `mid`。
 * @param {{type?: string}} m
 * @returns {boolean}
 */
export function carriesMid(m) {
  return !!m && typeof m === 'object' && MID_CARRIER_TYPES.includes(m.type);
}

/**
 * 承载行 → `mid`；不可承载行 ⇒ null（调用方据此不打标/回落旧腿）。
 * @param {{type?: string, timestamp?: number, text?: string}} m
 * @returns {string|null}
 */
export function midOfCarrier(m) {
  return carriesMid(m) ? midOfMessage(m) : null;
}

/**
 * 给一条消息行 DOM 打 `data-mid`；非承载行不动。
 * @param {Element|null|undefined} el
 * @param {{type?: string, timestamp?: number, text?: string}} m
 * @returns {boolean}
 */
export function tagRowMid(el, m) {
  if (!el || !(/** @type {any} */ (el).dataset)) return false;
  const mid = midOfCarrier(m);
  if (!mid) return false;
  /** @type {any} */ (el).dataset.mid = mid;
  return true;
}
