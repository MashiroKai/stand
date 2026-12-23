// B-1 凭据与引擎地址的环境装配面：App 壳 / 模拟器 E2E 用环境变量注入，
// 值只经 EngineCredential 进入请求头出站瞬间（不打日志、不落盘）。
//
// 变量（皆可缺席）：
//   STANDKIT_ENGINE_URL    引擎自伺服基址；缺席 = 本机引擎 http://127.0.0.1:6138。
//   STANDKIT_GATEWAY_TOKEN GatewayAuth file-token（引擎数据根 auth.json 的值）；
//                          缺席 = EngineCredential.none（App 显式降级为离线模式）。
//
// console-ticket 兑换链（GET /?ticket=… → 会话 cookie）按引擎腿绑定语义只在
// 环回腿作数（GatewayAuth.localTicketOnLeg），跨机（模拟器→另一台引擎）不可用；
// B-1 的跨机在线腿 = file-token Bearer。in-app 兑换链等 App 与引擎同机形态
// （B-6 桌面）再接，避免落一段本拓扑测不到的代码。

import Foundation

public extension EngineConfig {
    /// 从环境装配（缺省面向本机引擎）；token 非空即走 Bearer。
    static func fromEnvironment(_ env: [String: String] = ProcessInfo.processInfo.environment) -> EngineConfig {
        var base = URL(string: "http://127.0.0.1:6138")!
        if let raw = env["STANDKIT_ENGINE_URL"], let url = URL(string: raw), url.scheme != nil {
            base = url
        }
        let token = env["STANDKIT_GATEWAY_TOKEN"].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        let credential: EngineCredential = token.isEmpty ? .none : .bearer(token)
        return EngineConfig(baseURL: base, credential: credential)
    }
}

public extension EngineConfig {
    /// 凭据是否已配置（App 壳据此给「未配置凭据」的显式降级态，不发无效请求）。
    var hasCredential: Bool {
        if case .bearer = credential { return true }
        return false
    }
}
