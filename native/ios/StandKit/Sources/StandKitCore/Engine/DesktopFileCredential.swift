// B-6 桌面凭据装配面（macOS）：同机引擎 file-token。
// 桌面 App 与引擎同跑一台 Mac：token 来源两路——
//   ① env STANDKIT_GATEWAY_TOKEN（E2E/测试注入面，优先）；
//   ② 引擎数据根 auth.json 只读（引擎 GatewayClient.readToken 同源同形：circe
//     encode[String] 的 JSON 字符串主形态；对象 {token|value} 防御形态兜底，
//     与 B-5 device-matrix.sh 提取口径一致）。
// 值只经返回值进 EngineCredential.bearer（请求头出站瞬间）——本模块不打日志、
// 不落盘、不回显；两路皆空 = nil（App 显式降级离线模式，不猜）。
// 共存契约：对引擎数据根只读 auth.json 这一个文件，零写入。

#if os(macOS)
import Foundation

public enum DesktopFileCredential {
    /// 引擎数据根 auth.json 缺省地址（~/.stand/auth.json）。
    public static func defaultAuthURL(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        home.appendingPathComponent(".stand/auth.json")
    }

    /// token 读取：env 优先，缺席只读 auth.json；皆空 = nil（显式无凭据）。
    public static func token(environment: [String: String] = ProcessInfo.processInfo.environment,
                             authURL: URL? = nil) -> String? {
        if let raw = environment["STANDKIT_GATEWAY_TOKEN"]?
            .trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            return raw
        }
        // E2E/测试隔离面：置 1 = 不读引擎根 auth.json（纯无凭据形态，离线腿确定性）。
        if environment["STANDKIT_NO_FILE_CREDENTIAL"] == "1" { return nil }
        guard let data = try? Data(contentsOf: authURL ?? defaultAuthURL()) else { return nil }
        return parse(data)
    }

    /// auth.json 双形态解析（引擎写腿 = JSON 字符串；对象形态防御兜底）。
    static func parse(_ data: Data) -> String? {
        if let s = try? JSONDecoder().decode(String.self, from: data) {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { return t }
        }
        if let obj = try? JSONDecoder().decode([String: String].self, from: data) {
            let t = (obj["token"] ?? obj["value"])?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !t.isEmpty { return t }
        }
        return nil
    }
}
#endif
