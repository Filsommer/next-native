// getUserMedia({ audio }) + MediaRecorder's native half on Android (src/runtime/web/media-recorder.js: the API lives
// there), the twin of ios/Runtime/JS/Web/iOS/NNRecorder.swift. `__nnWeb.mic(op, arg, callback)`:
//   "state" → "granted" | "denied" | "prompt" (RECORD_AUDIO; "denied" when the manifest lacks it, i.e. no
//   next-native.config.json `permissions.microphone`, or after the user said no: remembered as geolocation does);
//   "ask" → the system dialog, resolves "granted" | "denied"; "start" (arg: bits per second) → the framework
//   MediaRecorder, MIC, MPEG-4 / AAC 44.1 kHz mono into cacheDir/nn-rec/rec-<uuid>.m4a (NNBlobURLs.recordings:
//   __nnWeb.readFile reads there; not nn-files, which the file input empties at its first pick); "pause" / "resume" /
//   "stop" (arg: the start's callback id; another start's is ignored, so a refused recorder cannot end the one
//   recording; "" from older JS: the one recording); "stop" resolves {path, size} (path "" when nothing was recorded:
//   the framework's stop() throws then). While a level meter's capture is open (NNAudioCapture below) the clip is
//   encoded from its samples instead (NNAacWriter: AAC-LC 48 kHz mono, MediaCodec + MediaMuxer): one AudioRecord holds
//   the microphone (two captures at once left the framework recorder's clip empty on the emulator; the clip also starts
//   at start(), the microphone being open already). One recording at a time (a second start: NotReadableError). A recorder error while recording:
//   __nnWebEvent("mic", {error}); the page's recorder then stops. Main thread.

package dev.nextnative.js

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import dev.nextnative.app.NNPermissions
import dev.nextnative.model.NNAudioBitRate
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID

object NNRecorder {
    private const val TAG = "next-native"
    private const val RECORD = Manifest.permission.RECORD_AUDIO
    private const val PREFS = "nn-permissions"
    private const val DENIED = "microphone-denied"
    private var recorder: MediaRecorder? = null
    private var writer: NNAacWriter? = null // the recording while the capture is open (NNAudioCapture: one AudioRecord)
    /** Main thread: the platform's recorder holds the microphone (a capture opened now waits for its end). */
    val platformRecording get() = recorder != null
    private var file: File? = null
    private var owner = "" // the recording's start callback id
    @Volatile private var declaredCache: Boolean? = null

    /** Any thread. */
    fun state(c: Context?): String {
        c ?: return "denied"
        if (!declared(c)) return "denied"
        if (c.checkSelfPermission(RECORD) == PackageManager.PERMISSION_GRANTED) return "granted"
        return if (c.getSharedPreferences(PREFS, 0).getBoolean(DENIED, false)) "denied" else "prompt"
    }

    private fun declared(c: Context): Boolean = declaredCache ?: try {
        @Suppress("DEPRECATION")
        c.packageManager.getPackageInfo(c.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions?.contains(RECORD) == true
    } catch (e: Exception) { false }.also { declaredCache = it }

    fun run(c: Context?, op: String, arg: String, id: String, event: (String) -> Unit, done: (String?, String) -> Unit) {
        c ?: return done("NotReadableError", "Could not start audio source")
        val mine = (recorder != null || writer != null) && (arg.isEmpty() || arg == owner)
        when (op) {
            "ask" -> {
                if (!declared(c)) {
                    Log.w(TAG, "getUserMedia({audio}) needs \"permissions\": {\"microphone\": \"<why the app records>\"} in next-native.config.json (no RECORD_AUDIO: NotAllowedError)")
                    return done(null, "denied")
                }
                NNPermissions.request(arrayOf(RECORD)) { answers ->
                    val ok = answers[RECORD] == true
                    // no answer (no activity, an interrupted prompt) is not a denial
                    if (answers.isNotEmpty()) c.getSharedPreferences(PREFS, 0).edit().putBoolean(DENIED, !ok).apply()
                    done(null, if (ok) "granted" else "denied")
                }
            }
            "start" -> {
                if (state(c) != "granted") return done("NotAllowedError", "Permission denied")
                if (recorder != null || writer != null) return done("NotReadableError", "next-native records one clip at a time")
                val f = File(NNBlobURLs.recordings(c), "rec-${UUID.randomUUID()}.m4a")
                // a level meter's capture is open: the clip is encoded from its samples (two captures of the microphone
                // at once leave the platform recorder's clip empty on the emulator:)
                if (NNAudioCapture.live) {
                    val w = try { NNAacWriter(f, NNAudioCapture.RATE, NNAudioBitRate.of(arg)) } catch (e: Exception) {
                        Log.w(TAG, "MediaRecorder could not start the encoder: $e")
                        f.delete()
                        return done("NotReadableError", "Could not start audio source")
                    }
                    writer = w
                    NNAudioCapture.sink = w
                    file = f
                    owner = id
                    return done(null, "")
                }
                @Suppress("DEPRECATION") val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(c) else MediaRecorder()
                try {
                    r.setAudioSource(MediaRecorder.AudioSource.MIC)
                    r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                    r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                    r.setAudioSamplingRate(44100)
                    r.setAudioChannels(1)
                    r.setAudioEncodingBitRate(NNAudioBitRate.of(arg)) // (-1 threw: NotReadableError)
                    r.setOutputFile(f.path)
                    r.setOnErrorListener { _, what, extra -> event("{\"error\":\"The recording failed ($what, $extra)\"}") }
                    r.prepare()
                    r.start()
                } catch (e: Exception) {
                    Log.w(TAG, "MediaRecorder could not start the microphone: $e")
                    r.release()
                    f.delete()
                    return done("NotReadableError", "Could not start audio source")
                }
                recorder = r
                file = f
                owner = id
                done(null, "")
            }
            "pause" -> if (mine) { writer?.paused = true; try { recorder?.pause() } catch (e: IllegalStateException) {} }
            "resume" -> if (mine) { writer?.paused = false; try { recorder?.resume() } catch (e: IllegalStateException) {} }
            "stop" -> {
                val w = writer?.takeIf { mine }
                if (w != null) {
                    val f = file!!
                    writer = null
                    file = null
                    NNAudioCapture.sink = null
                    val ok = w.finish()
                    if (!ok) f.delete()
                    NNAudioCapture.recordingEnded(c)
                    return done(null, org.json.JSONObject().put("path", if (ok) f.path else "").put("size", if (ok) f.length() else 0L).toString())
                }
                val r = recorder?.takeIf { mine } ?: return done(null, "")
                val f = file!!
                recorder = null
                file = null
                val ok = try { r.stop(); true } catch (e: RuntimeException) { false } // (nothing recorded yet)
                r.release()
                if (!ok) f.delete()
                NNAudioCapture.recordingEnded(c)
                done(null, org.json.JSONObject().put("path", if (ok) f.path else "").put("size", if (ok) f.length() else 0L).toString())
            }
        }
    }
}

/** AAC-LC in MPEG-4 from the capture's float samples (MediaCodec + MediaMuxer): the recording while a level meter's
 *  capture holds the microphone. feed: the capture thread; finish: main (both synchronized). */
class NNAacWriter(file: File, private val rate: Int, bitsPerSecond: Int) {
    private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    private val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    private val info = MediaCodec.BufferInfo()
    private var track = -1
    private var frames = 0L
    @Volatile var paused = false

    init {
        val f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 1)
        f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        f.setInteger(MediaFormat.KEY_BIT_RATE, bitsPerSecond)
        f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
        try { codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE); codec.start() } catch (e: Exception) { codec.release(); muxer.release(); throw e }
    }

    @Synchronized fun feed(buf: FloatArray, n: Int) {
        if (paused || frames < 0) return
        var i = 0
        var tries = 0
        while (i < n && tries++ < 100) {
            val idx = codec.dequeueInputBuffer(5_000)
            if (idx < 0) { drain(false); continue }
            val input = codec.getInputBuffer(idx)!!.order(ByteOrder.LITTLE_ENDIAN)
            input.clear()
            val count = minOf(n - i, input.remaining() / 2)
            for (k in 0 until count) input.putShort((buf[i + k].coerceIn(-1f, 1f) * 32767f).toInt().toShort())
            codec.queueInputBuffer(idx, 0, count * 2, frames * 1_000_000L / rate, 0)
            frames += count
            i += count
            drain(false)
        }
    }

    private fun drain(end: Boolean) {
        for (tries in 0 until 400) {
            val o = codec.dequeueOutputBuffer(info, if (end) 10_000 else 0)
            if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { track = muxer.addTrack(codec.outputFormat); muxer.start() }
            else if (o >= 0) {
                if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) info.size = 0
                if (info.size > 0 && track >= 0) muxer.writeSampleData(track, codec.getOutputBuffer(o)!!, info)
                codec.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
            } else if (!end) return
        }
    }

    /** The clip finished: true when it holds audio. */
    @Synchronized fun finish(): Boolean {
        val wrote = frames > 0
        try {
            val idx = codec.dequeueInputBuffer(100_000)
            if (idx >= 0) codec.queueInputBuffer(idx, 0, 0, frames * 1_000_000L / rate, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            drain(true)
        } catch (e: Exception) { Log.w("next-native", "MediaRecorder: the encoder stopped: $e") }
        frames = -1
        try { codec.stop() } catch (e: Exception) {}
        codec.release()
        val ok = try { if (track >= 0) { muxer.stop(); true } else false } catch (e: Exception) { false }
        muxer.release()
        return ok && wrote
    }
}

/** The microphone's samples for web-audio.js' analysers (`__nnWeb.audio(op, n)`), the twin of iOS's NNAudioCapture
 *  (JS/Web/iOS/NNRecorder.swift): AudioRecord (MIC, 48 kHz mono float) on its own thread into a ring of the latest 32,768
 *  samples (AnalyserNode's largest fftSize), which get…Data reads synchronously (nn-core). "rate" → 48000; "open" /
 *  "close" (main thread; RECORD_AUDIO granted: getUserMedia's; a recording started meanwhile encodes from these samples,
 *  NNAacWriter, and keeps the capture until its stop; an open during the framework recorder's recording waits for its end);
 *  "read" n → bytes: frames captured so far (float64) + the latest n samples (float32, little-endian). Test builds
 *  (debuggable, `--es NNTestAudio tone:440,ramp:2,repeat`, model/NNTestTone.kt; `--ez NNTestMicTone true` = a 1 kHz tone
 *  ramping 0 → 0.8 over 3 s, then held): the tone instead of the microphone (an emulator records silence). */
object NNAudioCapture {
    const val RATE = 48000
    private const val SIZE = 32768
    private val ring = FloatArray(SIZE)
    private var frames = 0L // samples written so far (ring's lock)
    @Volatile private var thread: Thread? = null
    @Volatile var tone: dev.nextnative.model.NNTestTone? = null
    /** The recording encoded from these samples (NNRecorder: while the capture is open). */
    @Volatile var sink: NNAacWriter? = null
    private var wanted = false // main: JS has the capture open
    /** Main: the capture runs (it keeps running for a recording after JS closed it). */
    val live get() = thread != null

    fun read(n: Int): ByteArray {
        val count = n.coerceIn(0, SIZE)
        val out = ByteBuffer.allocate(8 + 4 * count).order(ByteOrder.LITTLE_ENDIAN)
        synchronized(ring) {
            out.putDouble(frames.toDouble())
            for (i in 0 until count) { val f = frames - count + i; out.putFloat(if (f >= 0) ring[(f % SIZE).toInt()] else 0f) }
        }
        return out.array()
    }

    private fun write(buf: FloatArray, count: Int) = synchronized(ring) {
        for (i in 0 until count) ring[((frames + i) % SIZE).toInt()] = buf[i]
        frames += count
    }

    /** Main thread (as close / recordingEnded). A capture opened while the platform's recorder records waits for its
     *  end (two captures at once leave that clip empty on the emulator). */
    fun open(c: Context?) {
        wanted = true
        if (thread != null || NNRecorder.platformRecording) return
        if (tone == null && NNRecorder.state(c) != "granted") return
        synchronized(ring) { frames = 0; ring.fill(0f) }
        val t = Thread({ val g = tone; if (g != null) tone(g) else capture() }, "nn-audio-capture")
        thread = t
        t.start()
    }

    fun close() { // (the thread sees it and releases the AudioRecord; a recording from it keeps it until its stop)
        wanted = false
        if (sink == null) thread = null
    }

    /** A recording ended: a capture JS closed meanwhile stops, one it opened meanwhile starts. */
    fun recordingEnded(c: Context?) { if (!wanted) thread = null else if (thread == null) open(c) }

    private fun capture() {
        val me = Thread.currentThread()
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        val r = try {
            @Suppress("MissingPermission")
            AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT, maxOf(min, 4 * 4096))
        } catch (e: Exception) { Log.w("next-native", "AudioContext could not open the microphone: $e"); return }
        if (r.state != AudioRecord.STATE_INITIALIZED) { Log.w("next-native", "AudioContext could not open the microphone"); r.release(); return }
        val buf = FloatArray(960) // 20 ms
        try {
            r.startRecording()
            while (thread === me) { val n = r.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING); if (n > 0) { write(buf, n); sink?.feed(buf, n) } else if (n < 0) break }
        } catch (e: Exception) { Log.w("next-native", "AudioContext: the microphone stopped: $e") }
        try { r.stop() } catch (e: Exception) {}
        r.release()
    }

    /** Test builds: the tone, by the clock (a late wake writes what it missed). */
    private fun tone(g: dev.nextnative.model.NNTestTone) {
        val me = Thread.currentThread()
        val start = System.nanoTime()
        var written = 0L
        while (thread === me) {
            val due = (System.nanoTime() - start) * RATE / 1_000_000_000L
            if (due > written) {
                val n = (due - written).toInt().coerceAtMost(SIZE)
                val buf = FloatArray(n) { i -> g.sample(written + i, RATE) }
                write(buf, n)
                sink?.feed(buf, n)
                written = due
            }
            Thread.sleep(20)
        }
    }
}
