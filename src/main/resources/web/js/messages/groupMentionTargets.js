// groupMentionTargets.js — 群 @ 候选集合并纯函数（群资料单面板批 2026-12-20，FIX-1；
// 本批 #5883 作者令 2026-12-22 重写候选域：「没有限定在群内有的 bot 的范围 而且也要
// 能@群友」）。
//
// 群窗 @ 候选 = **只**来自当前群的两份真实名册，全局清单零兜底：
//   ① 群 Bot 名册腿（服务端权威 owner/bot 对，`cachedGroupBotRoster` 缓存的 bots）；
//   ② 群成员腿（`GET /api/groups/{id}/members` 归一 cells：userId/name/avatarUrl，
//      messages.js hydrateGroupSenderNames 开窗刷新的同一份快照）。
// 改前本机 Bot 快照（`getMentionTargetsSnapshot()` 的 bot 腿）曾作第二兜底腿 —— 正是
// 作者实拍里「小红书/Auto/Bob/Lean 等全局 Bot 混进群 @ 弹层」的根因，本批整腿删除。
// 零依赖纯函数：node:test 直测 + messages.js 唯一消费，禁第二份合并逻辑。

/**
 * 合并群 Bot 名册与群成员名单为群 @ 候选集。
 * @param {Array<any>} rosterBots 群 Bot 名册行（`{botId, displayName, ownerUserId, ...}`）。
 * @param {Array<any>} memberCells 群成员 cells（`{userId, name, avatarUrl?}`）。
 * @returns {Array<
 *   {kind:'bot', id:string, name:string, ownerUserId:string, raw:any, fromRoster:true} |
 *   {kind:'friend', id:string, name:string, avatarUrl?:string, raw:any, fromRoster:false}
 * >}
 */
export function mergeGroupMentionTargets(rosterBots, memberCells) {
  /** @type {Array<any>} */
  const out = [];
  const seen = new Set();
  for (const b of Array.isArray(rosterBots) ? rosterBots : []) {
    if (!b || !b.botId || !b.displayName) continue; // 缺名/缺 id：无法 @，跳过
    const id = String(b.botId);
    if (seen.has('bot\u0000' + id)) continue;
    seen.add('bot\u0000' + id);
    out.push({
      kind: 'bot',
      id,
      name: String(b.displayName),
      ownerUserId: String(b.ownerUserId || ''),
      raw: b,
      fromRoster: true,
    });
  }
  for (const m of Array.isArray(memberCells) ? memberCells : []) {
    const uid = m && m.userId != null ? String(m.userId).trim() : '';
    const name = m && typeof m.name === 'string' ? m.name.trim() : '';
    if (!uid || !name) continue; // 缺 id/缺名：不进候选（@ 了也无法落名册）
    if (seen.has('friend\u0000' + uid)) continue;
    seen.add('friend\u0000' + uid);
    out.push({
      kind: 'friend',
      id: uid,
      name,
      avatarUrl: typeof m.avatarUrl === 'string' && m.avatarUrl ? m.avatarUrl : undefined,
      raw: m,
      fromRoster: false,
    });
  }
  return out;
}
