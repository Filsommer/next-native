// The native Lottie player of an element (SPEC §4.9.3), the twin of ios/Runtime/DOM/NNLottieHost.swift: the `lottie` op
// of the lottie-web / dotlottie-web shims (src/runtime/shims/lottie-player.js) on a view in the element's box (the
// container <div> lottie-web would draw its <svg> in, dotLottie's <canvas>). The element gets an NNOverride (a NATIVE
// box: the view fills it, its auto sides from the view's measurement, one frame late as every override's); the player
// is android/lottie/NNLottieView.kt, compiled into the shell with lottie-android only for an app that depends on a
// Lottie engine (src/cli/lottie.ts), found by name as app/NNSplash finds the splash's. Without it `load` answers
// `unlinked` (the shim warns once).
//
// Threads: the op runs on nn-core (the JS thread); the player answers there (a JSON animation is parsed there, its
// numbers known at once) and plays on main. Its events reach the element as `nnLottie` (non-bubbling, `detail`).

package dev.nextnative.render

import android.content.Context
import android.view.View
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.modules.NNProps

/** The player (android/lottie/NNLottieView.kt): made on nn-core with the functions its events (any thread) and its
 *  size changes (main) go to. */
interface NNLottiePlayer {
    /** nn-core: the op's arguments (`do`: load, play, pause, seek, state, listen) → its answer. */
    fun op(args: Map<String, Any?>): Map<String, Any?>
    /** main: its view, once (the override's). */
    fun view(context: Context): View
    /** nn-core: the element is gone or destroyed it. */
    fun release()
}

object NNLottieHost {
    private val type: Class<*>? by lazy { try { Class.forName("dev.nextnative.lottie.NNLottieView") } catch (_: ClassNotFoundException) { null } }
    private val players = java.util.WeakHashMap<NNElement, NNLottiePlayer>()

    fun op(el: NNElement, document: NNDocument, args: Map<String, Any?>): Map<String, Any?> {
        val what = args["do"]
        players[el]?.takeIf { el.override != null }?.let { player ->
            if (what != "destroy") return player.op(args)
            detach(el, document)
            return emptyMap()
        }
        if (what != "load") return emptyMap()
        val type = type ?: return mapOf("unlinked" to true)
        val send: (Map<String, Any?>) -> Unit = { detail ->
            NNCore.post { if (el.id > 0 && players[el] != null) document.schedule(Runnable { document.dispatch("nnLottie", el, mapOf("detail" to detail), bubbles = false) }) }
        }
        val resized: () -> Unit = { NNCore.post { el.override?.remeasure() } } // an animation by URL loaded: its size
        val player = type.getConstructor(Function1::class.java, Function0::class.java).newInstance(send, resized) as NNLottiePlayer
        val answer = player.op(args)
        players[el] = player
        el.override?.release()
        val factory: dev.nextnative.modules.NNViewComponentFactory = { c, _ -> player.view(c) }
        el.override = NNOverride(el, document, factory, NNProps(emptyMap()))
        changed(el, document)
        return answer
    }

    /** nn-core: `el` left its document (NNDocument.forget): its player goes (a load by URL ends). A removed element's
     *  `destroy` never comes here (React's unmount runs the shims' destroy after the element is gone). */
    fun removed(el: NNElement) { players.remove(el)?.release() }

    private fun detach(el: NNElement, document: NNDocument) {
        players.remove(el)?.release()
        el.override?.release()
        el.override = null
        changed(el, document)
    }

    private fun changed(el: NNElement, document: NNDocument) {
        el.styleDirty = true // its box's kind (NATIVE or its own)
        el.parent?.let { document.contentChanged(it) } ?: document.setNeedsFlush()
    }
}
