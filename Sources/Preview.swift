import UIKit
import QuickLook

/// ext.openFile / fs.openFile：用系统预览打开文件
final class Preview: NSObject, QLPreviewControllerDataSource {

    static let shared = Preview()

    private var fileURL: URL?

    func show(_ url: URL) {
        DispatchQueue.main.async {
            guard let top = Preview.topViewController() else { return }
            self.fileURL = url
            let controller = QLPreviewController()
            controller.dataSource = self
            top.present(controller, animated: true)
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
        return fileURL == nil ? 0 : 1
    }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        return (fileURL ?? URL(fileURLWithPath: "/")) as NSURL
    }

    static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap { $0.windows }.first(where: { $0.isKeyWindow })
            ?? scenes.flatMap { $0.windows }.first
        var top = window?.rootViewController
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }
}
