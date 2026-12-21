// 斜杠命令·插件候选过滤（slash-plugin-load 批 2026-12-21）
// 纯函数面：零依赖、可 node --test 直测。作者令：「`/` 给 bot 加载 bot 型插件，
// temp 加载非 bot 型插件（除去 canvas 型插件）」。
//
// 数据面 = GET /api/plugins/available?session=<sid> 的 `available[]`（每条
// name/description/version/type/kind/mounted/mountable；type=project|bot 与
// plugin.json "type" 同口径，kind=能力面 agent|canvas）。

/** kind 能力面是否含 canvas（canvas 文件查看器插件——两种会话都不进 `/` 候选）。 */
export function isCanvasKind(kind) {
  return Array.isArray(kind) && kind.includes('canvas');
}

/**
 * 插件对当前会话是否有资格出现在 `/` 候选里（按会话种类过滤）：
 *   - bot 会话（sessionKind === 'bot'）⇒ 只列 bot 型（type === 'bot'）且非 canvas；
 *   - 其余会话（temp / 标准会话）⇒ 只列非 bot 型且非 canvas；
 *   - canvas 型在两种会话都不出现。
 */
export function pluginEligibleForSession(entry, sessionKind) {
  if (!entry || typeof entry.name !== 'string' || !entry.name) return false;
  if (isCanvasKind(entry.kind)) return false;
  const isBotType = entry.type === 'bot';
  return sessionKind === 'bot' ? isBotType : !isBotType;
}

/**
 * 过滤 + 查询匹配（name/description 不区分大小写子串）+ 按名排序。
 * 返回候选行形状：{ name, desc, version, mounted, isPlugin: true }。
 */
export function filterPluginCandidates(entries, sessionKind, query) {
  const q = String(query || '').trim().toLowerCase();
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => pluginEligibleForSession(entry, sessionKind))
    .filter((entry) => {
      if (!q) return true;
      const name = String(entry.name || '').toLowerCase();
      const desc = String(entry.description || '').toLowerCase();
      return name.includes(q) || desc.includes(q);
    })
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    .map((entry) => ({
      name: String(entry.name || ''),
      desc: String(entry.description || ''),
      version: String(entry.version || ''),
      mounted: !!entry.mounted,
      isPlugin: true,
    }));
}

/**
 * POST /api/plugins/mount 回执解读（纯函数）：把引擎回执折叠成前端反馈三态。
 *   - mounted    ⇒ success（scope=bot 为「加入 Bot 插件」，scope=session 为会话挂载）；
 *   - already-loaded / already-mounted ⇒ already（幂等命中，可读提示）；
 *   - 其余（error 字段 / 非 200）⇒ error（原文透传，引擎给的是可读原因）。
 */
export function interpretMountReceipt(data, ok, httpStatus) {
  const status = data && typeof data.status === 'string' ? data.status : '';
  if (ok && (status === 'mounted' || status === 'already-loaded' || status === 'already-mounted')) {
    return {
      kind: status === 'mounted' ? 'success' : 'already',
      scope: data.scope === 'bot' ? 'bot' : 'session',
      plugin: typeof data.plugin === 'string' ? data.plugin : '',
      detail: typeof data.detail === 'string' ? data.detail : '',
    };
  }
  const reason =
    data && typeof data.error === 'string' && data.error.trim()
      ? data.error.trim()
      : ok
        ? 'unexpected mount response'
        : httpStatus
          ? `HTTP ${httpStatus}`
          : 'mount refused';
  return { kind: 'error', scope: '', plugin: '', detail: reason };
}
