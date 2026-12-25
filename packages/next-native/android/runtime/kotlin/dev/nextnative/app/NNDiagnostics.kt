// The bench / trace switch, the Android twin of iOS's NN_STRIP_DIAGNOSTICS (release-diagnostics-size). Probes that no
// user path runs (bench extras, timing logs, tree dumps, engine pilots' counters) test `NNDiagnostics.ON` first: a
// release APK is built with a copy of this file where ON is false (build-direct.mjs diagnosticsSource), kotlinc folds
// the branches and R8 drops the probes. Kept (this file as is) in debug builds and in release builds with
// NN_DIAGNOSTICS=1 (bench builds; the CLI sets it for an app whose config has a `bench` block), NN_TEST_HOOKS=1 or
// NN_DEBUGGABLE=1.

package dev.nextnative.app

object NNDiagnostics {
  const val ON = true
}
