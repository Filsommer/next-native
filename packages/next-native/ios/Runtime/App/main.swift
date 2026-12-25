import UIKit

// Bundle read + Flight parse overlap with UIKit's startup; the scene joins them when it connects.
NNLaunch.preload()
// NNApplication (DOM/NNEventLoop.swift) tracks UIKit's event delivery for alert()/confirm()/prompt().
UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, NSStringFromClass(NNApplication.self), NSStringFromClass(NNAppDelegate.self))
