import Foundation
import UIKit
import WebKit
import Network

/// CatNative（webcat）iOS 实现：同步方法走 window.prompt，异步方法走 postMessage + Promise
final class Bridge: NSObject {

    static let syncPrefix = "__WC_SYNC__"

    weak var webView: WKWebView?
    var presentPicker: (() -> Void)?

    let files = FileBridge()

    private var pickCompletion: (([String: Any]) -> Void)?
    private var networkConnected = true
    private var networkType = "unknown"
    private let monitor = NWPathMonitor()
    private let storeKey = "wc_local_storage"

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self = self else { return }
            self.networkConnected = (path.status == .satisfied)
            if path.usesInterfaceType(.wifi) {
                self.networkType = "wifi"
            } else if path.usesInterfaceType(.cellular) {
                self.networkType = "cellular"
            } else if path.usesInterfaceType(.wiredEthernet) {
                self.networkType = "ethernet"
            } else {
                self.networkType = path.status == .satisfied ? "other" : "none"
            }
        }
        monitor.start(queue: DispatchQueue(label: "wc.network"))
    }

    // MARK: - 注入脚本

    static let shim = """
    (function () {
      if (window.webcat && window.webcat.__ios) { return; }
      var seq = 0;
      var pending = {};
      var SYNC = {
        'fs.mkdir': 1, 'fs.exists': 1, 'fs.stat': 1, 'fs.openFile': 1,
        'ext.isFullAccess': 1, 'ext.requestFullAccess': 1, 'ext.revoke': 1,
        'ext.mkdir': 1, 'ext.exists': 1, 'ext.stat': 1, 'ext.openFile': 1,
        'sys.info': 1, 'sys.network': 1,
        'screen.height': 1, 'screen.width': 1, 'screen.density': 1,
        'ui.toast': 1, 'clipboard.set': 1, 'clipboard.get': 1,
        'browser.open': 1, 'screen.keepOn': 1, 'app.version': 1,
        'store.localGet': 1, 'store.localSet': 1, 'store.localRemove': 1,
        'store.localClear': 1, 'store.localKeys': 1,
        'socket.status': 1, 'socket.broadcast': 1, 'socket.send': 1
      };
      window.__wcDone = function (id, ok, value) {
        var p = pending[id];
        if (!p) { return; }
        delete pending[id];
        if (ok) { p.resolve(value); }
        else { p.reject(new Error((value && value.error) || 'native error')); }
      };
      function syncCall(ns, m, args) {
        try {
          var raw = window.prompt('__WC_SYNC__' + JSON.stringify({ ns: ns, m: m, a: args || [] }));
          if (typeof raw !== 'string' || raw.length === 0) { return { ok: false, error: 'bridge unavailable' }; }
          return JSON.parse(raw);
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e) };
        }
      }
      function asyncCall(ns, m, args) {
        return new Promise(function (resolve, reject) {
          var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.wc;
          if (!h) { reject(new Error('bridge unavailable')); return; }
          var id = 'c' + (++seq);
          pending[id] = { resolve: resolve, reject: reject };
          try { h.postMessage({ id: id, ns: ns, m: m, a: args || [] }); }
          catch (e) { delete pending[id]; reject(e); }
        });
      }
      function invoke(ns, m, args) {
        if (SYNC[ns + '.' + m]) { return syncCall(ns, m, args); }
        return asyncCall(ns, m, args);
      }
      var NAMES = ['fs', 'ext', 'sys', 'ui', 'clipboard', 'browser', 'screen', 'service', 'socket',
        'network', 'app', 'page', 'media', 'camera', 'audio', 'tts', 'record', 'scan', 'share',
        'permission', 'phone', 'qq', 'contacts', 'location', 'download', 'statusBar', 'flash',
        'volume', 'brightness', 'biometric', 'image', 'sensor', 'notify', 'float', 'mediaSession',
        'shizuku', 'accessibility', 'store'];
      var webcat = { __ios: true };
      NAMES.forEach(function (ns) {
        var obj = {};
        Object.keys(SYNC).forEach(function (key) {
          var parts = key.split('.');
          if (parts[0] !== ns) { return; }
          var name = parts[1];
          obj[name] = function () { return invoke(ns, name, Array.prototype.slice.call(arguments)); };
        });
        if (typeof Proxy === 'function') {
          obj = new Proxy(obj, {
            get: function (target, prop) {
              if (typeof prop !== 'string') { return target[prop]; }
              if (target[prop]) { return target[prop]; }
              return function () { return invoke(ns, prop, Array.prototype.slice.call(arguments)); };
            }
          });
        }
        webcat[ns] = obj;
      });
      function fakeStorage() {
        var api = {
          getItem: function (k) {
            var r = invoke('store', 'localGet', [String(k)]);
            return (r && r.ok && typeof r.value === 'string') ? r.value : null;
          },
          setItem: function (k, v) { invoke('store', 'localSet', [String(k), String(v)]); },
          removeItem: function (k) { invoke('store', 'localRemove', [String(k)]); },
          clear: function () { invoke('store', 'localClear', []); },
          key: function (i) {
            var r = invoke('store', 'localKeys', []);
            var keys = (r && r.ok && r.keys) ? r.keys : [];
            return keys[i] || null;
          }
        };
        Object.defineProperty(api, 'length', {
          get: function () {
            var r = invoke('store', 'localKeys', []);
            var keys = (r && r.ok && r.keys) ? r.keys : [];
            return keys.length;
          }
        });
        return api;
      }
      try {
        var storage = fakeStorage();
        Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return storage; } });
      } catch (e) { }
      window.webcat = webcat;
    })();
    """

    // MARK: - 同步通道

    func handleSyncJSON(_ body: String) -> String {
        guard let data = body.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let ns = obj["ns"] as? String,
              let method = obj["m"] as? String else {
            return jsonString(["ok": false, "error": "bad request"])
        }
        let args = obj["a"] as? [Any] ?? []
        return jsonString(handleSync(ns: ns, method: method, args: args))
    }

    private func handleSync(ns: String, method: String, args: [Any]) -> [String: Any] {
        let key = ns + "." + method
        switch key {
        case "fs.mkdir":
            return files.mkdir(files.privateURL(str(args, 0)))
        case "fs.exists":
            return files.exists(files.privateURL(str(args, 0)))
        case "fs.stat":
            return files.stat(files.privateURL(str(args, 0)))
        case "fs.openFile":
            Preview.shared.show(files.privateURL(str(args, 0)))
            return ["ok": true]
        case "ext.mkdir":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return fail("目录未授权") }
            return files.mkdir(url)
        case "ext.exists":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return fail("目录未授权") }
            return files.exists(url)
        case "ext.stat":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return fail("目录未授权") }
            return files.stat(url)
        case "ext.openFile":
            if let url = files.targetURL(str(args, 0), str(args, 1)) {
                Preview.shared.show(url)
                return ["ok": true]
            }
            return fail("目录未授权")
        case "ext.isFullAccess":
            return ["ok": true, "granted": false]
        case "ext.requestFullAccess":
            return ["ok": true]
        case "ext.revoke":
            files.revoke(str(args, 0))
            return ["ok": true]
        case "sys.info":
            let version = UIDevice.current.systemVersion
            let model = UIDevice.current.model
            let appVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.0"
            return ["ok": true, "brand": "Apple", "model": model, "system": "iOS",
                    "sdk": version, "version": version, "appVersion": appVersion]
        case "sys.network":
            return ["ok": true, "connected": networkConnected, "type": networkType,
                    "wifi": networkType == "wifi"]
        case "screen.height":
            return ["ok": true, "value": Double(UIScreen.main.nativeBounds.height)]
        case "screen.width":
            return ["ok": true, "value": Double(UIScreen.main.nativeBounds.width)]
        case "screen.density":
            return ["ok": true, "value": Double(UIScreen.main.scale)]
        case "ui.toast":
            showToast(str(args, 0))
            return ["ok": true]
        case "clipboard.set":
            UIPasteboard.general.string = str(args, 0)
            return ["ok": true]
        case "clipboard.get":
            return ["ok": true, "text": UIPasteboard.general.string ?? ""]
        case "browser.open":
            if let url = URL(string: str(args, 0)) {
                DispatchQueue.main.async { UIApplication.shared.open(url, options: [:], completionHandler: nil) }
            }
            return ["ok": true]
        case "screen.keepOn":
            let on = bool(args, 0)
            DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on }
            return ["ok": true]
        case "app.version":
            let appVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.0"
            return ["ok": true, "version": appVersion]
        case "socket.status":
            return LanServer.shared.status()
        case "socket.broadcast":
            return ["ok": true, "sent": LanServer.shared.broadcast(str(args, 0))]
        case "socket.send":
            return ["ok": LanServer.shared.send(str(args, 0), str(args, 1))]
        case "store.localGet":
            if let v = localStore[str(args, 0)] { return ["ok": true, "value": v] }
            return ["ok": true]
        case "store.localSet":
            var store = localStore
            store[str(args, 0)] = str(args, 1)
            localStore = store
            return ["ok": true]
        case "store.localRemove":
            var store = localStore
            store.removeValue(forKey: str(args, 0))
            localStore = store
            return ["ok": true]
        case "store.localClear":
            localStore = [:]
            return ["ok": true]
        case "store.localKeys":
            return ["ok": true, "keys": Array(localStore.keys)]
        default:
            return fail("iOS 版暂不支持 " + key)
        }
    }

    // MARK: - 异步通道

    func handleMessage(_ body: Any) {
        guard let obj = body as? [String: Any],
              let id = obj["id"] as? String,
              let ns = obj["ns"] as? String,
              let method = obj["m"] as? String else { return }
        let args = obj["a"] as? [Any] ?? []
        let key = ns + "." + method

        switch key {
        case "fs.readFile", "fs.readAsset":
            let path = str(args, 0)
            let encoding = str(args, 1)
            worker { [self] in
                if key == "fs.readAsset" {
                    reply(id, files.readAsset(path))
                } else {
                    reply(id, files.readFile(files.privateURL(path), encoding: encoding))
                }
            }
        case "fs.writeFile":
            let path = str(args, 0), content = stringContent(args, 1), encoding = str(args, 2)
            worker { [self] in reply(id, files.writeFile(files.privateURL(path), content: content, encoding: encoding)) }
        case "fs.list":
            let path = str(args, 0)
            worker { [self] in reply(id, files.list(files.privateURL(path))) }
        case "fs.delete":
            let path = str(args, 0)
            worker { [self] in reply(id, files.delete(files.privateURL(path))) }
        case "fs.move", "fs.copy":
            let from = str(args, 0), to = str(args, 1)
            worker { [self] in
                let a = files.privateURL(from), b = files.privateURL(to)
                reply(id, key == "fs.move" ? files.move(a, b) : files.copy(a, b))
            }
        case "ext.list":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return reply(id, fail("目录未授权")) }
            worker { [self] in reply(id, files.list(url)) }
        case "ext.readFile":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return reply(id, fail("目录未授权")) }
            let encoding = str(args, 2)
            worker { [self] in reply(id, files.readFile(url, encoding: encoding)) }
        case "ext.writeFile":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return reply(id, fail("目录未授权")) }
            let content = stringContent(args, 2), encoding = str(args, 3)
            worker { [self] in reply(id, files.writeFile(url, content: content, encoding: encoding)) }
        case "ext.delete":
            guard let url = files.targetURL(str(args, 0), str(args, 1)) else { return reply(id, fail("目录未授权")) }
            worker { [self] in reply(id, files.delete(url)) }
        case "ext.move", "ext.copy":
            guard let from = files.targetURL(str(args, 0), str(args, 1)),
                  let to = files.targetURL(str(args, 0), str(args, 2)) else {
                return reply(id, fail("目录未授权"))
            }
            worker { [self] in reply(id, key == "ext.move" ? files.move(from, to) : files.copy(from, to)) }
        case "ext.pickDirectory":
            beginPickDirectory { [weak self] result in
                guard let self = self else { return }
                self.reply(id, result)
            }
        case "network.request":
            networkRequest(id: id, arg: args.first)
        case "service.start":
            let started = KeepAlive.shared.start()
            reply(id, ["ok": started, "error": started ? "" : "后台保活启动失败"])
        case "service.stop":
            KeepAlive.shared.stop()
            clearBeat()
            reply(id, ["ok": true])
        case "service.isRunning":
            reply(id, ["ok": true, "running": KeepAlive.shared.active])
        case "socket.start":
            let options = args.first as? [String: Any]
            let port = (options?["port"] as? NSNumber)?.uint16Value ?? 0
            let token = (options?["token"] as? String) ?? ""
            worker { [self] in
                reply(id, LanServer.shared.start(port: port, token: token))
            }
        case "socket.stop":
            reply(id, LanServer.shared.stop())
        default:
            reply(id, fail("iOS 版暂不支持 " + key))
        }
    }

    private func worker(_ block: @escaping () -> Void) {
        DispatchQueue.global(qos: .userInitiated).async(execute: block)
    }

    private func reply(_ id: String, _ result: [String: Any]) {
        let okFlag = (result["ok"] as? Bool) ?? false
        let dict = result
        let js = "window.__wcDone(" + jsonString(id) + ", " + (okFlag ? "true" : "false") + ", " + jsonString(dict) + ");"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    // MARK: - 目录选择

    func beginPickDirectory(_ completion: @escaping ([String: Any]) -> Void) {
        pickCompletion = completion
        DispatchQueue.main.async { [weak self] in self?.presentPicker?() }
    }

    func finishPick(url: URL?, error: String?) {
        guard let completion = pickCompletion else { return }
        pickCompletion = nil
        if let url = url {
            completion(files.adoptDirectory(url))
        } else {
            completion(["ok": false, "error": error ?? "用户取消"])
        }
    }

    // MARK: - 心跳兜底（后台 JS 定时器被节流时，由原生继续续命）

    private var beatURL: URL?
    private var beatBody: Data?
    private var beatTimer: Timer?

    private func rememberBeat(url: URL, body: Data) {
        beatURL = url
        beatBody = body
        if beatTimer != nil { return }
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.beatTimer == nil else { return }
            self.beatTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
                self?.fireBeat()
            }
        }
    }

    private func fireBeat() {
        guard KeepAlive.shared.active, let url = beatURL, let body = beatBody else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        request.timeoutInterval = 8
        URLSession.shared.dataTask(with: request) { _, _, _ in }.resume()
    }

    private func clearBeat() {
        beatURL = nil
        beatBody = nil
        beatTimer?.invalidate()
        beatTimer = nil
    }

    // MARK: - 网络

    private func networkRequest(id: String, arg: Any?) {
        guard let dict = arg as? [String: Any],
              let urlString = dict["url"] as? String,
              let url = URL(string: urlString) else {
            return reply(id, fail("请求参数错误"))
        }
        var request = URLRequest(url: url)
        request.httpMethod = ((dict["method"] as? String) ?? "GET").uppercased()
        if let headers = dict["headers"] as? [String: Any] {
            for (k, v) in headers {
                request.setValue(String(describing: v), forHTTPHeaderField: k)
            }
        }
        if let body = dict["body"] as? String {
            request.httpBody = Data(body.utf8)
            if request.httpMethod == "POST", urlString.contains("ac=beat") {
                rememberBeat(url: url, body: Data(body.utf8))
            } else if urlString.contains("ac=logout") {
                clearBeat()
            }
        }
        let timeout = (dict["timeout"] as? NSNumber)?.doubleValue ?? 30
        request.timeoutInterval = max(5, timeout / 1000.0)

        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            guard let self = self else { return }
            if let error = error {
                self.reply(id, ["ok": false, "error": error.localizedDescription])
                return
            }
            let http = response as? HTTPURLResponse
            let body = String(data: data ?? Data(), encoding: .utf8) ?? ""
            var headers: [String: String] = [:]
            if let all = http?.allHeaderFields {
                for (k, v) in all {
                    if let key = k as? String { headers[key] = String(describing: v) }
                }
            }
            self.reply(id, ["ok": true,
                            "status": http?.statusCode ?? 0,
                            "body": body,
                            "headers": headers])
        }.resume()
    }

    // MARK: - 工具

    private var localStore: [String: String] {
        get {
            guard let dict = UserDefaults.standard.dictionary(forKey: storeKey) else { return [:] }
            var result: [String: String] = [:]
            for (k, v) in dict {
                if let s = v as? String { result[k] = s }
            }
            return result
        }
        set {
            UserDefaults.standard.set(newValue, forKey: storeKey)
        }
    }

    private func str(_ args: [Any], _ index: Int) -> String {
        guard index < args.count else { return "" }
        if let s = args[index] as? String { return s }
        return ""
    }

    private func stringContent(_ args: [Any], _ index: Int) -> String {
        guard index < args.count else { return "" }
        if let s = args[index] as? String { return s }
        return ""
    }

    private func bool(_ args: [Any], _ index: Int) -> Bool {
        guard index < args.count else { return false }
        if let b = args[index] as? Bool { return b }
        if let n = args[index] as? NSNumber { return n.boolValue }
        return false
    }

    private func fail(_ message: String) -> [String: Any] {
        return ["ok": false, "error": message]
    }

    private func jsonString(_ value: Any) -> String {
        if let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
           let text = String(data: data, encoding: .utf8) {
            return text
        }
        return "null"
    }

    private func showToast(_ text: String) {
        if text.isEmpty { return }
        DispatchQueue.main.async { [weak self] in
            guard let target = self?.webView?.window else { return }
            let label = UILabel()
            label.text = text
            label.textColor = .white
            label.font = UIFont.systemFont(ofSize: 14)
            label.numberOfLines = 0
            label.textAlignment = .center
            label.backgroundColor = UIColor.black.withAlphaComponent(0.8)
            label.layer.cornerRadius = 10
            label.clipsToBounds = true
            let inset: CGFloat = 14
            let maxWidth = target.bounds.width - 80
            let size = label.sizeThatFits(CGSize(width: maxWidth, height: CGFloat.greatestFiniteMagnitude))
            label.frame = CGRect(x: 0, y: 0,
                                 width: min(maxWidth, size.width + inset * 2),
                                 height: size.height + inset * 2)
            label.center = CGPoint(x: target.bounds.midX, y: target.bounds.height - 160)
            label.alpha = 0
            target.addSubview(label)
            UIView.animate(withDuration: 0.2, animations: { label.alpha = 1 }) { _ in
                UIView.animate(withDuration: 0.3, delay: 1.6, animations: {
                    label.alpha = 0
                }, completion: { _ in
                    label.removeFromSuperview()
                })
            }
        }
    }
}
