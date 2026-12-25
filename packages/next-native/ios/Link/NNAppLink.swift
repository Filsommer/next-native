// The runtime as its own module (NNRuntime: ios/scripts/build-runtime.sh, prebuilt or from source) meets the app's
// module here. The app's generated NNGenerated.swift (src/compiler/native.ts generateRegistration) defines these three
// functions under fixed symbol names and the app's `main`; the runtime reads them where a single-module build reads
// NNGenerated's globals. Compiled into the NNRuntime module only: harnesses that compile Runtime/ with their own
// NNGenerated globals (ios/Tests, bench) never see this file.

import UIKit

@_silgen_name("nn_app_modules") func nnAppModules() -> [NNModule.Type]
@_silgen_name("nn_app_overrides") func nnAppOverrides() -> [String: NNOverrideFactory]
@_silgen_name("nn_app_tab_bar") func nnAppTabBar() -> NNTabBarCustomizing.Type?

let nnGeneratedModules: [NNModule.Type] = nnAppModules()
let nnGeneratedOverrides: [String: NNOverrideFactory] = nnAppOverrides()

extension NNTabBarHook {
    static var type: NNTabBarCustomizing.Type? { nnAppTabBar() }
}

/// The app's entry (NNGenerated.swift's `@main`): what Runtime/App/main.swift does in a single-module build.
public func nnRunApp() {
    // Bundle read + Flight parse overlap with UIKit's startup; the scene joins them when it connects.
    NNLaunch.preload()
    // NNApplication (DOM/NNEventLoop.swift) tracks UIKit's event delivery for alert()/confirm()/prompt().
    _ = UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, NSStringFromClass(NNApplication.self), NSStringFromClass(NNAppDelegate.self))
}

/// NNGenerated.swift's remote-notification forwarders (an app whose modules have app hooks): NNAppDelegate's extension
/// there calls these.
public func nnAppHooksDidRegister(deviceToken: Data) { NNAppHookRegistry.each { $0.didRegisterForRemoteNotifications(deviceToken: deviceToken) } }
public func nnAppHooksDidFailToRegister(error: Error) { NNAppHookRegistry.each { $0.didFailToRegisterForRemoteNotifications(error: error) } }
