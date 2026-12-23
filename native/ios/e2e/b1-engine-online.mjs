// B-1 在线对接 E2E（自足）：真连本机引擎，钉「无凭据降级 / 真凭据在线 / history
// 真分页 / 沙盒发送 / console-ticket 链」五腿。**只读为主**；唯一写腿走自建临时
// 会话并在结束时删除（沙盒纪律）。
//
// 凭据纪律：STANDKIT_GATEWAY_TOKEN 由调用方从引擎数据根 auth.json 注入（环境变量）；
// 本脚本零打印、零落盘、零上报该值；日志/证据只出现「已配置/未配置」布尔。
//
// 用法：
//   STANDKIT_ENGINE_URL=http://127.0.0.1:6138 STANDKIT_GATEWAY_TOKEN=… \
//     node native/ios/e2e/b1-engine-online.mjs --out <evidenceDir>
//
// 退出码：全部腿过 = 0；任一腿败 = 1（证据 JSON 照写）。

import fs from 'node:fs';
import path from 'node:path';

const argOut = (() => {
  const i = process.argv.indexOf('--out');
  return i > 0 ? process.argv[i + 1] : 'evidence';
})();
const BASE = (process.env.STANDKIT_ENGINE_URL || 'http://127.0.0.1:6138').replace(/\/$/, '');
const TOKEN = process.env.STANDKIT_GATEWAY_TOKEN || '';
const hasCred = TOKEN.length > 0;

const results = [];
const leg = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  return pass;
};

function authHeaders(withCred) {
  const h = { Accept: 'application/json' };
  if (withCred) h.Authorization = `Bearer ${TOKEN}`;
  return h;
}

async function get(pathname, withCred, query) {
  const url = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: authHeaders(withCred) });
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON 也算读数 */ }
  return { status: res.status, body };
}

async function post(pathname, withCred, payload) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { ...authHeaders(withCred), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  let body = null;
  try { body = await res.json(); } catch { /* keep null */ }
  return { status: res.status, body };
}

const SESSION_DTO_KEYS = ['id', 'name', 'createdAt', 'updatedAt', 'hasUnread'];

async function main() {
  // ── 腿 0：无凭据 → 引擎必须拒（离线降级路径的服务端事实）。
  {
    const r = await get('/api/sessions', false);
    leg('L0 no-credential rejected', r.status === 403, { status: r.status });
  }

  // ── 腿 1：file-token Bearer → 会话列表（wire 形核对；只记键名/计数，不记内容）。
  let sessions = [];
  {
    const r = await get('/api/sessions', true);
    const okShape = r.status === 200
      && r.body && Array.isArray(r.body.sessions)
      && typeof r.body.activeId === 'string' || r.body?.activeId === null;
    sessions = r.body?.sessions || [];
    const keySets = sessions.slice(0, 3).map((s) => Object.keys(s).sort().join(','));
    leg('L1 session list via file-token Bearer', okShape, {
      status: r.status, count: sessions.length,
      activeIdType: r.body ? typeof r.body.activeId : 'n/a',
      sampleKeySets: keySets,
      dtoRequiredKeysPresent: sessions.every((s) => SESSION_DTO_KEYS.every((k) => k in s)),
    });
  }

  // ── 腿 2：history 真分页——挑消息最多的会话（走 lastMessageAt/updatedAt 不行，
  // 引擎不暴露条数；改用逐个 latest=true&limit=5 探测 total，取 total 最大者）。
  let target = null;
  {
    let best = null;
    for (const s of sessions.slice(0, 12)) {
      const r = await get(`/api/sessions/${encodeURIComponent(s.id)}/history`, true, { latest: 'true', limit: 5 });
      if (r.status !== 200 || !r.body) continue;
      const t = r.body.total ?? 0;
      if (!best || t > best.total) best = { id: s.id, total: t, sample: r.body };
      if (best.total >= 200) break; // 够长即停，别扫全列表
    }
    if (best && best.total >= 5) {
      target = best;
      const p = best.sample;
      const mathOk = p.offset === Math.max(0, p.total - 5)
        && p.hasMore === false
        && p.latestApplied === true
        && Array.isArray(p.messages) && p.messages.length <= 5
        && p.messages.length + p.offset === p.total;
      leg('L2a history latest=true window math', mathOk, {
        sessionId: best.id, total: best.total, offset: p.offset,
        returned: Array.isArray(p.messages) ? p.messages.length : null,
        keys: Object.keys(p).sort(),
      });
    } else {
      leg('L2a history latest=true window math', false, { reason: 'no session with total>=5 found', scanned: sessions.length });
    }
  }

  // ── 腿 2b：正向分页腿（limit/offset）跨页拼接 == 引擎 total（数学核对）。
  if (target) {
    const pageSize = 5;
    const p0 = await get(`/api/sessions/${encodeURIComponent(target.id)}/history`, true, { limit: pageSize, offset: 0 });
    const p1 = await get(`/api/sessions/${encodeURIComponent(target.id)}/history`, true, { limit: pageSize, offset: pageSize });
    const n0 = p0.body.messages?.length ?? 0;
    const n1 = p1.body.messages?.length ?? 0;
    const ok = p0.status === 200 && p1.status === 200
      && p0.body.offset === 0
      && p0.body.hasMore === (0 + n0 < target.total)
      && p1.body.offset === pageSize;
    leg('L2b forward paging limit/offset', ok && n0 === pageSize && n1 > 0, {
      total: target.total, page0: { offset: p0.body.offset, n: n0, hasMore: p0.body.hasMore },
      page1: { offset: p1.body.offset, n: n1, hasMore: p1.body.hasMore },
      hasMoreMath: p0.body.hasMore === (0 + n0 < target.total),
    });
  }

  // ── 腿 3：沙盒发送腿——自建临时会话 → headless turn → 历史断言 → 删除。
  {
    const name = `B1-E2E 沙盒 ${new Date().toISOString().slice(0, 19)}`;
    const created = await post('/api/sessions', true, { name, sessionKind: 'temp' });
    const sid = created.body?.id;
    if (created.status === 200 && sid) {
      const turn = await post(`/api/sessions/${encodeURIComponent(sid)}/turn`, true,
        { content: 'B1-E2E 探针：请只回复四个字符 OKOK，不要做任何其他事。', timeoutSec: 300 });
      const hist = await get(`/api/sessions/${encodeURIComponent(sid)}/history`, true, { latest: 'true', limit: 20 });
      const types = (hist.body?.messages || []).map((m) => m.type);
      const userRow = (hist.body?.messages || []).some((m) => m.type === 'user' && (m.text || '').includes('B1-E2E'));
      const aiRow = types.includes('ai') || types.includes('assistant');
      const del = await fetch(`${BASE}/api/sessions/${encodeURIComponent(sid)}`, {
        method: 'DELETE', headers: authHeaders(true),
      });
      leg('L3 sandbox send leg (temp session)', userRow && aiRow && del.status >= 200 && del.status < 300, {
        createStatus: created.status, turnStatus: turn.status,
        historyStatus: hist.status, historyTypes: types.slice(0, 6),
        userRowPresent: userRow, aiRowPresent: aiRow,
        cleanupStatus: del.status,
      });
    } else {
      leg('L3 sandbox send leg (temp session)', false, { createStatus: created.status });
    }
  }

  // ── 腿 4：console-ticket 链证明——AuthAdmin 面（BearerFileOnly）签发一次性票。
  // 值绝不打印/落盘；只记「拿到了 + 有效期」。
  {
    const r = await post('/api/auth/console-ticket', true, {});
    const got = r.status === 200 && typeof r.body?.ticket === 'string' && r.body.ticket.length > 0;
    leg('L4 console-ticket mint chain', got, {
      status: r.status, ticketIssued: got, expiresInSec: r.body?.expiresInSec ?? null,
      ticketNeverLogged: true,
    });
  }

  const allPass = results.every((r) => r.pass);
  const summary = {
    when: new Date().toISOString(),
    engine: BASE,
    credentialConfigured: hasCred,
    legs: results,
    allPass,
  };
  const outDir = path.resolve(argOut);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'b1-engine-online.json'), JSON.stringify(summary, null, 2));
  console.log(`\nALL ${allPass ? 'PASS' : 'FAIL'}  (${results.filter((r) => r.pass).length}/${results.length})  evidence: ${path.join(outDir, 'b1-engine-online.json')}`);
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error('E2E crashed:', e && e.message);
  process.exit(1);
});
