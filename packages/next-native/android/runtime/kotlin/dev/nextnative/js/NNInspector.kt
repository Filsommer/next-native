// The Chrome DevTools Protocol transport for an engine with a debugger (Hermes from the debugOptimized AAR,
// NN_HERMES_VARIANT=debugOptimized): a socket on the device's loopback (`--ez NNInspector true`, port 3852), one CDP
// message per line in each direction. The Mac reaches it through `adb forward tcp:<port> tcp:3852`;
// `next-native dev android` lists it as the companion's JavaScript debugger target (Chrome DevTools, VS Code), and
// serves it standalone and is also a CLI client.
// Dev builds only: a release shell has no debugger. In dev the engine is replaced when
// islands.js changes: the socket stays, the connected client is dropped (DevTools reconnects to the new engine).

package dev.nextnative.js

import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.Writer
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket

object NNInspector {
    private const val TAG = "next-native-js"
    private val lock = Any()
    private var out: Writer? = null
    private var client: Socket? = null
    @Volatile private var engine: NNJSEngine? = null
    private var serving = false

    fun start(engine: NNJSEngine, port: Int = 3852): Boolean {
        if (!engine.inspectorStart()) {
            Log.i(TAG, "inspector: ${NNJSEngine.engineName} has no debugger in this build")
            return false
        }
        engine.inspectorListener = { json -> send(json) }
        val replaced = synchronized(lock) {
            val had = this.engine != null
            this.engine = engine
            if (had) { try { client?.close() } catch (e: Exception) {} } // its session belonged to the old engine
            val start = !serving
            serving = true
            if (start) Thread({ serve(port) }, "nn-inspector").apply { isDaemon = true }.start()
            had
        }
        Log.i(TAG, if (replaced) "inspector: a new engine (reconnect the debugger)" else "inspector: CDP on 127.0.0.1:$port (adb forward tcp:$port tcp:$port)")
        return true
    }

    private fun serve(port: Int) {
        try {
            ServerSocket(port, 1, InetAddress.getByName("127.0.0.1")).use { server ->
                while (true) {
                    val socket = server.accept()
                    synchronized(lock) { client = socket; out = socket.getOutputStream().bufferedWriter(Charsets.UTF_8) }
                    Log.i(TAG, "inspector: client connected")
                    try {
                        BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8)).use { r ->
                            while (true) { val line = r.readLine() ?: break; if (line.isNotBlank()) engine?.inspectorCommand(line) }
                        }
                    } catch (e: Exception) {
                    }
                    synchronized(lock) { if (client === socket) { out = null; client = null } }
                    socket.close()
                    Log.i(TAG, "inspector: client gone")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "inspector: $e")
            synchronized(lock) { serving = false }
        }
    }

    private fun send(json: String) {
        synchronized(lock) {
            val w = out ?: return
            try { w.write(json); w.write("\n"); w.flush() } catch (e: Exception) { out = null }
        }
    }
}
