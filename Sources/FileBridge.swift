import Foundation

/// 文件能力：应用私有目录（fs.*）与用户授权目录（ext.*，iOS 用安全作用域书签持久化）
final class FileBridge {

    private let fm = FileManager.default
    let privateRoot: URL
    private var active: [String: URL] = [:]

    private static let bookmarkKey = "wc_dir_bookmarks"

    init() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        privateRoot = docs.appendingPathComponent("WebCatX", isDirectory: true)
        try? FileManager.default.createDirectory(at: privateRoot, withIntermediateDirectories: true)
    }

    // MARK: - 结果封装

    private func ok(_ extra: [String: Any] = [:]) -> [String: Any] {
        var dict: [String: Any] = ["ok": true]
        for (k, v) in extra { dict[k] = v }
        return dict
    }

    private func fail(_ message: String) -> [String: Any] {
        return ["ok": false, "error": message]
    }

    // MARK: - 路径

    func privateURL(_ path: String) -> URL {
        let clean = path.isEmpty ? "" : path
        if clean.hasPrefix("/") { return URL(fileURLWithPath: clean) }
        return privateRoot.appendingPathComponent(clean)
    }

    func targetURL(_ target: String, _ path: String) -> URL? {
        let base: URL
        if target.isEmpty || target == "root" {
            base = privateRoot
        } else {
            guard let resolved = resolveHandle(target) else { return nil }
            base = resolved
        }
        if path.isEmpty || path == "." { return base }
        if path.hasPrefix("/") { return URL(fileURLWithPath: path) }
        return base.appendingPathComponent(path)
    }

    private func modified(_ path: String) -> Double {
        guard let attrs = try? fm.attributesOfItem(atPath: path),
              let date = attrs[.modificationDate] as? Date else { return 0 }
        return date.timeIntervalSince1970 * 1000.0
    }

    private func size(_ path: String) -> Int64 {
        guard let attrs = try? fm.attributesOfItem(atPath: path) else { return 0 }
        return (attrs[.size] as? NSNumber)?.int64Value ?? 0
    }

    private func isDirectory(_ path: String) -> Bool {
        var flag: ObjCBool = false
        let exists = fm.fileExists(atPath: path, isDirectory: &flag)
        return exists && flag.boolValue
    }

    // MARK: - 同步操作

    func mkdir(_ url: URL) -> [String: Any] {
        do {
            try fm.createDirectory(at: url, withIntermediateDirectories: true)
            return ok()
        } catch {
            return fail(error.localizedDescription)
        }
    }

    func exists(_ url: URL) -> [String: Any] {
        var flag: ObjCBool = false
        let e = fm.fileExists(atPath: url.path, isDirectory: &flag)
        return ok(["exists": e, "isDir": e && flag.boolValue])
    }

    func stat(_ url: URL) -> [String: Any] {
        guard fm.fileExists(atPath: url.path) else {
            return ok(["exists": false, "size": 0, "isDir": false, "modified": 0])
        }
        return ok(["exists": true,
                   "size": size(url.path),
                   "isDir": isDirectory(url.path),
                   "modified": modified(url.path)])
    }

    // MARK: - 异步操作

    func list(_ url: URL) -> [String: Any] {
        guard isDirectory(url.path) else { return fail("不是目录：" + url.path) }
        do {
            let names = try fm.contentsOfDirectory(atPath: url.path).sorted()
            var items: [[String: Any]] = []
            for name in names {
                if name == ".DS_Store" { continue }
                let full = url.appendingPathComponent(name)
                let dir = isDirectory(full.path)
                items.append([
                    "name": name,
                    "isDir": dir,
                    "size": dir ? 0 : size(full.path),
                    "modified": modified(full.path)
                ])
            }
            return ok(["items": items])
        } catch {
            return fail(error.localizedDescription)
        }
    }

    func readFile(_ url: URL, encoding: String) -> [String: Any] {
        guard let data = try? Data(contentsOf: url) else { return fail("读取失败：" + url.path) }
        if encoding.lowercased() == "base64" {
            return ok(["content": data.base64EncodedString(), "size": data.count])
        }
        let text = String(data: data, encoding: .utf8) ?? ""
        return ok(["content": text, "size": data.count])
    }

    func writeFile(_ url: URL, content: String, encoding: String) -> [String: Any] {
        let parent = url.deletingLastPathComponent()
        try? fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let data: Data
        if encoding.lowercased() == "base64" {
            guard let decoded = Data(base64Encoded: content) else { return fail("base64 内容无法解码") }
            data = decoded
        } else {
            data = Data(content.utf8)
        }
        do {
            try data.write(to: url, options: .atomic)
            return ok(["size": data.count])
        } catch {
            return fail(error.localizedDescription)
        }
    }

    func delete(_ url: URL) -> [String: Any] {
        do {
            try fm.removeItem(at: url)
            return ok()
        } catch {
            return fail(error.localizedDescription)
        }
    }

    func move(_ from: URL, _ to: URL) -> [String: Any] {
        try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
        do {
            try fm.moveItem(at: from, to: to)
            return ok()
        } catch {
            return fail(error.localizedDescription)
        }
    }

    func copy(_ from: URL, _ to: URL) -> [String: Any] {
        try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
        do {
            try fm.copyItem(at: from, to: to)
            return ok()
        } catch {
            return fail(error.localizedDescription)
        }
    }

    func readAsset(_ path: String) -> [String: Any] {
        guard let root = Bundle.main.url(forResource: "Web", withExtension: nil) else {
            return fail("项目资源未打包")
        }
        let url = root.appendingPathComponent(path)
        guard let data = try? Data(contentsOf: url) else { return fail("资源不存在：" + path) }
        return ok(["content": String(data: data, encoding: .utf8) ?? ""])
    }

    // MARK: - 授权目录

    private var bookmarks: [String: Data] {
        get {
            guard let dict = UserDefaults.standard.dictionary(forKey: FileBridge.bookmarkKey) else { return [:] }
            var result: [String: Data] = [:]
            for (k, v) in dict {
                if let data = v as? Data { result[k] = data }
            }
            return result
        }
        set { UserDefaults.standard.set(newValue, forKey: FileBridge.bookmarkKey) }
    }

    func adoptDirectory(_ url: URL) -> [String: Any] {
        let handle = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let scoped = url.startAccessingSecurityScopedResource()
        active[handle] = url

        var store = bookmarks
        if let data = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            store[handle] = data
            bookmarks = store
        }
        return ok(["handle": handle, "name": url.lastPathComponent, "scoped": scoped])
    }

    func resolveHandle(_ handle: String) -> URL? {
        if let url = active[handle] { return url }
        guard let data = bookmarks[handle] else { return nil }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data,
                                 options: [.withoutUI],
                                 relativeTo: nil,
                                 bookmarkDataIsStale: &stale) else { return nil }
        _ = url.startAccessingSecurityScopedResource()
        active[handle] = url
        return url
    }

    func revoke(_ handle: String) {
        if let url = active.removeValue(forKey: handle) {
            url.stopAccessingSecurityScopedResource()
        }
        var store = bookmarks
        store.removeValue(forKey: handle)
        bookmarks = store
    }
}
