import Foundation
import Network
import CryptoKit

/// webcat.socket —— 局域网 WebSocket 服务端（对应安卓版「FTP 行 / 局域网通道」）
final class LanServer {

    static let shared = LanServer()

    private let queue = DispatchQueue(label: "wc.lan")
    private let lock = NSLock()
    private var listener: NWListener?
    private var clients: [String: Client] = [:]
    private var nextId = 1
    private var listenPort: UInt16 = 0
    private var isListening = false
    private var token = ""

    final class Client {
        let id: String
        let conn: NWConnection
        var buffer = Data()
        var handshaked = false
        var remote = ""
        init(id: String, conn: NWConnection) {
            self.id = id
            self.conn = conn
        }
    }

    // MARK: - 启停

    func start(port wanted: UInt16, token: String) -> [String: Any] {
        stop()
        lock.lock(); self.token = token; lock.unlock()

        let nwPort: NWEndpoint.Port
        if wanted == 0 {
            nwPort = .any
        } else if let p = NWEndpoint.Port(rawValue: wanted) {
            nwPort = p
        } else {
            return ["ok": false, "error": "端口无效"]
        }

        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true

        let nwListener: NWListener
        do {
            nwListener = try NWListener(using: params, on: nwPort)
        } catch {
            return ["ok": false, "error": "监听失败：" + error.localizedDescription]
        }

        let sem = DispatchSemaphore(value: 0)
        var ready = false
        var failure = ""

        nwListener.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                self.lock.lock()
                self.isListening = true
                self.listenPort = nwListener.port?.rawValue ?? wanted
                self.lock.unlock()
                ready = true
                sem.signal()
            case .failed(let error):
                failure = error.localizedDescription
                sem.signal()
            default:
                break
            }
        }
        nwListener.newConnectionHandler = { [weak self] conn in
            self?.accept(conn)
        }
        nwListener.start(queue: queue)
        _ = sem.wait(timeout: .now() + 6)

        if !ready {
            nwListener.cancel()
            return ["ok": false, "error": failure.isEmpty ? "监听超时（端口可能被占用）" : failure]
        }

        lock.lock()
        listener = nwListener
        let port = listenPort
        lock.unlock()

        return ["ok": true, "listening": true, "port": Int(port),
                "addresses": addresses(), "clients": 0]
    }

    @discardableResult
    func stop() -> [String: Any] {
        lock.lock()
        let l = listener
        let all = clients
        listener = nil
        clients.removeAll()
        isListening = false
        listenPort = 0
        lock.unlock()

        l?.cancel()
        for (_, c) in all { c.conn.cancel() }
        return ["ok": true]
    }

    func status() -> [String: Any] {
        lock.lock()
        let listening = isListening
        let port = listenPort
        let items = clients.values.map { ["id": $0.id, "remote": $0.remote] }
        lock.unlock()
        return ["ok": true, "listening": listening, "port": Int(port),
                "addresses": addresses(), "clients": items,
                "client": ["connected": false]]
    }

    func broadcast(_ text: String) -> Int {
        lock.lock()
        let all = Array(clients.values)
        lock.unlock()
        var sent = 0
        for c in all where sendText(c, text) { sent += 1 }
        return sent
    }

    func send(_ id: String, _ text: String) -> Bool {
        lock.lock()
        let client = clients[id]
        lock.unlock()
        guard let c = client else { return false }
        return sendText(c, text)
    }

    // MARK: - 连接

    private func accept(_ conn: NWConnection) {
        lock.lock()
        nextId += 1
        let id = "c" + String(nextId)
        lock.unlock()

        let client = Client(id: id, conn: conn)
        client.remote = conn.endpoint.debugDescription
        conn.stateUpdateHandler = { [weak self] state in
            switch state {
            case .failed, .cancelled:
                self?.drop(id)
            default:
                break
            }
        }
        conn.start(queue: queue)
        read(client)
    }

    private func read(_ client: Client) {
        client.conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self = self else { return }
            if let data = data, !data.isEmpty {
                client.buffer.append(data)
                self.process(client)
            }
            if isComplete || error != nil {
                self.drop(client.id)
                return
            }
            self.read(client)
        }
    }

    private func process(_ client: Client) {
        if !client.handshaked {
            let marker = Data("\r\n\r\n".utf8)
            guard let range = client.buffer.range(of: marker) else {
                if client.buffer.count > 16384 { drop(client.id) }
                return
            }
            let headerData = client.buffer.subdata(in: client.buffer.startIndex..<range.upperBound)
            client.buffer.removeSubrange(client.buffer.startIndex..<range.upperBound)
            let header = String(data: headerData, encoding: .utf8) ?? ""
            if !handshake(client, header) { return }
        }
        readFrames(client)
    }

    private func handshake(_ client: Client, _ header: String) -> Bool {
        var key = ""
        let lines = header.components(separatedBy: "\r\n")
        for line in lines {
            let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2 else { continue }
            if parts[0].trimmingCharacters(in: .whitespaces).lowercased() == "sec-websocket-key" {
                key = parts[1].trimmingCharacters(in: .whitespaces)
            }
        }

        lock.lock(); let expected = token; lock.unlock()
        let firstLine = lines.first ?? ""
        if !expected.isEmpty && !firstLine.contains("token=" + expected) {
            let resp = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            client.conn.send(content: Data(resp.utf8), completion: .contentProcessed { [weak self] _ in
                self?.drop(client.id)
            })
            return false
        }

        guard !key.isEmpty else {
            let resp = "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            client.conn.send(content: Data(resp.utf8), completion: .contentProcessed { [weak self] _ in
                self?.drop(client.id)
            })
            return false
        }

        let accept = LanServer.acceptKey(key)
        let resp = "HTTP/1.1 101 Switching Protocols\r\n"
            + "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
        client.conn.send(content: Data(resp.utf8), completion: .contentProcessed { _ in })
        client.handshaked = true

        lock.lock()
        clients[client.id] = client
        lock.unlock()
        return true
    }

    static func acceptKey(_ key: String) -> String {
        let magic = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        let digest = Insecure.SHA1.hash(data: Data(magic.utf8))
        return Data(digest).base64EncodedString()
    }

    private func readFrames(_ client: Client) {
        while true {
            let buffer = client.buffer
            guard buffer.count >= 2 else { return }
            let bytes = [UInt8](buffer)
            let opcode = bytes[0] & 0x0F
            let masked = (bytes[1] & 0x80) != 0
            var length = Int(bytes[1] & 0x7F)
            var offset = 2
            if length == 126 {
                guard buffer.count >= 4 else { return }
                length = (Int(bytes[2]) << 8) | Int(bytes[3])
                offset = 4
            } else if length == 127 {
                guard buffer.count >= 10 else { return }
                var value: UInt64 = 0
                for i in 2..<10 { value = (value << 8) | UInt64(bytes[i]) }
                length = Int(value)
                offset = 10
            }
            let maskLength = masked ? 4 : 0
            let total = offset + maskLength + length
            guard buffer.count >= total, total > 0 else { return }

            var payload = [UInt8](buffer[(offset + maskLength)..<total])
            if masked && length > 0 {
                let mask = [UInt8](buffer[offset..<(offset + 4)])
                for i in 0..<payload.count { payload[i] ^= mask[i % 4] }
            }
            client.buffer.removeFirst(total)

            switch opcode {
            case 0x1, 0x2:
                let text = String(bytes: payload, encoding: .utf8) ?? ""
                relay(client, text)
            case 0x8:
                drop(client.id)
                return
            case 0x9:
                sendFrame(client, opcode: 0xA, payload: payload)
            default:
                break
            }
        }
    }

    /// 收到的文本消息转发给其它连接（简单的互通）
    private func relay(_ client: Client, _ text: String) {
        lock.lock()
        let others = clients.values.filter { $0.id != client.id }
        lock.unlock()
        for c in others { _ = sendText(c, text) }
    }

    private func sendText(_ client: Client, _ text: String) -> Bool {
        return sendFrame(client, opcode: 0x1, payload: Array(text.utf8))
    }

    @discardableResult
    private func sendFrame(_ client: Client, opcode: UInt8, payload: [UInt8]) -> Bool {
        var frame = Data()
        frame.append(0x80 | opcode)
        let n = payload.count
        if n < 126 {
            frame.append(UInt8(n))
        } else if n <= 0xFFFF {
            frame.append(126)
            frame.append(UInt8((n >> 8) & 0xFF))
            frame.append(UInt8(n & 0xFF))
        } else {
            frame.append(127)
            var v = UInt64(n)
            var tail: [UInt8] = []
            for _ in 0..<8 {
                tail.insert(UInt8(v & 0xFF), at: 0)
                v >>= 8
            }
            frame.append(contentsOf: tail)
        }
        frame.append(contentsOf: payload)
        client.conn.send(content: frame, completion: .contentProcessed { _ in })
        return true
    }

    private func drop(_ id: String) {
        lock.lock()
        let client = clients.removeValue(forKey: id)
        lock.unlock()
        client?.conn.cancel()
    }

    // MARK: - 本机地址

    func addresses() -> [String] {
        var result: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return result }
        var pointer = first
        while true {
            let flags = Int32(pointer.pointee.ifa_flags)
            if let addr = pointer.pointee.ifa_addr,
               (flags & IFF_UP) != 0,
               (flags & IFF_LOOPBACK) == 0,
               addr.pointee.sa_family == UInt8(AF_INET) {
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                let size = socklen_t(addr.pointee.sa_len)
                if getnameinfo(addr, size, &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let ip = String(cString: host)
                    if !ip.isEmpty && !result.contains(ip) { result.append(ip) }
                }
            }
            guard let next = pointer.pointee.ifa_next else { break }
            pointer = next
        }
        freeifaddrs(ifaddr)
        return result
    }
}
