#if DEBUG
// A JSON-over-WebSocket connection that reconnects with backoff (0.25 s doubling to 5 s) until stopped.

import Foundation

@MainActor
final class NNSocket {
    private static let session = URLSession(configuration: .ephemeral)

    /// Asked at each connection (next dev's HMR socket is below next.config basePath, known once the bundle loads).
    private let url: () -> URL
    private var task: URLSessionWebSocketTask?
    private var loop: Task<Void, Never>?
    private var backoff: Task<Void, Never>?
    private var delay = 0.25
    /// Called when a connection is established (the ping got its pong); `true` for a reconnection.
    var onOpen: ((Bool) -> Void)?
    var onMessage: (([String: Any]) -> Void)?
    /// Binary frames (next dev: React debug chunks for the inspector, NNDebugChannel).
    var onData: ((Data) -> Void)?
    private(set) var isOpen = false
    private var opened = false

    init(url: URL) { self.url = { url } }
    init(url: @escaping () -> URL) { self.url = url }

    func start() {
        loop = Task { [weak self] in
            while let self, !Task.isCancelled { await self.connectOnce() }
        }
    }

    func stop() {
        loop?.cancel()
        backoff?.cancel()
        task?.cancel(with: .goingAway, reason: nil)
    }

    /// Skips the rest of the current backoff wait, e.g. once the app is active again after iOS's Local Network prompt.
    func retryNow() {
        backoff?.cancel()
    }

    /// Drops the current connection (or attempt) and connects again at once: `url` changed (next dev never answers an
    /// HMR upgrade outside next.config basePath; the attempt would wait for the request timeout).
    func reconnect() {
        task?.cancel(with: .goingAway, reason: nil)
        backoff?.cancel()
    }

    func send(_ message: [String: Any]) {
        // NaN and infinities (a frame of a box that failed to lay out) are null: JSONSerialization raises on them
        guard isOpen, let task, let data = try? JSONSerialization.data(withJSONObject: Self.finite(message)) else { return }
        task.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    private static func finite(_ value: Any) -> Any {
        switch value {
        case let d as Double where !d.isFinite: return NSNull()
        case let f as CGFloat where !f.isFinite: return NSNull()
        case let a as [Any]: return a.map(finite)
        case let o as [String: Any]: return o.mapValues(finite)
        default: return value
        }
    }

    private func connectOnce() async {
        let task = Self.session.webSocketTask(with: url())
        task.maximumMessageSize = 32 << 20
        self.task = task
        task.resume()
        task.sendPing { [weak self] error in
            guard error == nil else { return }
            Task { @MainActor [weak self] in
                guard let self, self.task === task else { return }
                self.isOpen = true
                self.delay = 0.25
                self.onOpen?(self.opened)
                self.opened = true
            }
        }
        do {
            while true {
                switch try await task.receive() {
                case .string(let text):
                    if let json = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] { onMessage?(json) }
                case .data(let data):
                    onData?(data)
                @unknown default:
                    break
                }
            }
        } catch {}
        isOpen = false
        task.cancel()
        guard !Task.isCancelled else { return }
        let wait = Task { [delay] in _ = try? await Task.sleep(for: .seconds(delay)) }
        backoff = wait
        await wait.value
        delay = min(delay * 2, 5)
    }
}
#endif
