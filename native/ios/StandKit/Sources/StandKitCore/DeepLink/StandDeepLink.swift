// stand:// 深链契约（B-4 系统能力）。scheme 注册见 StandKitApp Info.plist
// （CFBundleURLTypes，scheme = stand）。面（B-4）：
//   stand://session/<id>[?ask=<rid>]    开会话详情；ask= 聚焦该 askUser 卡
//                                        （通知点按腿、外部入口腿共用）
//   stand://compose?text=<urlencoded>   预填撰写（分享导入腿入口之一）
// 加宽纪律：未知 host / 必要参数缺失 = nil（调用方忽略），永不炸。

import Foundation

public enum StandDeepLink: Equatable, Sendable {
    /// 开会话详情；askId = 聚焦的 askUser 卡（可缺席）。
    case session(id: String, askId: String?)
    /// 预填撰写面（text 可空）。
    case compose(text: String)

    // MARK: 解析

    public static func parse(_ url: URL) -> StandDeepLink? {
        guard url.scheme?.lowercased() == "stand" else { return nil }
        // host 为空时（stand://session/... 某些构造器把首段落 path）回落取 path 首段。
        let pathParts = url.pathComponents.filter { $0 != "/" }
        let host = (url.host ?? pathParts.first)?.lowercased()
        let rest = url.host == nil ? Array(pathParts.dropFirst()) : pathParts
        let query = queryItems(url)
        switch host {
        case "session":
            guard let id = rest.first, !id.isEmpty else { return nil }
            let ask = query.first { $0.0.lowercased() == "ask" }?.1
            return .session(id: decode(id), askId: ask.map(decode))
        case "compose":
            let text = query.first { $0.0.lowercased() == "text" }?.1 ?? ""
            return .compose(text: decode(text))
        default:
            return nil
        }
    }

    // MARK: 构造（与 parse 往返；测试钉）

    public static func build(_ link: StandDeepLink) -> URL? {
        var comps = URLComponents()
        comps.scheme = "stand"
        switch link {
        case let .session(id, askId):
            comps.host = "session"
            comps.path = "/" + encodePath(id)
            if let askId, !askId.isEmpty {
                comps.queryItems = [URLQueryItem(name: "ask", value: askId)]
            }
        case let .compose(text):
            comps.host = "compose"
            if !text.isEmpty {
                comps.queryItems = [URLQueryItem(name: "text", value: text)]
            }
        }
        return comps.url
    }

    // MARK: 元素

    static func queryItems(_ url: URL) -> [(String, String)] {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return [] }
        return (comps.queryItems ?? []).map { ($0.name, $0.value ?? "") }
    }

    static func decode(_ raw: String) -> String {
        raw.removingPercentEncoding ?? raw
    }

    static func encodePath(_ raw: String) -> String {
        raw.addingPercentEncoding(withAllowedCharacters:
            CharacterSet(charactersIn:
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) ?? raw
    }
}
