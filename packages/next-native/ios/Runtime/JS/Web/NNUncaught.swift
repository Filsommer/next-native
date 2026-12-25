// What no JS caught, to window's listeners (web/window.js `__nnUncaught`): an exception thrown out of a native -> JS call
// (a timer callback, a fetch / socket / native event handler: the engine's exceptionHandler) as an ErrorEvent "error",
// and a promise rejected with no handler (JavaScriptCore's rejection callback, at the end of the task) as a
// PromiseRejectionEvent "unhandledrejection". Each returns whether a listener canceled it: the caller then does not log
// it. Android's twin: nn_js_hermes.cpp (nn_js_call_global, the rejection tracker). Foundation + JavaScriptCore only (the
// JSC harness compiles it).

import Foundation
import JavaScriptCore

// One recursion guard per VM. A replacement engine can report errors while
// the previous context is still running its own listener.
final class NNUncaught {
    private var reporting = false

    /// An exception no JS caught; true when a window listener canceled its ErrorEvent.
    func error(_ exception: JSValue, in context: JSContext) -> Bool { report(context, [exception, "error"]) }

    private func report(_ context: JSContext, _ args: [Any]) -> Bool {
        // (an exception while reporting one is only logged)
        guard !reporting else { return false }
        reporting = true
        defer { reporting = false }
        guard let fn = context.objectForKeyedSubscript("__nnUncaught"), fn.isObject else { return false }
        return fn.call(withArguments: args)?.toBool() ?? false
    }

    /// Routes `context`'s unhandled rejections to window; `log` gets "Name: message\nstack" of the ones no listener
    /// canceled. JavaScriptCore exports the setter without a public header: looked up at run time, false without it
    /// (dev bundles then fall back to runtime/dev/rejections.js, which checks `__nnHost.tracksRejections`).
    @discardableResult
    func trackRejections(_ context: JSContext, log: @escaping (String) -> Void) -> Bool {
        typealias SetCallback = @convention(c) (JSGlobalContextRef, JSObjectRef, UnsafeMutablePointer<JSValueRef?>?) -> Void
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "JSGlobalContextSetUnhandledRejectionCallback") else { return false }
        let callback: @convention(block) (JSValue, JSValue) -> Void = { [self] promise, reason in
            guard let context = JSContext.current(), !report(context, [reason, "rejection", promise]) else { return }
            let stack = reason.isObject ? reason.forProperty("stack").flatMap { $0.isUndefined ? nil : $0.toString() } ?? "" : ""
            log("\(reason)\(stack.isEmpty ? "" : "\n" + stack)")
        }
        guard let fn = JSValue(object: callback, in: context), let ref = fn.jsValueRef, let object = JSValueToObject(context.jsGlobalContextRef, ref, nil) else { return false }
        unsafeBitCast(symbol, to: SetCallback.self)(context.jsGlobalContextRef, object, nil)
        context.objectForKeyedSubscript("__nnHost")?.setValue(true, forProperty: "tracksRejections")
        return true
    }
}
