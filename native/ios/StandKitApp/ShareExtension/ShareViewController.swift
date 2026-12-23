// 分享扩展主类（B-4 分享扩展面）：收输入项的文本/URL → SharedInbox（App Group）
// → completeRequest。无 UI 直通形态；3s 超时兜底（provider 加载挂起时不悬挂）。

import UIKit
import UniformTypeIdentifiers
import StandKitCore

@objc(ShareViewController)
final class ShareViewController: UIViewController {

    private let inbox = SharedInbox()
    private var pending = 0
    private var receivedAny = false
    private var completed = false
    private let lock = NSLock()

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        let textProviders = providers.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
        }
        let urlProviders = providers.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.url.identifier)
        }
        if textProviders.isEmpty && urlProviders.isEmpty {
            finish()
            return
        }
        let handlers = textProviders.count + urlProviders.count
        lock.lock()
        pending = handlers
        lock.unlock()
        for p in textProviders {
            p.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { [weak self] raw, _ in
                self?.collect(text: raw as? String)
            }
        }
        for p in urlProviders where !p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            p.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { [weak self] raw, _ in
                let text: String?
                switch raw {
                case let url as URL: text = url.absoluteString
                case let str as String: text = str
                default: text = nil
                }
                self?.collect(text: text, name: "链接")
            }
        }
        // 超时兜底：3s 内没收齐 = 按已收到的落箱收口。
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            self?.finish()
        }
    }

    private func collect(text: String?, name: String = "分享") {
        guard let text, !text.isEmpty else {
            settle()
            return
        }
        inbox.add(name: name, text: text)
        lock.lock()
        receivedAny = true
        lock.unlock()
        settle()
    }

    private func settle() {
        let remaining = lock.withLock { () -> Int in
            pending -= 1
            return pending
        }
        if remaining <= 0 {
            finish()
        }
    }

    private func finish() {
        let should = lock.withLock { () -> Bool in
            if completed { return false }
            completed = true
            return true
        }
        guard should else { return }
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
}

private extension NSLock {
    func withLock<T>(_ body: () -> T) -> T {
        lock()
        defer { unlock() }
        return body()
    }
}
