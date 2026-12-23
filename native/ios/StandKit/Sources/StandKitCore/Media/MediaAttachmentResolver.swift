// 媒体附件解析器（B-3）：缓存未命中且在线时拉取——POST /api/nf-ticket（按引擎侧
// 路径签发短时票）→ 优先 GET /api/nf-obj/<cid>/<name>（内容寻址 + 服务端缩略腿 ?w=），
// cid 缺席回落 GET /api/nf-file?path=&ticket= → 落 AttachmentCache。
//
// 离线语义：resolve 先查磁盘（零网络）；网络腿失败 = 返回 nil（UI 占位如实降级），
// 缓存永不因网络失败被清。在飞去重：同 key 并发请求共享一个 Task。
//
// 凭据纪律：token 只在请求头出站瞬间出现（EngineConfig.credential）；票 token 是
// 短时值，不落盘、不打日志（仅进请求 URL 查询串出站）。

import Foundation

public final class MediaAttachmentResolver: @unchecked Sendable {
    public let api: any EngineAPI
    public let cache: AttachmentCache

    private let lock = NSRecursiveLock()
    private var inFlight: [String: Task<Data?, Never>] = [:]

    public init(api: any EngineAPI, cache: AttachmentCache) {
        self.api = api
        self.cache = cache
    }

    /// 解析一个附件：磁盘命中直读（离线可读）；未命中在线拉取（票签发 → cid 腿 /
    /// 票据腿）→ 落缓存 → 返回字节。失败 nil。
    /// - Parameters:
    ///   - enginePath: 引擎侧绝对路径（user 行 attachments[].path）。
    ///   - sessionId: 附件所在会话（票签发请求体要求）。
    ///   - width: 服务端缩略腿像素宽（位图列表缩略用；nil = 原图）。
    ///   - fileName: 元信息记录名（缓存 sidecar 用；可空）。
    @discardableResult
    public func resolve(enginePath: String, sessionId: String, width: Int? = nil,
                        fileName: String? = nil, kind: String = "file") async -> Data? {
        guard !enginePath.isEmpty else { return nil }
        // 键先按「未知 sha256」的路径哈希试磁盘（回落键）；命中即离线可读。
        let fallbackKey = AttachmentCache.key(sha256: nil, cid: nil, enginePath: enginePath)
        if let hit = cache.cachedData(forKey: fallbackKey) { return hit }

        // 在飞去重（按回落键；拿到票后若 sha256 键已在缓存也直接命中）。
        let task: Task<Data?, Never> = lock.withLock {
            if let existing = inFlight[fallbackKey] { return existing }
            let t = Task { [weak self] () -> Data? in
                return await self?.fetchAndStore(enginePath: enginePath, sessionId: sessionId,
                                                 width: width, fileName: fileName, kind: kind)
            }
            inFlight[fallbackKey] = t
            return t
        }
        let data = await task.value
        lock.withLock { inFlight.removeValue(forKey: fallbackKey) }
        return data
    }

    private func fetchAndStore(enginePath: String, sessionId: String, width: Int?,
                               fileName: String?, kind: String) async -> Data? {
        guard let ticket = (try? await api.mintMediaTickets(sessionId: sessionId, paths: [enginePath]))?
            .first(where: { $0.token.isEmpty == false })
        else { return nil }
        let data: Data?
        if let cid = ticket.cid, !cid.isEmpty {
            // 内容寻址腿（ETag/304 + 缩略 ?w=）。
            let name = fileName ?? (enginePath as NSString).lastPathComponent
            data = try? await api.fetchMediaObject(cid: cid, name: name, width: width)
        } else {
            // 票据腿回落（cid 缺席：大件/不可读）。
            data = try? await api.fetchMediaByTicket(path: enginePath, ticket: ticket.token)
        }
        guard let data, !data.isEmpty else { return nil }
        let key = AttachmentCache.key(sha256: ticket.sha256, cid: ticket.cid, enginePath: enginePath)
        try? cache.store(data, forKey: key, kind: kind, fileName: fileName)
        return data
    }
}
