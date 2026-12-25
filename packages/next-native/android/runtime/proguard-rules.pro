# R8 rules of the next-native Android runtime, added to build-direct.mjs's defaults (JNI natives, line numbers) and
# the manifest rules aapt2 writes (the activity). Classes the runtime reaches only by name go here.

# The launch probe is called from the activity and by name from tests; keep its public API readable in traces.
-keepnames class dev.nextnative.bench.NNBenchMarker

# Yoga's measure and baseline callbacks: nn_yoga.cpp finds this class and methods by name (JNI_OnLoad, GetStaticMethodID
# "(IFZF)J" and "(IFFFFF)F"; android.test.ts checks they agree: a stale rule lets R8 rename one, and every release build
# fails to load libnn.so).
-keep class dev.nextnative.layout.NNYogaNative {
    public static long measure(int, float, boolean, float);
    public static float baseline(int, float, float, float, float, float);
    native <methods>;
}

# The C++ grid pilot's measure callback: nn_grid_jni.cpp finds it by name (GetStaticMethodID "(II[F[F)V").
-keep class dev.nextnative.dom.NNGridCpp {
    public static void measure(int, int, float[], float[]);
    native <methods>;
}

# The islands engine host (runtime/js/nn_js_host.c) looks these up by name in JNI_OnLoad: NNJSEngine's upcalls, the
# exceptions it throws and NNJSError's code.
-keep class dev.nextnative.js.NNJSEngine {
    public void on*(...);
    public java.lang.Object on*(...);
    public java.lang.String on*(...);
    native <methods>;
}
-keep class dev.nextnative.js.NNJSError { *; }

# Native modules: the build's generated registry (src/compiler/native.ts), found by name (modules/NNModule.kt).
-keep class dev.nextnative.generated.NNGenerated { *; }
# Modules' lifecycle hooks (modules/NNAppHooks.kt), generated only when a module has them.
-keep class dev.nextnative.generated.NNGeneratedHooks { *; }
-keep class dev.nextnative.generated.NNGeneratedTabBar { *; }
-dontwarn dev.nextnative.generated.**
-keep class dev.nextnative.js.NNJSException { *; }

# The test hooks (build-direct.mjs NN_TEST_HOOKS=1, testing/NNTestScript: the OTA scenarios), booted by name from
# NNDevHooks.boot in debuggable builds; absent from every app's build.
-keep class dev.nextnative.testing.NNTestScript {
    public static void boot();
}
-dontwarn dev.nextnative.testing.**
