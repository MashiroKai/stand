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
        return try await run(req)
    }

    // MARK: 内部

    private func run<T: Decodable>(_ req: URLRequest) async throws -> T {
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
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw EngineAPIError.decoding(String(describing: error))
        }
    }
}
