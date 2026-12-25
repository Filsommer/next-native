// Per-screen bench marks, the Android twin of iOS's App/NNScreenMarks.swift: with next-native.config.json `bench` and a
// bench launch (NNLaunch.bench), `screens.<key>` in nn-bench.json (NNBenchMarker.markScreenStart / markScreenReady: the
// shared probe's fields, as the Compose, Expo and NitroUI twins write them).
//
//   start  the touch-up that led to the navigation (its MotionEvent time, when under a second old), else the navigation;
//   ready  the first Choreographer frame after main applied the screen's content (never waiting for images):
//            "content"  (default) a payload is shown, not a loading state;
//            "complete" a complete one (no hole left for the server);
//            "islands"  its client components are mounted too;
//          a tab shown again from its kept stack (iOS restores it without a mark): the first frame after the switch.
//   home   the launch only: process start → content ready (MainActivity, beside the launch probe's mark).
// Screens are route patterns of the route table. Not here: `bench.overlays`, iOS's -NNScreenTour.
package dev.nextnative.app

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.js.NNIslands
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNRoutes
import dev.nextnative.nav.NNTabMatch

object NNScreenMarks {
    private val main = Handler(Looper.getMainLooper())

    private class Mark(val route: String, val depth: Int, val key: String, val ready: Set<String>) { var done = false } // (nn-core)

    /** The navigation waiting for its screen (main sets it, nn-core reads it). */
    @Volatile private var mark: Mark? = null
    /** The last touch-up (MotionEvent.eventTime, uptime ms): MainActivity. */
    @Volatile var lastTouchUp = 0L
    private var rulesOf: Map<String, Any?>? = null // (the manifest the rules were read from)
    private var rules: Map<String, Pair<String, Set<String>>> = emptyMap()

    /** Main: `route`'s key and ready rule, when this is a bench launch and the config names its route pattern. */
    private fun rule(bundle: NNBundle, route: String): Pair<String, Set<String>>? {
        if (!NNLaunch.bench) return null
        val m = bundle.manifest
        if (m !== rulesOf) {
            rulesOf = m
            rules = NNJSON.asObject(NNJSON.asObject(m["bench"])?.get("screens"))?.mapNotNull { (pattern, v) ->
                val o = NNJSON.asObject(v)
                val key = (o?.get("key") ?: v) as? String ?: return@mapNotNull null
                val ready = when (val r = o?.get("ready")) { is String -> setOf(r); is List<*> -> r.filterIsInstance<String>().toSet(); else -> setOf("content") }
                pattern to (key to ready)
            }?.toMap() ?: emptyMap()
        }
        if (rules.isEmpty()) return null
        return rules[NNRoutes.of(m).match(route)?.page?.page ?: NNTabMatch.pathOf(route)]
    }

    /** Main: a navigation to `route` (NNNavigator.open: push, replace, a segment, a tab); `depth`: the first segment it
     *  does not share with the page it leaves (0: none). */
    fun start(bundle: NNBundle, route: String, depth: Int) {
        mark = null // (one navigation at a time: a later one leaves the screen another waits for)
        val (key, ready) = rule(bundle, route) ?: return
        if (key == "home") return // the launch's mark (a later visit would replace it)
        val up = lastTouchUp
        NNBenchMarker.markScreenStart(key, if (up > 0 && SystemClock.uptimeMillis() - up < 1000) up.toDouble() else null)
        mark = Mark(route, depth, key, ready)
        // after the navigation's own nn-core tasks (posted once `open` returned): a screen whose content is there already
        // (a tab's kept stack, a kept segment) is ready now; another one when `show` or its islands' mount says so
        main.post { NNCore.post { NNNavigator.top?.let { update(it) } } }
    }

    /** nn-core: `screen` showed a payload or mounted its islands: the mark is ready once its rule holds, on the first
     *  frame after main applied what nn-core sent so far. */
    fun update(screen: NNScreen) {
        val m = mark ?: return
        if (m.done || screen.route != m.route || screen.source == "none" || screen.source == "loading") return
        if ("complete" in m.ready && screen.payload?.let { complete(it, m.depth) } != true) return
        if ("islands" in m.ready && NNIslands.mountsPending(screen)) return
        m.done = true
        screen.afterApplied(Runnable {
            Choreographer.getInstance().postFrameCallback {
                if (mark === m) { mark = null; NNBenchMarker.markScreenReady(m.key) } // (not a navigation it was left for)
            }
        })
    }

    /** No hole left in what the navigation shows: the segment at `depth` (the layouts above are the page left's, a
     *  shell's holes there do not count), else the whole payload (iOS NNPage.completes). */
    private fun complete(p: NNRoutePayload, depth: Int): Boolean =
        if (depth > 0 && NNIntercepts.slotNode(p.tree, "children", depth) != null) NNRoutes.isComplete(p, depth)
        else !p.isFallback && p.isComplete && p.isPartial != true

    /** Main, on the launch's content-ready frame: `home`, when the launch route has it. */
    fun launched(screen: NNScreen?) {
        if (screen != null && rule(screen.bundle, screen.route)?.first == "home") NNBenchMarker.markScreenReady("home")
    }
}
