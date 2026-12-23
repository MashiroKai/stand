// EngineAPI 的 URLSession 实现（B-0 只读面）。测试不触网：契约解码走桩实现，
// 请求形状由 EngineRequestFactory 测试钉住。

import Foundation

public struct URLSessionEngineAPI: EngineAPI {
    private let config: EngineConfig
    private let session: URLSession
    private let decoder: JSONDecoder

    public init(config: EngineConfig, session: URLSession = .shared) {
        self.config = config
        self.session = session
        self.decoder = JSONDecoder()
    }

    public init(baseURL: URL, credential: EngineCredential = .none) {
        self.init(config: EngineConfig(baseURL: baseURL, credential: credential))
    }

    public func sessionList() async throws -> SessionListPage {
        let req = try EngineRequestFactory.sessionList(config: config)
        return try await run(req)
    }

    public func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage {
        let req = try EngineRequestFactory.history(
            sessionId: sessionId, limit: limit, offset: offset, latest: latest, config: config)
        let (data, _) = try await runReturningData(req)
        let page: HistoryPage
        do {
            page = try decoder.decode(HistoryPage.self, from: data)
        } catch {
            throw EngineAPIError.decoding(String(describing: error))
        }
        // B-3 无损捕获：变体键保真的行原文随页返回（渲染面按行展开）。
        var typed = page
        typed.rawRows = HistoryWire.rawMessageRows(from: data)
        return typed
    }

    public func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket] {
        let req = try EngineRequestFactory.mediaTickets(sessionId: sessionId, paths: paths, config: config)
        let (_, data) = try await runReturningData(req)
        return try Self.parseMediaTickets(from: data)
    }

    public func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data {
        let req = try EngineRequestFactory.mediaObject(cid: cid, name: name, width: width, config: config)
        let (data, _) = try await runReturningData(req)
        return data
    }

    public func fetchMediaByTicket(path: String, ticket: String) async throws -> Data {
        let req = try EngineRequestFactory.mediaByTicket(path: path, ticket: ticket, config: config)
        let (data, _) = try await runReturningData(req)
        return data
    }

    // MARK: 面板数据面（B-9 ①）：EnginePanelAPI.swift 契约的 URLSession 实现

    public func markSessionRead(sessionId: String) async throws {
        let req = try EngineRequestFactory.sessionRead(sessionId: sessionId, config: config)
        _ = try await runReturningData(req)
    }

    public func friends() async throws -> FriendsPage {
        try await run(EngineRequestFactory.panelGet(path: "api/friends", config: config))
    }

    public func groupInvites() async throws -> GroupInvitesPage {
        try await run(EngineRequestFactory.panelGet(path: "api/groups/invites", config: config))
    }

    public func recordings() async throws -> RecordingsPage {
        try await run(EngineRequestFactory.panelGet(path: "api/recordings", config: config))
    }

    public func recordingEngines() async throws -> RecordingEnginesPage {
        try await run(EngineRequestFactory.panelGet(path: "api/recording-engines", config: config))
    }

    public func canvasFavorites() async throws -> CanvasFavoritesPage {
        try await run(EngineRequestFactory.panelGet(path: "api/canvas-favorites", config: config))
    }

    public func projects() async throws -> ProjectsPage {
        try await run(EngineRequestFactory.panelGet(path: "api/projects", config: config))
    }

    public func plugins() async throws -> PluginsPage {
        try await run(EngineRequestFactory.panelGet(path: "api/plugins", config: config))
    }

    public func usageAggregate(dim: String?, fromMs: Int64?, toMs: Int64?,
                               provider: String?, model: String?, agent: String?) async throws -> UsageAggregate {
        var query: [URLQueryItem] = []
        if let dim { query.append(URLQueryItem(name: "dim", value: dim)) }
        if let fromMs { query.append(URLQueryItem(name: "from", value: String(fromMs))) }
        if let toMs { query.append(URLQueryItem(name: "to", value: String(toMs))) }
        // B-12 ③ 维度筛选（HealthRoutes.scala:357-359 同域：空值 = 缺席）。
        if let provider, !provider.isEmpty { query.append(URLQueryItem(name: "provider", value: provider)) }
        if let model, !model.isEmpty { query.append(URLQueryItem(name: "model", value: model)) }
        if let agent, !agent.isEmpty { query.append(URLQueryItem(name: "agent", value: agent)) }
        return try await run(EngineRequestFactory.panelGet(
            path: "api/usage/aggregate", query: query, config: config))
    }

    // MARK: B-11 ①b 录音导入/直录 wire 面（协议要求全量实现；裸体腿走 runReturningData）

    public func uploadRecordingAudio(name: String, mime: String, data: Data) async throws -> UploadSingleResponse {
        try await run(EngineRequestFactory.uploadSingle(name: name, mime: mime, data: data, config: config))
    }

    public func importRecording(path: String, title: String?, projectId: String?,
                                sourceUrl: String?, engineId: String?,
                                hotwords: [String]?) async throws -> RecordingImportResponse {
        try await run(EngineRequestFactory.recordingsImport(
            path: path, title: title, projectId: projectId, sourceUrl: sourceUrl,
            engineId: engineId, hotwords: hotwords, config: config))
    }

    public func createCapture(sampleRate: Int, channels: Int, mimeType: String) async throws -> CaptureCreatedResponse {
        try await run(EngineRequestFactory.captureCreate(
            sampleRate: sampleRate, channels: channels, mimeType: mimeType, config: config))
    }

    public func putCaptureChunk(captureId: String, seq: Int, data: Data) async throws -> CaptureChunkAck {
        try await run(EngineRequestFactory.captureChunk(
            captureId: captureId, seq: seq, data: data, config: config))
    }

    public func finalizeCapture(captureId: String, title: String?) async throws -> CaptureFinalizeResponse {
        try await run(EngineRequestFactory.captureFinalize(
            captureId: captureId, title: title, config: config))
    }

    public func discardCapture(captureId: String) async throws {
        _ = try await runReturningData(EngineRequestFactory.captureDiscard(
            captureId: captureId, config: config))
    }

    public func deleteRecording(id: String) async throws {
        _ = try await runReturningData(EngineRequestFactory.recordingDelete(id: id, config: config))
    }

    public func retryRecording(id: String, engineId: String?) async throws -> RecordingImportResponse {
        try await run(EngineRequestFactory.recordingRetry(id: id, engineId: engineId, config: config))
    }

    public func renameRecording(id: String, title: String) async throws -> RecordingImportResponse {
        try await run(EngineRequestFactory.recordingRename(id: id, title: title, config: config))
    }

    // MARK: 内部

    /// nf-ticket 应答解析：{"tickets":{<path>:{t,exp,uses,size,cid,sha256,…}},"rejected":[…]}
    /// → [MediaTicket]（请求序保持；被拒/缺记录的路径不产出）。
    static func parseMediaTickets(from data: Data) throws -> [MediaTicket] {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tickets = obj["tickets"] as? [String: Any]
        else { throw EngineAPIError.decoding("nf-ticket response missing tickets object") }
        return tickets.compactMap { (path, recAny) in
            guard let rec = recAny as? [String: Any], let token = rec["t"] as? String else { return nil }
            return MediaTicket(
                path: path,
                token: token,
                expiresAtMs: Self.int64(rec["exp"]),
                uses: Self.int64(rec["uses"]).map(Int.init),
                size: Self.int64(rec["size"]),
                cid: rec["cid"] as? String,
                sha256: rec["sha256"] as? String)
        }
    }

    static func int64(_ any: Any?) -> Int64? {
        switch any {
        case let n as Int64: return n
        case let n as Int: return Int64(n)
        case let d as Double: return d == d.rounded() ? Int64(d) : nil
        default: return nil
        }
    }

    private func runReturningData(_ req: URLRequest) async throws -> (Data, Data) {
        let data: Data
        let status: Int
        do {
            let (d, resp) = try await session.data(for: req)
            data = d
            status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        } catch {
            throw EngineAPIError.transport(String(describing: error))
        }
        guard (200..<300).contains(status) else {
            throw EngineAPIError.httpStatus(status, body: data)
        }
        return (data, data)
    }

    private func run<T: Decodable>(_ req: URLRequest) async throws -> T {
        let (data, _) = try await runReturningData(req)
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw EngineAPIError.decoding(String(describing: error))
        }
    }
}
