// devicemotion / deviceorientation's native half on Android, the twin of ios/Runtime/JS/Web/iOS/NNMotion.swift
// (src/runtime/web/motion.js: events, Euler angles, rounding live there). `__nnWeb.motion(op, kinds)`: "info" → JSON
// {gate: false (Chrome's requestPermission answers "granted"), declared: true, sensors, interval: 16}; "start" with kinds ⊆ "moO";
// "stop". The framework SensorManager, the sensors Chrome reads (services/device/generic_sensor): linear acceleration
// (a), the accelerometer (g, with gravity), the gyroscope (r, rad/s → deg/s), the game rotation vector (q: relative,
// for deviceorientation) and the rotation vector (Q: against magnetic north, for deviceorientationabsolute), each
// registered at 60 Hz only while its event is listened to. Like Chrome's event pump, a 60 Hz timer on main
// sends the latest readings: `__nnWebEvent("motion", {a, g, r, q, Q})`, the first once every registered sensor has
// reported (Chrome sends no event with null fields from a sensor that is only starting; at most HOLD ticks, for a
// sensor that never reports). One sample at a time on its way to nn-core: a tick while one is still queued replaces
// it (a slow listener sees the newest reading next, as in Chrome and on iOS, not a backlog).
// Paused while the activity is stopped (NNWebBridge.emitLifecycle). No permission (none below 200 Hz).

package dev.nextnative.js

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicReference
import dev.nextnative.app.NNCore

class NNMotion(private val context: Context?, private val callJS: (String, Array<Any?>) -> Unit) : SensorEventListener {
    private val main = Handler(Looper.getMainLooper())
    private val sensors by lazy { context?.getSystemService(Context.SENSOR_SERVICE) as? SensorManager }
    private var kinds = "" // main: what JS listens to
    private var stopped = false // main: the activity is in the background
    private var registered = HashSet<Int>()
    private val latest = HashMap<Int, FloatArray>()
    private var held = 0 // main: ticks held back while a registered sensor has not reported yet
    private val queued = AtomicReference<String?>(null) // the sample on its way to nn-core, if any

    private val types: Map<Char, Int> = mapOf('a' to Sensor.TYPE_LINEAR_ACCELERATION, 'g' to Sensor.TYPE_ACCELEROMETER,
        'r' to Sensor.TYPE_GYROSCOPE, 'q' to Sensor.TYPE_GAME_ROTATION_VECTOR, 'Q' to Sensor.TYPE_ROTATION_VECTOR)

    /** nn-core (NNWebBridge "motion"). */
    fun call(args: Array<Any?>): Any? = when (args.getOrNull(0)) {
        "info" -> NNJSONWriter.write(mapOf("gate" to false, "declared" to true, "interval" to 16.0,
            "sensors" to types.filter { sensors?.getDefaultSensor(it.value) != null }.keys.joinToString("")))
        "start" -> { val k = args.getOrNull(1) as? String ?: ""; main.post { kinds = k; apply() }; null }
        "stop" -> { main.post { kinds = ""; apply() }; null }
        else -> null
    }

    /** main (NNWebBridge.emitLifecycle): "stop" pauses the sensors, "start" resumes them. */
    fun lifecycle(event: String) {
        if (event == "stop" || event == "start") main.post { stopped = event == "stop"; apply() }
    }

    private var nextAt = 0.0 // the pump's next tick (uptime ms): a fixed 60 Hz grid, as Chrome's timer, without drift
    private val pump = object : Runnable {
        override fun run() {
            if (registered.isEmpty()) return
            emit()
            val now = android.os.SystemClock.uptimeMillis().toDouble()
            nextAt = if (nextAt + PERIOD < now) now + PERIOD else nextAt + PERIOD
            main.postAtTime(this, nextAt.toLong())
        }
    }
    private companion object { const val PERIOD = 1000.0 / 60; const val HOLD = 30 }

    /** The sensors the listened kinds need, registered or unregistered; the pump runs while any is. */
    private fun apply() {
        val sm = sensors ?: return
        val want = HashSet<Int>()
        if (!stopped) {
            if ('m' in kinds) want += listOf(Sensor.TYPE_LINEAR_ACCELERATION, Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE)
            if ('o' in kinds) want += Sensor.TYPE_GAME_ROTATION_VECTOR
            if ('O' in kinds) want += Sensor.TYPE_ROTATION_VECTOR
        }
        val was = registered.isNotEmpty()
        for (type in registered - want) { sm.getDefaultSensor(type)?.let { sm.unregisterListener(this, it) }; latest.remove(type) }
        for (type in want - registered) sm.getDefaultSensor(type)?.let { sm.registerListener(this, it, 16_667, main) }
        if ((want - registered).isNotEmpty()) held = 0
        registered = HashSet(want.filter { sm.getDefaultSensor(it) != null })
        if (registered.isNotEmpty() && !was) { nextAt = android.os.SystemClock.uptimeMillis() + PERIOD; main.postAtTime(pump, nextAt.toLong()) }
        if (registered.isEmpty()) main.removeCallbacks(pump)
    }

    override fun onSensorChanged(event: SensorEvent) {
        if (event.sensor.type in registered) latest[event.sensor.type] = event.values.copyOf()
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    private fun emit() {
        if (registered.any { it !in latest } && held++ < HOLD) return
        val sample = HashMap<String, Any?>()
        fun vec(type: Int, scale: Double = 1.0) = latest[type]?.let { v -> listOf(v[0] * scale, v[1] * scale, v[2] * scale) }
        fun quat(type: Int) = latest[type]?.let { v ->
            // values: x, y, z (· sin θ/2) and, from API 18, w (cos θ/2)
            val w = if (v.size > 3) v[3].toDouble() else Math.sqrt(maxOf(0.0, 1.0 - v[0] * v[0] - v[1] * v[1] - v[2] * v[2]))
            listOf(v[0].toDouble(), v[1].toDouble(), v[2].toDouble(), w)
        }
        if ('m' in kinds) {
            vec(Sensor.TYPE_LINEAR_ACCELERATION)?.let { sample["a"] = it }
            vec(Sensor.TYPE_ACCELEROMETER)?.let { sample["g"] = it }
            vec(Sensor.TYPE_GYROSCOPE, 180 / Math.PI)?.let { sample["r"] = it }
        }
        if ('o' in kinds) quat(Sensor.TYPE_GAME_ROTATION_VECTOR)?.let { sample["q"] = it }
        if ('O' in kinds) quat(Sensor.TYPE_ROTATION_VECTOR)?.let { sample["Q"] = it }
        if (sample.isEmpty()) return
        if (queued.getAndSet(NNJSONWriter.write(sample)) != null) return // the queued post sends this one
        NNCore.post { queued.getAndSet(null)?.let { callJS("__nnWebEvent", arrayOf("motion", it)) } }
    }
}
