// groupMentionTargets.js — 群 @ 候选集合并纯函数（群资料单面板批 2026-12-20，FIX-1）。
//
// 群窗 @ 候选 = **本群** active Bot：名册腿（服务端权威 owner/bot 对）优先，本机
// Bot 快照补位；按 `String(botId)` 去重（名册优先 ⇒ 同 id 双腿只留名册形状）。
// 零依赖纯函数：node:test 直测 + messages.js 唯一消费，禁第二份合并逻辑。

/**
 * 合并名册 Bot 与本机 Bot 快照为群 @ 候选集。
 * @param {Array<any>} rosterBots 群 Bot 名册行（`{botId, displayName, ownerUserId, ...}`）。
 * @param {Array<any>} localBots 本机 mention 快照项（`{kind:'bot', id, name, ...}`）。
 * @returns {Array<{kind:'bot', id:string, name:string, ownerUserId:string, raw:any, fromRoster:boolean, avatarUrl?:any, avatar?:any}>}
 */
export function mergeGroupMentionTargets(rosterBots, localBots) {
  /** @type {Array<{kind:'bot', id:string, name:string, ownerUserId:string, raw:any, fromRoster:boolean, avatarUrl?:any, avatar?:any}>} */
  const out = [];
  const seen = new Set();
  for (const b of Array.isArray(rosterBots) ? rosterBots : []) {
    if (!b || !b.botId || !b.displayName) continue; // 缺名/缺 id：无法 @，跳过
    const id = String(b.botId);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      kind: 'bot',
      id,
      name: String(b.displayName),
      ownerUserId: String(b.ownerUserId || ''),
      raw: b,
      fromRoster: true,
    });
  }
  for (const tgt of Array.isArray(localBots) ? localBots : []) {
    if (!tgt || tgt.kind !== 'bot' || !tgt.id) continue;
    const id = String(tgt.id);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      kind: 'bot',
      id,
      name: String(tgt.name || ''),
      ownerUserId: '',
      raw: tgt.raw,
      avatarUrl: tgt.avatarUrl,
      avatar: tgt.avatar,
      fromRoster: false,
    });
  }
  return out;
}
