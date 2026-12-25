// Where an element comes from (SPEC §13.3), the twin of ios/Runtime/Inspector/NNInspectorSource.swift: the JSX that
// created it and its owner components, from the server component that rendered the page down to the client component,
// each with file:line.
// * Server components: React's debug info for dev payloads (NNDebugChannel, flight/FlightDebugSlots). Stack frames point
//   into next dev's compiled server chunks; next dev's own `/__nextjs_original-stack-frames` maps them to the source, the
//   way its error overlay does (`requestBody` / `record`: the caller posts it off nn-core, automation/NNInspect).
// * Client components: the islands runtime's fibers (runtime/dev/inspect.js), read by automation/NNInspect.
// Paths are relative to the Next project (absolute outside it). Debug builds only; no android.* (the JVM tests run it).

package dev.nextnative.dev

import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON

object NNInspectorSource {
    class Location(val file: String, val line: Long, val column: Long) {
        val json: Map<String, Any?> get() = linkedMapOf("file" to file, "line" to line, "column" to column)
        companion object {
            fun from(v: Any?): Location? {
                val o = NNJSON.asObject(v) ?: return null
                val file = o["file"] as? String ?: return null
                if (file.isEmpty()) return null
                // parsed JSON has Doubles, a record built here (the in-app panel's) Longs
                fun n(v: Any?) = if (v is Double) NNJSON.asInt(v) else (v as? Number)?.toLong()
                return Location(file, n(o["line"]) ?: 1L, n(o["column"]) ?: 1L)
            }
        }
    }

    class Owner(
        val name: String,
        /** `Server` / `Prerender` (React's environment name) or `Client`. */
        val env: String,
        /** The file the component is written in. */
        val file: String? = null,
        /** Server components: the function's location. */
        val defined: Location? = null,
        /** The JSX that rendered it, in its owner. */
        var rendered: Location? = null,
        /** Next.js internals and node_modules (ignore-listed by next dev). */
        val library: Boolean = false,
    ) {
        val json: Map<String, Any?> get() {
            val o = LinkedHashMap<String, Any?>()
            o["name"] = name
            o["env"] = env
            file?.let { o["file"] = it }
            defined?.let { o["defined"] = it.json }
            rendered?.let { o["rendered"] = it.json }
            if (library) o["library"] = true
            return o
        }
    }

    class Result {
        /** The JSX that created the element (or the nearest element with debug info, see `from`). */
        var element: Location? = null
        val owners = ArrayList<Owner>()
        /** Set when the element had no debug info of its own and these are its ancestor's (`<p.class>`). */
        var from: String? = null
        val notes = ArrayList<String>()

        val json: Map<String, Any?> get() {
            val o = LinkedHashMap<String, Any?>()
            o["owners"] = owners.map { it.json }
            element?.let { o["element"] = it.json }
            from?.let { o["from"] = it }
            if (notes.isNotEmpty()) o["notes"] = notes
            return o
        }
    }

    /** One frame of a React debug stack: `[function, file, line, column, enclosing line, enclosing column, async]`. */
    class Frame(val name: String, val file: String, val line: Long, val column: Long, val enclosingLine: Long, val enclosingColumn: Long) {
        fun key(enclosing: Boolean) = key(file, if (enclosing) enclosingLine else line, if (enclosing) enclosingColumn else column)

        companion object {
            fun from(v: Any?): Frame? {
                val a = NNJSON.asList(v) ?: return null
                if (a.size < 4) return null
                val file = a[1] as? String ?: return null
                if (file.isEmpty()) return null
                fun n(i: Int) = if (i < a.size) (a[i] as? Number)?.toLong() ?: 0L else 0L
                return Frame(a[0] as? String ?: "", file, n(2), n(3), n(4), n(5))
            }
        }
    }

    class Mapped(val location: Location, val ignored: Boolean)
    /** A frame to map: next dev's compiled position. */
    class Wanted(val file: String, val line: Long, val column: Long, val name: String) { val key get() = key(file, line, column) }

    /** Mapped frames by compiled position (null: next dev could not map it). Any thread. */
    private val mapped = HashMap<String, Mapped?>()

    @Volatile var channel: NNDebugChannel? = null

    private class Chain(val stack: List<Frame>, val owners: List<Pair<Map<String, Any?>, List<Frame>>>)

    private fun chain(debug: Map<String, String>): Chain {
        val channel = channel ?: return Chain(emptyList(), emptyList())
        val r = debug["r"] ?: ""
        val stack = frames(channel.deref("$" + (debug["s"] ?: ""), r))
        val owners = ArrayList<Pair<Map<String, Any?>, List<Frame>>>()
        var info = channel.deref("$" + (debug["o"] ?: ""), r)
        while (owners.size < 64) {
            val o = NNJSON.asObject(info) ?: break
            owners.add(o to frames(channel.deref(o["stack"], r)))
            info = channel.deref(o["owner"], r)
        }
        return Chain(stack, owners)
    }

    private fun frames(v: Any?): List<Frame> = (NNJSON.asList(v) ?: emptyList()).mapNotNull { Frame.from(it) }

    private fun key(file: String, line: Long, column: Long) = "$file:$line:$column"

    /** The frames `resolve` shows for this `$nnDebug` (`{r, o, s}`) that are not mapped yet, one per position. */
    fun unmapped(debug: Map<String, String>): List<Wanted> {
        val c = chain(debug)
        val wanted = LinkedHashMap<String, Wanted>()
        fun want(f: Frame?, enclosing: Boolean) {
            f ?: return
            val w = Wanted(f.file, if (enclosing) f.enclosingLine else f.line, if (enclosing) f.enclosingColumn else f.column, f.name)
            wanted.putIfAbsent(w.key, w)
        }
        want(c.stack.firstOrNull(), false)
        want(c.stack.firstOrNull(), true)
        for ((_, s) in c.owners) { want(s.firstOrNull(), false); want(s.firstOrNull(), true) }
        synchronized(mapped) { return wanted.values.filter { !mapped.containsKey(it.key) } }
    }

    /** next dev's error-overlay endpoint body (`POST /__nextjs_original-stack-frames`) for `todo`. */
    fun requestBody(todo: List<Wanted>): String = NNJSONWriter.write(linkedMapOf(
        "frames" to todo.map { linkedMapOf("file" to it.file, "methodName" to it.name, "line1" to it.line, "column1" to it.column, "arguments" to emptyList<Any?>()) },
        "isServer" to true, "isEdgeServer" to false, "isAppDirectory" to true,
    ))

    /** Keeps next dev's answer to `requestBody(todo)` (one result per frame, in order); anything else maps nothing. */
    fun record(todo: List<Wanted>, response: ByteArray) {
        val results = try { NNJSON.asList(NNJSON.parse(response)) } catch (e: Exception) { null }
        if (results == null || results.size != todo.size) return
        synchronized(mapped) {
            for ((w, r) in todo.zip(results)) {
                val o = NNJSON.asObject(r)
                val frame = NNJSON.asObject(NNJSON.asObject(o?.get("value"))?.get("originalStackFrame"))
                val file = frame?.get("file") as? String
                if (o?.get("status") != "fulfilled" || file == null) { mapped[w.key] = null; continue }
                mapped[w.key] = Mapped(Location(file, NNJSON.asInt(frame["line1"]) ?: 1L, NNJSON.asInt(frame["column1"]) ?: 1L),
                    frame["ignored"] as? Boolean ?: false)
            }
        }
    }

    /** Adds the server half to `result` (its client half, if any, already in it): the element's JSX and its server
     *  owners from `debug` (`{r, o, s}`), with the frames mapped so far. `island`: `debug` is the island element's, whose
     *  root component (the last client owner) it rendered. `devServer`: false when nothing could map the frames. */
    fun server(result: Result, debug: Map<String, String>, island: Boolean, devServer: Boolean) {
        val c = chain(debug)
        if (c.owners.isEmpty() && c.stack.isEmpty()) {
            result.notes.add("React's debug rows for this payload have not arrived (next dev sends them on its HMR socket)")
            return
        }
        fun at(f: Frame?, enclosing: Boolean): Mapped? = f?.let { synchronized(mapped) { mapped[it.key(enclosing)] } }
        val created = at(c.stack.firstOrNull(), false)
        if (island && result.owners.isNotEmpty()) {
            val root = result.owners.last()
            root.rendered = created?.location ?: root.rendered
        } else {
            result.element = created?.location
        }
        var below = c.stack.firstOrNull() // the frame inside each owner's function that created the element below it
        for ((info, stack) in c.owners) {
            val defined = at(below, true)
            val rendered = at(stack.firstOrNull(), false)
            // React drops ignore-listed frames (Next.js, node_modules): no frame inside it means a library component
            result.owners.add(Owner(info["name"] as? String ?: "Anonymous", info["env"] as? String ?: "Server",
                defined?.location?.file, defined?.location, rendered?.location, defined?.ignored ?: (below == null)))
            below = stack.firstOrNull()
        }
        // created inside a library component (next/link's server LinkComponent): its JSX is where the app rendered that
        if (result.element == null && !island) {
            result.owners.firstOrNull { it.library && it.rendered != null }?.let { user ->
                result.element = user.rendered
                result.notes.add("created inside ${user.name} (a library component): JSX is where the app renders it")
            }
        }
        if (!devServer) result.notes.add("no dev server to map server frames")
    }
}
