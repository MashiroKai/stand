import Foundation
import Capacitor

/**
 * Stand shell bridge (宿主桥) — iOS side.
 *
 * Same contract as the Android plugin (mobile/android/.../ShellBridgePlugin.java):
 * semantic names, plain JSON in/out, natively implementable on every shell
 * (design note 2026-12-18 约束10c):
 *
 *   info()                                   -> {appVersion, build, platform, kind}
 *   probe({url})                             -> {ok:true, health:{...}} | {ok:false, error}
 *                                               native GET <url>/api/health
 *   checkUpdate({server, version, platform}) -> {status, json:{...}} | {status:0, error}
 *                                               native POST <server>/api/update/client-check
 *                                               body {kind:"mobile-client", version, platform}
 *                                               (stage-1 ② contract; 403 = credential-required)
 *
 * 2026-12-20 02:5x 模拟器首编修复：原 `Result<Int, String>` 不合法（Swift 的 Failure 必须
 * conform `Error`，`.success` 也只能带一个值）⇒ 换成自带的两态枚举 [[FetchOutcome]]；
 * `call.resolve` 一律回主线程。
 */
@objc(ShellBridgePlugin)
public class ShellBridgePlugin: CAPPlugin {

    private static let kind = "mobile-client"
    private static let timeout: TimeInterval = 4

    /// 原生请求结局：`(status, body)` 或可读错误串。
    private enum FetchOutcome {
        case success(status: Int, body: String)
        case failure(String)
    }

    @objc func info(_ call: CAPPluginCall) {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        call.resolve([
            "appVersion": version,
            "build": build,
            "platform": "ios",
            "kind": Self.kind
        ])
    }

    @objc func probe(_ call: CAPPluginCall) {
        guard let base = call.getString("url"), !base.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve(["ok": false, "error": "url is empty"])
            return
        }
        let trimmed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed.hasSuffix("/") ? String(dropLastSlash(trimmed)) + "/api/health" : trimmed + "/api/health") else {
            call.resolve(["ok": false, "error": "bad url"])
            return
        }
        var req = URLRequest(url: url, timeoutInterval: Self.timeout)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        Self.fetch(req) { outcome in
            DispatchQueue.main.async {
                switch outcome {
                case .failure(let err):
                    call.resolve(["ok": false, "error": err])
                case .success(let status, let body):
                    if (200..<300).contains(status),
                       let data = body.data(using: .utf8),
                       let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        call.resolve(["ok": true, "health": json])
                    } else {
                        let detail = body.isEmpty ? "" : ": \(body.prefix(160))"
                        call.resolve(["ok": false, "error": "HTTP \(status)\(detail)"])
                    }
                }
            }
        }
    }

    @objc func checkUpdate(_ call: CAPPluginCall) {
        guard let server = call.getString("server"), !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve(["status": 0, "error": "server is empty"])
            return
        }
        let platform = call.getString("platform") ?? "ios"
        let version = call.getString("version") ?? ""
        let trimmed = server.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed.hasSuffix("/") ? String(dropLastSlash(trimmed)) + "/api/update/client-check" : trimmed + "/api/update/client-check") else {
            call.resolve(["status": 0, "error": "bad server url"])
            return
        }
        var req = URLRequest(url: url, timeoutInterval: Self.timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = ["kind": Self.kind, "version": version, "platform": platform]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        Self.fetch(req) { outcome in
            DispatchQueue.main.async {
                switch outcome {
                case .failure(let err):
                    call.resolve(["status": 0, "error": err])
                case .success(let status, let body):
                    var out: [String: Any] = ["status": status]
                    if let data = body.data(using: .utf8),
                       let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        out["json"] = json
                    } else {
                        out["raw"] = String(body.prefix(160))
                    }
                    call.resolve(out)
                }
            }
        }
    }

    // MARK: - helpers

    private func dropLastSlash(_ s: String) -> Substring {
        s.dropLast()
    }

    private static func fetch(_ req: URLRequest, completion: @escaping (FetchOutcome) -> Void) {
        let task = URLSession.shared.dataTask(with: req) { data, response, error in
            if let error = error {
                completion(.failure(error.localizedDescription))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let body = String(data: data ?? Data(), encoding: .utf8) ?? ""
            completion(.success(status: status, body: body))
        }
        task.resume()
    }
}
