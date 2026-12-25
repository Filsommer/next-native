#if DEBUG
// Dev: React Fast Refresh for client components. The companion pushes the patch Rolldown's dev engine generated for
// a save (new factories of the changed modules and their importers); it is evaluated in the running context and
// `__nnHotApply` (src/runtime/dev/hot.js) re-runs those modules up to the nearest component modules and re-renders
// with React Refresh. Island state survives; the React commits arrive synchronously through `__nn.commit`.

import Foundation

extension NNIslandsRuntime {
    enum HotUpdate: Equatable {
        /// Re-rendered in place; `remounted` component families lost their state (their hooks changed); `added`: new
        /// client modules joined the registry (the screens they held can mount: mountHeld).
        case applied(remounted: Int, added: Bool)
        /// A module threw while re-running, or a component while rendering: the last good UI stays.
        case failed(String)
        /// Only a full reload of islands.js can apply it (a non-component export changed, or no dev runtime runs).
        case reload(String)
    }

    /// Applies the patch as a task (NNEventLoop: the re-render may open alert()), and only while JS may run: during an
    /// alert() it waits until the dialog closed and the calls held meanwhile ran (NNJSModalGate), never reading a held
    /// call's nil as "cannot take patches".
    /// `waitedMs`: how long the patch waited for a dialog to close.
    func applyHotUpdate(_ code: String, modules: [String], url: String? = nil) async -> (update: HotUpdate, waitedMs: Double) {
        let t0 = NNJSEngine.now()
        return await withCheckedContinuation { c in
            // answered exactly once, also when the held call is dropped with its engine (a reload): never left waiting
            let reply = HotUpdateReply(c)
            NNEventLoop.afterEvent { [weak self] in
                guard let self, let engine else { return reply.send(.reload("the JS context is not running"), 0) }
                engine.whenRunnable { [weak self] in
                    let waited = NNJSEngine.now() - t0
                    reply.send(self?.applyNow(code, modules: modules, url: url) ?? .reload("the JS context is not running"), waited)
                }
            }
        }
    }

    private final class HotUpdateReply {
        private var continuation: CheckedContinuation<(update: HotUpdate, waitedMs: Double), Never>?
        init(_ c: CheckedContinuation<(update: HotUpdate, waitedMs: Double), Never>) { continuation = c }
        func send(_ update: HotUpdate, _ waitedMs: Double) {
            continuation?.resume(returning: (update, waitedMs))
            continuation = nil
        }
        deinit { continuation?.resume(returning: (.reload("the JS context was replaced"), 0)) }
    }

    private func applyNow(_ code: String, modules: [String], url: String?) -> HotUpdate {
        guard let engine else { return .reload("the JS context is not running") }
        guard engine.evaluate(code, url: url.flatMap(URL.init(string:)) ?? URL(string: "next-native://hot-update.js")!),
              let json = engine.call("__nnHotApply", [NNModuleRegistry.json(modules) ?? "[]"], as: .string),
              let result = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else {
            return .reload("the running islands.js cannot take patches")
        }
        let message = result["message"] as? String ?? ""
        switch result["status"] as? String {
        case "ok": return .applied(remounted: result["remounted"] as? Int ?? 0, added: result["added"] as? Bool == true)
        case "error": return .failed(message)
        default: return .reload(message)
        }
    }
}
#endif
