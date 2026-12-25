// WebSocket on URLSessionWebSocketTask (src/runtime/web/websocket.js has the JS half). One session per JS context,
// sharing HTTPCookieStorage.shared with fetch and the route requests (the handshake sends and keeps the app's cookies);
// delegate callbacks and receives arrive on the main queue, where JS runs. Invalidated with its host: the runtime's
// sockets close with it (dev reload, relaunch); a connection the OS drops reports 1006 to a page that still runs.
//   JS → native: wsOpen(id, url, protocols, origin), wsSend(id, string | Uint8Array), wsClose(id, code, reason)
//   native → JS: __nnWebSocket(id, "open" | "text" | "binary" | "sent" | "close", a, b, c)

import Foundation
import JavaScriptCore

final class NNWebSockets: NSObject, URLSessionWebSocketDelegate {
    private final class Socket {
        let id: Int
        let task: URLSessionWebSocketTask
        var opened = false
        var closing = false
        /// The close frame the server sent (or echoed): code, reason.
        var received: (Int, String)?
        /// The server's close frame is one Chrome fails the connection for (error + 1006).
        var badClose = false
        var sends = 0
        init(id: Int, task: URLSessionWebSocketTask) { self.id = id; self.task = task }
    }

    private weak var host: NNWebHost?
    private var sockets: [Int: Socket] = [:]
    private var byTask: [Int: Socket] = [:]
    private var session: URLSession?

    init(host: NNWebHost) { self.host = host }

    /// Connecting, closing or sending: test harnesses drain until idle (an open, quiet socket is idle).
    var isBusy: Bool { sockets.values.contains { !$0.opened || $0.closing || $0.sends > 0 } }

    func invalidate() {
        session?.invalidateAndCancel()
        session = nil
    }

    func open(id: Int, url: String, protocols: String, origin: String) {
        guard let target = URL(string: url) else { return report(id, "close", 1006, "", "error") }
        var request = URLRequest(url: target)
        if !protocols.isEmpty { request.setValue(protocols, forHTTPHeaderField: "Sec-WebSocket-Protocol") }
        if !origin.isEmpty { request.setValue(origin, forHTTPHeaderField: "Origin") }
        if let ua = host?.userAgent { request.setValue(ua, forHTTPHeaderField: "User-Agent") }
        host?.platform.identify(&request) // the app's server: X-Next-Native
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        request.setValue("no-cache", forHTTPHeaderField: "Pragma")
        let task = urlSession().webSocketTask(with: request)
        task.maximumMessageSize = Int(Int32.max) // URLSession's default is 1 MiB; browsers have no such cap
        let s = Socket(id: id, task: task)
        sockets[id] = s
        byTask[task.taskIdentifier] = s
        task.resume()
        receive(s)
    }

    func send(id: Int, text: String?, bytes: Data?) {
        guard let s = sockets[id], s.opened, !s.closing else { return }
        let message: URLSessionWebSocketTask.Message
        let size: Int
        if let text { message = .string(text); size = text.utf8.count } else { message = .data(bytes ?? Data()); size = bytes?.count ?? 0 }
        s.sends += 1
        s.task.send(message) { [weak self, weak s] _ in
            DispatchQueue.main.async {
                guard let self, let s else { return }
                s.sends -= 1
                if self.sockets[s.id] === s { self.report(s.id, "sent", size) }
            }
        }
    }

    /// code -1: abort a connection attempt (JS reports it); -2: a close frame without a status code.
    func close(id: Int, code: Int, reason: String) {
        guard let s = sockets[id] else { return }
        if code == -1 {
            forget(s)
            return s.task.cancel()
        }
        s.closing = true
        let closeCode = code == -2 ? URLSessionWebSocketTask.CloseCode.invalid : URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure
        s.task.cancel(with: closeCode, reason: reason.isEmpty ? nil : Data(reason.utf8))
    }

    private func urlSession() -> URLSession {
        if let session { return session }
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared
        config.httpCookieAcceptPolicy = .always
        config.timeoutIntervalForRequest = NNWebFetch.noIdleTimeout // no idle timeout on an open socket
        let session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        self.session = session
        return session
    }

    private func receive(_ s: Socket) {
        s.task.receive { [weak self, weak s] result in
            DispatchQueue.main.async {
                guard let self, let s, self.sockets[s.id] === s else { return }
                guard case .success(let message) = result else { return } // the task's completion reports the end
                switch message {
                case .string(let text): self.report(s.id, "text", text)
                case .data(let data):
                    let id = s.id
                    self.host?.call("__nnWebSocket", bytes: data) { [id, "binary", $0] }
                @unknown default: break
                }
                self.receive(s)
            }
        }
    }

    private func report(_ id: Int, _ kind: String, _ args: Any...) {
        host?.call("__nnWebSocket", [id, kind] + args)
    }

    private func forget(_ s: Socket) {
        sockets[s.id] = nil
        byTask[s.task.taskIdentifier] = nil
    }

    // MARK: - URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard let s = byTask[webSocketTask.taskIdentifier] else { return }
        if let http = webSocketTask.response as? HTTPURLResponse { NNScriptCookies.received(http) }
        s.opened = true
        report(s.id, "open", `protocol` ?? "", "")
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard let s = byTask[webSocketTask.taskIdentifier] else { return }
        if let received = Self.received(closeCode, reason ?? Data()) { s.received = received } else { s.badClose = true }
        finish(s, error: nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let s = byTask[task.taskIdentifier] else { return }
        finish(s, error: error)
    }

    /// The server's close frame as Chrome 157 reads it → (code, reason), or nil: Chrome fails the connection for the codes
    /// no endpoint may send (1005, 1006, 1015) and for a reason that is not UTF-8. URLSession reports a code its CloseCode
    /// enum lacks (1004, 1012-1014, 1016-2999, < 1000, >= 5000; 1005 / 1006 sent explicitly) as 1005 (.noStatusReceived;
    /// .invalid seen too) with the frame's two code bytes in front of the reason; an empty close frame is 1005 with no
    /// reason (clean).
    static func received(_ closeCode: URLSessionWebSocketTask.CloseCode, _ data: Data) -> (Int, String)? {
        let raw = closeCode == .invalid || closeCode == .noStatusReceived
        if raw, data.isEmpty { return (1005, "") }
        var code = closeCode.rawValue
        var bytes = [UInt8](data)
        if raw {
            guard bytes.count >= 2 else { return nil }
            code = Int(bytes[0]) << 8 | Int(bytes[1])
            bytes.removeFirst(2)
        }
        guard code != 1005, code != 1006, code != 1015, let reason = String(bytes: bytes, encoding: .utf8) else { return nil }
        return (code, reason)
    }

    private func finish(_ s: Socket, error: Error?) {
        forget(s)
        if s.badClose { return report(s.id, "close", 1006, "", "error") }
        if let (code, reason) = s.received { return report(s.id, "close", code, reason, true) }
        // our close() without a status code: URLSession sends the empty close frame but reports the echo only as the
        // task's cancellation (no didCloseWith): 1005, as the server's empty close frame gives in Chrome
        if s.closing, (error as? URLError)?.code == .cancelled { return report(s.id, "close", 1005, "", true) }
        // no close frame: 1006. A failed handshake or an invalid frame (EPROTO: bad UTF-8, a reserved bit…) fails the
        // connection (an error event first); a connection dropped after the handshake only closes it, as in Chrome
        let error = error as NSError?
        let failed = !s.opened || (error?.domain == NSPOSIXErrorDomain && error?.code == Int(EPROTO))
        report(s.id, "close", 1006, "", failed ? "error" : false)
    }
}
