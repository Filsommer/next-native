// nn-core: one thread with a 16 MB stack (the Flight reader and tree builder recurse
// per nesting level) and a Looper. It owns the bundle, the parsed payloads, the native DOM, the cascade, Yoga, grid,
// tables and text layout; main only applies the mount transactions it posts.

package dev.nextnative.app

import android.os.Handler
import android.os.Looper
import android.os.Process
import dev.nextnative.flight.FlightStack
import java.util.concurrent.CountDownLatch

object NNCore {
    @Volatile private var handler: Handler? = null
    private val ready = CountDownLatch(1)
    private var started = false

    @Synchronized
    fun start() {
        if (started) return
        started = true
        Thread(null, {
            Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY) // the first frame waits for this thread
            FlightStack.markCurrentThread() // 16 MB stack: Flight parses in place instead of spawning a thread per parse
            Looper.prepare()
            handler = Handler(Looper.myLooper()!!)
            ready.countDown()
            Looper.loop()
        }, "nn-core", 16L shl 20).start()
    }

    private fun h(): Handler {
        handler?.let { return it }
        start()
        ready.await()
        return handler!!
    }

    // Lane 0 stays on one Handler. No front-of-queue posts: a picker, a route
    // change or an IME edit posted on another thread can precede a submit.
    fun post(r: Runnable) { h().post(r) }
    fun post(block: () -> Unit) { h().post(block) }
    fun postInput(block: () -> Unit) = post(block)

    fun postDelayed(r: Runnable, ms: Long) { h().postDelayed(r, ms) }
    fun removeCallbacks(r: Runnable) { h().removeCallbacks(r) }

    // One network FIFO, including fetch responses and socket handshakes. Post
    // the first delivery immediately. Keep it at the head until it finishes so
    // even a burst arriving during JS yields to ready input between deliveries.
    // No display callbacks: network progress must not depend on drawing a frame.
    private val network = ArrayDeque<() -> Unit>()

    fun postNetwork(block: () -> Unit) {
        synchronized(network) {
            network.addLast(block)
            if (network.size == 1) post(::deliverNetwork)
        }
    }

    private fun deliverNetwork() {
        val task = synchronized(network) { network.first() }
        try { task() } finally {
            synchronized(network) {
                network.removeFirst()
                if (network.isNotEmpty()) post(::deliverNetwork)
            }
        }
    }

    internal var inStream = false
        private set

    fun postStream(block: () -> Unit) = postNetwork {
        inStream = true
        try { block() } finally { inStream = false }
    }

    val isCurrent: Boolean get() = handler?.looper?.thread === Thread.currentThread()
}
