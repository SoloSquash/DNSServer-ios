import AVFoundation
import UIKit

/// 后台保活：循环播放静音音频，让 App 退到后台后继续跑心跳/同步
/// （安卓是前台服务，iOS 用这个替代；未签名的 ipa 不走上架审核，没有风险）
final class KeepAlive {

    static let shared = KeepAlive()

    private var player: AVAudioPlayer?
    private(set) var active = false

    @discardableResult
    func start() -> Bool {
        if active { return true }
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {
            return false
        }
        guard let url = KeepAlive.silentFileURL() else { return false }
        do {
            let p = try AVAudioPlayer(contentsOf: url)
            p.numberOfLoops = -1
            p.volume = 0
            p.prepareToPlay()
            p.play()
            player = p
            active = true
            return true
        } catch {
            return false
        }
    }

    func stop() {
        player?.stop()
        player = nil
        active = false
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    /// 生成 1 秒 8kHz/16bit 单声道静音 WAV
    private static func silentFileURL() -> URL? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("wc_silent.wav")
        if FileManager.default.fileExists(atPath: url.path) { return url }

        let sampleRate: UInt32 = 8000
        let channels: UInt16 = 1
        let bits: UInt16 = 16
        let blockAlign = channels * (bits / 8)
        let dataSize = sampleRate * UInt32(blockAlign)

        var data = Data()
        func put(_ text: String) { data.append(contentsOf: Array(text.utf8)) }
        func put32(_ value: UInt32) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
        }
        func put16(_ value: UInt16) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
        }

        put("RIFF"); put32(36 + dataSize); put("WAVE")
        put("fmt "); put32(16); put16(1); put16(channels)
        put32(sampleRate); put32(sampleRate * UInt32(blockAlign))
        put16(blockAlign); put16(bits)
        put("data"); put32(dataSize)
        data.append(contentsOf: [UInt8](repeating: 0, count: Int(dataSize)))

        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }
}
