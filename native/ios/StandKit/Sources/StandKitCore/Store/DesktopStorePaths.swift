// B-6 桌面数据自有根（macOS）：与引擎安装形态物理隔离（路线图 B-6 验收
// 「与引擎安装形态共存不冲突」的可查判据之一）。
//   · App 全部持久态（镜像库 / 附件缓存）落自有根，绝不写引擎数据根 ~/.stand；
//   · 引擎根只读 auth.json 一个文件（DesktopFileCredential）；
//   · App 零监听端口（纯客户端），引擎端口面不感知。
// STANDKIT_DESKTOP_HOME = E2E/测试隔离根注入面（缺席 = 真实用户根）。

#if os(macOS)
import Foundation

public enum DesktopStorePaths {
    /// 桌面 App bundle id（自有根目录名同源）。
    public static let bundleID = "space.mystand.desktop"

    /// env 隔离根（STANDKIT_DESKTOP_HOME；空白 = 缺席）。
    static func overrideRoot(_ environment: [String: String]) -> URL? {
        guard let raw = environment["STANDKIT_DESKTOP_HOME"]?
            .trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        return URL(fileURLWithPath: raw, isDirectory: true)
    }

    /// 桌面 App 自有数据根：env 注入形态 = 该目录本身；真实形态 =
    /// ~/Library/Application Support/space.mystand.desktop。
    public static func appSupportDirectory(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        home: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> URL {
        if let overridden = overrideRoot(environment) { return overridden }
        return home.appendingPathComponent("Library/Application Support/\(bundleID)", isDirectory: true)
    }

    /// 本地镜像库地址（自有根下 mirror.sqlite3）。
    public static func mirrorURL(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        home: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> URL {
        appSupportDirectory(environment: environment, home: home)
            .appendingPathComponent("mirror.sqlite3")
    }

    /// 附件缓存根：env 注入形态 = <隔离根>/Caches（不落真实 Caches）；
    /// 真实形态 = ~/Library/Caches/space.mystand.desktop。
    public static func cachesDirectory(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        home: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> URL {
        if overrideRoot(environment) != nil {
            return appSupportDirectory(environment: environment, home: home)
                .appendingPathComponent("Caches", isDirectory: true)
        }
        return home.appendingPathComponent("Library/Caches/\(bundleID)", isDirectory: true)
    }
}
#endif
