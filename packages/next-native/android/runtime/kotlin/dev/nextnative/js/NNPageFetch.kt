// The runtime's own requests to the app's server (route payloads, prefetches, Server Actions) through a page script's
// window.fetch, as Next's router sends them through the window's fetch in Chrome: a bot-protection SDK's session header
// (DataDome's `x-datadome-clientid`), a tracing SDK's `traceparent` reach them too. The twin of
// ios/Runtime/JS/Web/NNPageFetch.swift; src/runtime/web/fetch.js has the JS half ("the runtime's own requests through
// the page's fetch"). Only once a script in the islands' JS context replaced fetch (`host`); else a request goes at
// once, as before (edge-datadome-native-fetch). JS runs on nn-core: the requests wait for it on their network thread.

package dev.nextnative.js

import dev.nextnative.app.NNCore
import dev.nextnative.model.NNJSON
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

object NNPageFetch {
    /** callJS of the JS context whose window.fetch a script replaced (`__nnWeb.pageFetch`, nn-core); null: none. */
    @Volatile var host: ((String, Array<Any?>) -> Unit)? = null
    val wrapped get() = host != null
    /** How long a request waits for the page's fetch to reach the runtime's (a wrapper that awaits something first)
     *  before it goes as it was (iOS: the same). */
    const val PATIENCE_MS = 2000L

    private class Waiting(val headers: List<Pair<String, String>>, val done: (List<Pair<String, String>>, Int?) -> Unit)
    private val waiting = HashMap<Int, Waiting>() // nn-core
    private var nextId = 1 // nn-core

    /** A network thread (never nn-core: JS answers there): the headers the page's fetch ended with and the id naming
     *  the request for [answered]; as they were (id null) when no script replaced fetch or the page's fetch did not
     *  reach the runtime's in time. */
    fun decorate(method: String, url: String, headers: List<Pair<String, String>>): Pair<List<Pair<String, String>>, Int?> {
        if (!wrapped || NNCore.isCurrent) return headers to null
        val latch = CountDownLatch(1)
        var result: Pair<List<Pair<String, String>>, Int?> = headers to null
        NNCore.post {
            val call = host
            if (call == null) { latch.countDown(); return@post }
            val id = nextId++
            waiting[id] = Waiting(headers) { h, page -> result = h to page; latch.countDown() }
            val flat = ArrayList<String>()
            for ((k, v) in headers) { flat.add(k); flat.add(v) }
            call("__nnPageRequestJSON", arrayOf(id.toDouble(), method, url, NNJSONWriter.write(flat)))
            NNCore.postDelayed({ finish(id, null) }, PATIENCE_MS)
        }
        latch.await(PATIENCE_MS + 1000, TimeUnit.MILLISECONDS)
        return result
    }

    /** nn-core (JS: `__nnWeb.pageRequest`): the page's fetch reached the runtime's with these headers (JSON
     *  [name, value, …]); null: it settled without (send the request as it was). */
    fun captured(id: Int, json: String?) {
        val flat = json?.let { (NNJSON.parse(it) as? List<*>)?.map { v -> v as? String ?: "" } }
        if (!finish(id, flat) && flat != null) answered(id, 0, "", emptyList()) // (too late: the page's fetch fails)
    }

    private fun finish(id: Int, flat: List<String>?): Boolean {
        val w = waiting.remove(id) ?: return false
        if (flat == null) { w.done(w.headers, null); return true }
        val added = ArrayList<Pair<String, String>>()
        for (i in 0 until flat.size - 1 step 2) added.add(flat[i] to flat[i + 1])
        // the page's values win; names compared case-insensitively (fetch.js lowercases them)
        val names = added.map { it.first.lowercase() }.toSet()
        w.done(w.headers.filter { it.first.lowercase() !in names } + added, id)
        return true
    }

    /** nn-core (NNWebBridge.dispose: the JS runtime is going, a dev reload, Go's project switch, an OTA adoption): if
     *  its `call` was the host, none now, and its waiting requests go as they were at once. Else the next runtime's
     *  requests asked a JS context that is gone and each waited PATIENCE_MS (skeptic: 2,011-2,040 ms per route request
     *  after a dev reload onto a document without a fetch-replacing script; iOS holds its host weakly). */
    fun dropped(call: (String, Array<Any?>) -> Unit) {
        if (host !== call) return
        host = null
        for (id in waiting.keys.toList()) finish(id, null)
    }

    /** The answer's head for the page's fetch (any thread; status 0: the request failed). Once per id. */
    fun answered(id: Int?, status: Int, url: String, head: List<Pair<String, String>>) {
        if (id == null) return
        val flat = ArrayList<String>()
        for ((k, v) in head) { flat.add(k); flat.add(v) }
        val json = NNJSONWriter.write(flat)
        NNCore.post { host?.invoke("__nnPageResponseJSON", arrayOf(id.toDouble(), status.toDouble(), url, json)) }
    }
}
