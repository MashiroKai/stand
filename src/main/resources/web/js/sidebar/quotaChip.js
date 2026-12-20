// quotaChip.js — provider 卡片「套餐额度」徽标（provider-quota-chip 批 2026-12-13，
// SWR 化 quota-swr 批 2026-12-14）。
//
// 用户令：「拿 cc-switch 的实现只做额度探测这一块，让用户能看到自己的额度」。
// 数据源 = POST /api/provider/quota（存储 provider 名；引擎侧出站探测 + 60s/15s
// TTL 缓存 + 单飞闸搭车——撞闸等共享结果不再 409），本件进程内同拍记忆 + SWR：
// stale 先上屏零等待、后台刷新回来原位替换——双开卡、面板重画零重复打点。
//
// 面板结构零知识纪律：本件**不知道**面板宿主 / 列表选择器（那是服务商面板唯一
// 实现面的职责，服务商面板结构外泄闸 check-provider-panel 同款约束——面板结构
// 词只许出现在唯一实现文件里），装饰入口只接收卡片元素数组。
//
// 安静纪律：supported=false（该供应商面无已知额度端点）或查询失败 ⇒ 卡片零注入
// （额度显示是增值读数，不添噪、不挡卡片、不影响既有交互）。凭据材料永不出现
// （后端已脱敏，本件零透传、零日志）。
//
// 门禁兼容：零设计字面量（造型全在 css/sidebar.css 的 cfg-quota-* 段，语气三档
// 复用既有 --ds-success/warn/danger-icon token）；文案全部 locales 单源。

import { t } from '../i18n.js';
import { escapeHtml } from '../utils.js';
import { authHeaders } from '../flowHelpers.js';
import { bgFetch } from '../bgFetch.js';

/** 前端进程内记忆（与引擎侧 TTL 同拍；失败读数也被记住，短 TTL 防打点风暴）。 */
const TTL_MS = 60_000;
const FAIL_TTL_MS = 15_000;

/** name -> {at, data, ok}；data = /api/provider/quota 响应。 */
const cache = new Map();

/** name -> Promise（后台刷新并发去重：同名多卡/多次重画共用一次在途 fetch）。 */
const refreshInFlight = new Map();

/**
 * SWR 查缓存（quota-swr 批 2026-12-14）：fresh = TTL 内（终态）；stale = 过期但
 * 有读数（先上屏旧读数，后台刷新回来原位替换——用户打开面板零等待）。
 * @param {string} name 存储 provider 名
 * @returns {{data: any, fresh: boolean}|null} 无缓存 = null
 */
function peekQuota(name) {
  const hit = cache.get(name);
  if (!hit) return null;
  const fresh = Date.now() - hit.at < (hit.ok ? TTL_MS : FAIL_TTL_MS);
  return { data: hit.data, fresh };
}

/**
 * 网络刷新（SWR 的 R）：并发去重后一击 POST，结果写缓存。失败（网络层/非 2xx）
 * 返回 null 且不写缓存——已有 stale 读数的卡片保持旧读数不闪没（安静纪律）。
 * @param {string} name 存储 provider 名
 * @returns {Promise<any|null>} 新读数；失败 = null
 */
function refreshQuota(name) {
  const existing = refreshInFlight.get(name);
  if (existing) return existing;
  const p = (async () => {
    try {
      // #5213：后台低优先级 + 超时（全局 ≤2 并发，不与用户操作抢连接）。
      const resp = await bgFetch('/api/provider/quota', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      }, { timeoutMs: 15_000 });
      if (!resp.ok) return null;
      const data = await resp.json();
      cache.set(name, { at: Date.now(), data, ok: !!data.ok });
      return data;
    } catch {
      return null;
    } finally {
      refreshInFlight.delete(name);
    }
  })();
  refreshInFlight.set(name, p);
  return p;
}

/**
 * 批量额度查询（#5213）：一次 POST 带上全部待查 provider 名，服务端批内去重 +
 * 单飞 + 缓存；旧引擎不支持批量体（400 Missing required field: name）时返回 null，
 * 调用方回落到逐名 leg（仍受后台闸 ≤2 并发约束）。
 * @param {string[]} names
 * @returns {Promise<Map<string, any>|null>}
 */
async function refreshQuotaBatch(names) {
  const list = Array.from(new Set((names || []).filter(Boolean)));
  if (list.length === 0) return new Map();
  try {
    const resp = await bgFetch('/api/provider/quota', {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ names: list }),
    }, { timeoutMs: 20_000 });
    if (!resp.ok) return null;
    const body = await resp.json().catch(() => null);
    if (!body || typeof body !== 'object' || !body.results || typeof body.results !== 'object') return null;
    const out = new Map();
    const at = Date.now();
    for (const name of list) {
      if (Object.prototype.hasOwnProperty.call(body.results, name)) {
        const data = body.results[name];
        cache.set(name, { at, data, ok: !!(data && data.ok) });
        out.set(name, data);
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** 窗口种类 → locale 键（后端 kinds 单源；未登记种类露原词面，漂移可见）。 */
const KIND_KEYS = {
  five_hour: 'provider.quota.kind.fiveHour',
  weekly: 'provider.quota.kind.weekly',
  monthly_tools: 'provider.quota.kind.monthlyTools',
  monthly_total: 'provider.quota.kind.monthlyTotal',
  monthly_code: 'provider.quota.kind.monthlyCode',
  budget: 'provider.quota.kind.budget',
};

function kindLabel(w) {
  // LiteLLM 平台多层预算窗（2026-12-14 UTSC 实测 3h/12h/24h 三层）：带 duration
  // 的预算窗直接以时长为标签（"3h"/"12h"/"24h"——窗的身份就是周期），无 duration
  // 的预算窗维持「预算」。其余种类走 locale 键单源；未登记种类露原词面，漂移可见。
  if (String(w?.kind) === 'budget' && w?.duration) return String(w.duration);
  const key = KIND_KEYS[String(w?.kind || w || '')];
  return key ? t(key) : String(w?.kind || w || '');
}

/**
 * resetAt = 毫秒时间戳（智谱/Kimi/MiniMax）或 ISO 串（LiteLLM）统一在此归一；
 * 无值 / 非法 = ''。今天内只显 HH:mm，跨天显 MM-DD HH:mm。
 */
function resetText(resetAt) {
  if (resetAt == null) return '';
  const d = typeof resetAt === 'number' ? new Date(resetAt) : new Date(String(resetAt));
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const two = (n) => String(n).padStart(2, '0');
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return sameDay ? hm : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`;
}

/** 用量三档语气（≥85 危、≥60 警；无百分比读数 = 无语气）。 */
function toneOf(pct) {
  if (typeof pct !== 'number') return '';
  if (pct >= 85) return 'danger';
  if (pct >= 60) return 'warn';
  return 'ok';
}

function windowCellHTML(w, money = false) {
  const pct = typeof w.usedPercent === 'number' ? Math.round(w.usedPercent) : null;
  const tone = toneOf(pct);
  const fill = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  // 卡面 = 窗口种类 + 百分比（用户令②2026-12-14：「只显示百分比，不用显示具体
  // 限了多少」）；used/limit 数值全部回 title 悬浮完整语义层。
  const detail = [];
  if (typeof w.used === 'number' && typeof w.limit === 'number') {
    // title 悬浮的 used 可读化：整数原样（554），小数两位（35.56）。
    const used = Number.isInteger(w.used) ? String(w.used) : w.used.toFixed(2);
    detail.push(`${used}/${w.limit}`);
  }
  const reset = resetText(w.resetAt);
  if (reset) detail.push(`${t('provider.quota.resetAt')}${reset}`);
  const title = detail.join(' · ');
  return `<span class="cfg-quota-cell"${tone ? ` data-tone="${tone}"` : ''}${title ? ` title="${escapeHtml(title)}"` : ''}>`
    + `<span class="cfg-quota-kind">${escapeHtml(kindLabel(w))}</span>`
    + (pct == null
      ? ''
      : `<span class="cfg-quota-bar"><span class="cfg-quota-fill" style="width:${fill}%"></span></span>`
        + `<span class="cfg-quota-pct">${pct}%</span>`)
    + `</span>`;
}

/**
 * 额度徽标 HTML（ unsupported / 失败 / 零窗口 = ''——安静纪律）。
 * 卡面 = 窗口（种类+条+百分比）+ 限额（limit 有数才显：限 4000 / 限 $100）；
 * used 数值 / 累计消费 / 预算周期全部只在 title 悬浮（完整语义层）——
 * 用户令（2026-12-14）：「百分比已经够用了，要的是细致的窗口限制」。
 * @param {any|null} data /api/provider/quota 响应
 * @returns {string}
 */
export function quotaChipHTML(data) {
  if (!data || !data.ok || !data.supported) return '';
  const q = data.quota || {};
  const money = String(q.family || '') === 'litellm'; // budget 窗 limit 的计价语义
  const cells = Array.isArray(q.windows) ? q.windows.map((w) => windowCellHTML(w, money)).join('') : '';
  if (!cells) return '';
  const extra = [];
  if (typeof q.totalSpend === 'number') extra.push(`${t('provider.quota.totalSpend')}$${q.totalSpend.toFixed(2)}`);
  if (q.budgetDuration) extra.push(`${t('provider.quota.budgetDuration')} ${q.budgetDuration}`);
  const title = extra.join(' · ');
  return `<span class="cfg-quota-chip"${title ? ` title="${escapeHtml(title)}"` : ''}>${cells}</span>`;
}

/**
 * 给一批 provider 卡片追加额度徽标（SWR、安静、重画安全，quota-swr 批 2026-12-14）：
 *  - 已注入 / 已在途的卡片跳过（data-quota-pending 哨兵）；
 *  - stale 先上屏：有过读数（哪怕过期）打开面板立即见旧读数，零等待；
 *  - 过期/无缓存才发后台刷新，回来**原位替换** chip（卡片仍在 DOM 才动）；
 *  - 刷新失败不拆已上屏的 stale（读数略旧好过闪没）；无 stale 且失败 = 零注入；
 *  - 宿主/列表/面板的选择与类型判定（llm 面专用）全部在调用方，本件零面板知识。
 * @param {HTMLElement[]} cards cfg-card 卡片元素数组（须带 data-provider）
 */
export async function decorateQuotaCards(cards) {
  if (!Array.isArray(cards) || cards.length === 0) return;
  const paint = (card, data) => {
    if (!card.isConnected) return;
    const html = quotaChipHTML(data);
    const meta = card.querySelector('.cfg-card-meta');
    if (html && meta) {
      const cur = card.querySelector('.cfg-quota-chip');
      if (cur) cur.outerHTML = html; // SWR：刷新读数原位替换
      else meta.insertAdjacentHTML('beforeend', html);
    }
  };
  const targets = [];
  for (const card of cards) {
    if (!(card instanceof HTMLElement)) continue;
    const name = card.dataset.provider || '';
    if (!name || card.dataset.quotaPending === '1') continue;
    card.dataset.quotaPending = '1';
    const peek = peekQuota(name);
    if (peek) paint(card, peek.data); // stale 也先上屏（零等待）
    if (peek?.fresh) {
      card.dataset.quotaPending = '';
      continue; // 终态：TTL 内，零打点
    }
    targets.push({ card, name });
  }
  if (targets.length === 0) return;
  // #5213：全部待查 provider 合成一次批量请求（单飞/去重/缓存都在服务端）；
  // 旧引擎 400 ⇒ 回落逐名 leg（仍走后台闸，≤2 并发）。
  const batch = await refreshQuotaBatch(targets.map((x) => x.name));
  const missing = [];
  if (batch) {
    for (const { card, name } of targets) {
      card.dataset.quotaPending = '';
      if (batch.has(name)) {
        const data = batch.get(name);
        if (data) paint(card, data);
      }
    }
  } else {
    for (const { card, name } of targets) missing.push({ card, name });
  }
  await Promise.all(missing.map(async ({ card, name }) => {
    const fresh = await refreshQuota(name);
    if (card.isConnected) card.dataset.quotaPending = '';
    if (!fresh) return; // 刷新失败：stale 保持原样 / 无 stale 则静默
    paint(card, fresh);
  }));
}
