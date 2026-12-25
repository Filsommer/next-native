// BarcodeDetector's native half on iOS (src/runtime/web/barcode.js: the API's checks live there; NNBarcodeVision.swift
// decodes). `__nnWeb.barcode("formats")` → the supported formats, comma-separated; `__nnWeb.barcode("detect", json,
// bytes, callback)`: json {url} (an <img>'s src, resolved as the image loader does: the bundle's public/ files, the
// server, file:, data:, blob:), {path} (a picked file's copy) or the Blob's bytes, plus {formats, crop}; resolves the
// JSON array barcode.js reads, rejects InvalidStateError (no picture), NotSupportedError (no Vision). The picture is
// read and decoded off the main thread; the bytes are copied on the JS thread, as the call comes.

import Foundation
import JavaScriptCore

enum NNBarcodeDetector {
    private static let queue = DispatchQueue(label: "dev.nextnative.barcode", qos: .userInitiated)

    /// Adds `barcode` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(host: NNWebHost, context: JSContext) {
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak host] (op: String, json: String, bytes: JSValue, callback: Int) -> String in
            if op == "formats" { return NNBarcodeVision.supported.joined(separator: ",") }
            guard op == "detect" else { return "" }
            let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
            let formats = o["formats"] as? [String] ?? []
            let c = (o["crop"] as? [NSNumber])?.map { CGFloat($0.doubleValue) }
            let crop = c?.count == 4 ? CGRect(x: c![0], y: c![1], width: c![2], height: c![3]) : nil
            let done = { (result: Result<[[String: Any]], NNBarcodeVision.Failure>) -> Void in
                switch result {
                case .success(let list): host?.call("__nnWebResolve", [callback, NSNull(), NNWebHost.json(list)])
                case .failure(let f): host?.call("__nnWebResolve", [callback, f.name, "barcode"])
                }
            }
            let run = { (data: Data?) in
                queue.async {
                    guard let data else { return done(.failure(.init(name: "InvalidStateError"))) }
                    do { done(.success(try NNBarcodeVision.detect(data, formats: formats, crop: crop))) } catch let f as NNBarcodeVision.Failure { done(.failure(f)) } catch { done(.failure(.init(name: "InvalidStateError"))) }
                }
            }
            if let src = o["url"] as? String {
                NNBridgeThread.onMain { // (the bundle is main's; the read is not)
                    guard let url = NNIslandsRuntime.shared.bundle?.resolveAsset(src) else { return run(nil) }
                    queue.async { NNImageView.data(url, run) }
                }
            } else if let path = o["path"] as? String {
                run(NNBlobURLs.readable(path).flatMap { try? Data(contentsOf: $0) })
            } else {
                run(NNJSBytes.withBytes(bytes) { Data($0) })
            }
            return ""
        } as @convention(block) (String, String, JSValue, Int) -> String, forKeyedSubscript: "barcode" as NSString)
    }
}
