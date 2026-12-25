// Web Audio's level-meter subset in native client components: AudioContext,
// createMediaStreamSource(getUserMedia's stream), AnalyserNode with fftSize, frequencyBinCount, min/maxDecibels,
// smoothingTimeConstant and the four get…Data, as the Web Audio spec and Chrome compute them (the latest fftSize
// samples; a Blackman window, an FFT, |X[k]| / N smoothed over time, dB; bytes as Chrome truncates them). The samples
// come from a native capture of the microphone (iOS AVAudioEngine's input tap, Android AudioRecord: mono float PCM in
// a ring buffer), read synchronously by get…Data. Only what meters use: no other node (createGain, createOscillator,
// ScriptProcessor, AudioWorklet are absent: a meter written in a `try` stays flat, as before), no playback (a connect
// to `destination` is accepted and plays nothing: Chrome would play the microphone back), no OfflineAudioContext.
// Unlike Chrome: the capture opens at createMediaStreamSource (Chrome's microphone is open from getUserMedia); the
// platform delivers samples in its own buffers (iOS ~100 ms, Android ~20 ms), so successive reads within one see the
// same data and the frequency data is smoothed once per new buffer (Chrome: once per 128-frame render quantum);
// `sampleRate` is the capture's (the hardware's: 48000 on current phones; an AudioContext({ sampleRate }) is not
// resampled to). A track disabled (`enabled = false`) or stopped reads silence, as Chrome.
// Native (__nnWeb.audio(op, n)): "rate" → the capture's sample rate; "open" / "close" the capture (microphone
// permission granted: getUserMedia's); "read" n → a Uint8Array: frames captured so far (float64) + the latest n samples
// (float32, little-endian; zeros before the first). iOS JS/Web/iOS/NNRecorder.swift (NNAudioCapture), Android
// js/NNRecorder.kt (NNAudioCapture). Test builds only: a tone instead of the microphone (NNTestTone, `NNTestAudio`
// tone[:Hz][,ramp[:s]][,repeat]: iOS `-NNTestAudio …` / NN_TEST_AUDIO, Android `--es NNTestAudio …`; `NNTestMicTone` =
// tone:1000,ramp:3), where a simulator / emulator records silence.
import { DOMException, EventTarget, defineEventHandlers, platformEvent } from "./events.js";
// (a require, not an import: a prunable module's chunk is kept by what names it, web-apis.ts)
const { MediaStream, trackStopped } = require("./media-recorder.js");

const g = globalThis;
const KEY = Symbol("internal");
const STATE = Symbol("state");
const FED = Symbol("fed");
const audio = (op, n = 0) => g.__nnWeb.audio(op, n);
const illegal = (name) => new TypeError(`Failed to construct '${name}': Illegal constructor`);
const tag = (C, name) => Object.defineProperty(C.prototype, Symbol.toStringTag, { get: () => name, configurable: true });
const indexError = (what, msg) => new DOMException(`Failed to set the '${what}' property on 'AnalyserNode': ${msg}`, "IndexSizeError");

// ---- the capture: open while a live source of a running context exists (one for the runtime)
const sources = new Set(); // MediaStreamAudioSourceNodes feeding the capture
let open = false;
function sync() {
  for (const s of sources) if (s.context.state === "closed" || !s.mediaStream.active) sources.delete(s); // (for good)
  const want = [...sources].some((s) => s.context.state === "running");
  if (want !== open) { open = want; audio(want ? "open" : "close"); }
}
trackStopped.add(() => sync());

/** The latest n samples of the capture (zeros when it is closed), and the frames captured so far. */
function samples(n) {
  if (!open) return { frames: -1, data: new Float32Array(n) };
  const bytes = audio("read", n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data = new Float32Array(n);
  for (let i = 0; i < n && 8 + i * 4 + 4 <= bytes.byteLength; i++) data[i] = view.getFloat32(8 + i * 4, true);
  return { frames: view.getFloat64(0, true), data };
}

export class BaseAudioContext extends EventTarget {
  #state = "running"; #rate; #destination; #t0 = g.performance.now(); #elapsed = 0;
  constructor(key) {
    if (key !== KEY) throw illegal("BaseAudioContext");
    super();
    this.#rate = Number(audio("rate")) || 48000;
    this.#destination = new AudioDestinationNode(KEY, this);
  }
  get sampleRate() { return this.#rate; }
  get state() { return this.#state; }
  get destination() { return this.#destination; }
  /** Seconds rendered (in 128-frame quanta), still while suspended or closed. */
  get currentTime() {
    const ms = this.#elapsed + (this.#state === "running" ? g.performance.now() - this.#t0 : 0);
    return Math.floor((ms / 1000) * this.#rate / 128) * 128 / this.#rate;
  }
  createAnalyser() { return new AnalyserNode(this); }
  createMediaStreamSource(mediaStream) {
    if (arguments.length === 0) throw new TypeError("Failed to execute 'createMediaStreamSource' on 'AudioContext': 1 argument required, but only 0 present.");
    if (!(mediaStream instanceof MediaStream)) throw new TypeError("Failed to execute 'createMediaStreamSource' on 'AudioContext': parameter 1 is not of type 'MediaStream'.");
    if (mediaStream.getAudioTracks().length === 0) throw new DOMException("Failed to execute 'createMediaStreamSource' on 'AudioContext': MediaStream has no audio track", "InvalidStateError");
    return new MediaStreamAudioSourceNode(this, { mediaStream });
  }
  /** (AudioContext's resume / suspend / close) */
  [STATE](state) {
    if (state === this.#state) return;
    if (this.#state === "running") this.#elapsed += g.performance.now() - this.#t0;
    else if (state === "running") this.#t0 = g.performance.now();
    this.#state = state;
    sync();
    g.setTimeout(() => this.dispatchEvent(platformEvent("statechange")), 0); // (a task, as Chrome: the state it reads is the current one)
  }
}
tag(BaseAudioContext, "BaseAudioContext");
defineEventHandlers(BaseAudioContext.prototype, ["statechange"]);

export class AudioContext extends BaseAudioContext {
  constructor(options) {
    if (options != null && typeof options !== "object") throw new TypeError("Failed to construct 'AudioContext': The provided value is not of type 'AudioContextOptions'.");
    super(KEY);
  }
  get baseLatency() { return 0; }
  get outputLatency() { return 0; }
  resume() { return this.#change("resume", "running"); }
  suspend() { return this.#change("suspend", "suspended"); }
  close() { return this.#change("close", "closed"); }
  #change(op, state) {
    if (this.state === "closed") {
      return Promise.reject(new DOMException(`Cannot ${op} a closed AudioContext.`, "InvalidStateError"));
    }
    this[STATE](state);
    return Promise.resolve();
  }
}
tag(AudioContext, "AudioContext");

export class AudioNode extends EventTarget {
  #context; #inputs = new Set(); #outputs = new Set();
  constructor(key, context, name) {
    if (key !== KEY) throw illegal("AudioNode");
    if (!(context instanceof BaseAudioContext)) throw new TypeError(`Failed to construct '${name}': parameter 1 is not of type 'BaseAudioContext'.`);
    super();
    this.#context = context;
  }
  get context() { return this.#context; }
  get numberOfInputs() { return 1; }
  get numberOfOutputs() { return 1; }
  get channelCount() { return 2; }
  get channelCountMode() { return "max"; }
  get channelInterpretation() { return "speakers"; }
  connect(destination, output = 0, input = 0) {
    if (!(destination instanceof AudioNode)) {
      if (destination != null && typeof destination === "object") return undefined; // (an AudioParam: none here)
      throw new TypeError("Failed to execute 'connect' on 'AudioNode': Overload resolution failed.");
    }
    if (destination.context !== this.#context) throw new DOMException("Failed to execute 'connect' on 'AudioNode': cannot connect to an AudioNode belonging to a different audio context.", "InvalidAccessError");
    if (this.numberOfOutputs === 0 || output >= this.numberOfOutputs) throw new DOMException(`Failed to execute 'connect' on 'AudioNode': output index (${output}) exceeds number of outputs (${this.numberOfOutputs}).`, "IndexSizeError");
    if (input >= destination.numberOfInputs) throw new DOMException(`Failed to execute 'connect' on 'AudioNode': input index (${input}) exceeds number of inputs (${destination.numberOfInputs}).`, "IndexSizeError");
    this.#outputs.add(destination);
    destination.#inputs.add(this);
    return destination;
  }
  disconnect(destination) {
    const list = destination === undefined ? [...this.#outputs] : [destination];
    for (const d of list) {
      if (!(d instanceof AudioNode) || !this.#outputs.has(d)) throw new DOMException("Failed to execute 'disconnect' on 'AudioNode': the given destination is not connected.", "InvalidAccessError");
      this.#outputs.delete(d);
      d.#inputs.delete(this);
    }
  }
  /** A live source of a running context reaches this node (through analysers: their output is their input). */
  [FED](seen = new Set()) {
    if (seen.has(this)) return false;
    seen.add(this);
    for (const i of this.#inputs) if (i[FED](seen)) return true;
    return false;
  }
}
tag(AudioNode, "AudioNode");

export class AudioDestinationNode extends AudioNode {
  constructor(key, context) { if (key !== KEY) throw illegal("AudioDestinationNode"); super(KEY, context); }
  get numberOfOutputs() { return 0; }
  get channelCountMode() { return "explicit"; }
  get maxChannelCount() { return 2; }
}
tag(AudioDestinationNode, "AudioDestinationNode");

export class MediaStreamAudioSourceNode extends AudioNode {
  #stream;
  constructor(context, options) {
    if (arguments.length < 2) throw new TypeError(`Failed to construct 'MediaStreamAudioSourceNode': 2 arguments required, but only ${arguments.length} present.`);
    super(KEY, context, "MediaStreamAudioSourceNode");
    const stream = options?.mediaStream;
    if (!(stream instanceof MediaStream)) throw new TypeError("Failed to construct 'MediaStreamAudioSourceNode': Failed to read the 'mediaStream' property from 'MediaStreamAudioSourceOptions': Required member is undefined.");
    if (stream.getAudioTracks().length === 0) throw new DOMException("Failed to construct 'MediaStreamAudioSourceNode': MediaStream has no audio track", "InvalidStateError");
    this.#stream = stream;
    sources.add(this);
    sync();
  }
  get mediaStream() { return this.#stream; }
  get numberOfInputs() { return 0; }
  [FED]() {
    const t = this.#stream.getAudioTracks()[0];
    return this.context.state === "running" && t.readyState === "live" && t.enabled;
  }
}
tag(MediaStreamAudioSourceNode, "MediaStreamAudioSourceNode");

// ---- AnalyserNode
const windows = new Map(); // fftSize → its Blackman window
function blackman(n) {
  let w = windows.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) { const x = i / n; w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x); }
    windows.set(n, w);
  }
  return w;
}
/** |X[k]| / n for k < n / 2 (an in-place radix-2 FFT of the windowed samples). */
function magnitudes(x, n) {
  const re = new Float64Array(n), im = new Float64Array(n), w = blackman(n);
  for (let i = 0, j = 0; i < n; i++) { // (bit-reversed order)
    re[j] = x[i] * w[i];
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j |= bit;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = -2 * Math.PI / size;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(step * k), s = Math.sin(step * k);
      for (let i = k; i < n; i += size) {
        const j = i + half, tr = re[j] * c - im[j] * s, ti = re[j] * s + im[j] * c;
        re[j] = re[i] - tr; im[j] = im[i] - ti; re[i] += tr; im[i] += ti;
      }
    }
  }
  const out = new Float64Array(n >> 1);
  for (let k = 0; k < n >> 1; k++) out[k] = Math.hypot(re[k], k === 0 ? 0 : im[k]) / n;
  return out;
}
const isPowerOfTwo = (v) => v > 0 && (v & (v - 1)) === 0;
const finite = (what, v) => {
  v = Number(v);
  if (!Number.isFinite(v)) throw new TypeError(`Failed to set the '${what}' property on 'AnalyserNode': The provided double value is non-finite.`);
  return v;
};
const want = (name, a, C, count) => {
  if (count === 0) throw new TypeError(`Failed to execute '${name}' on 'AnalyserNode': 1 argument required, but only 0 present.`);
  if (!(a instanceof C)) throw new TypeError(`Failed to execute '${name}' on 'AnalyserNode': parameter 1 is not of type '${C.name}'.`);
};

export class AnalyserNode extends AudioNode {
  #fft = 2048; #min = -100; #max = -30; #smoothing = 0.8; #smoothed = new Float64Array(1024); #frames = -2;
  constructor(context, options) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'AnalyserNode': 1 argument required, but only 0 present.");
    super(KEY, context, "AnalyserNode");
    if (options != null) {
      if (options.fftSize !== undefined) this.fftSize = options.fftSize;
      const min = options.minDecibels ?? -100, max = options.maxDecibels ?? -30;
      if (min > max) throw new DOMException(`Failed to construct 'AnalyserNode': maxDecibels (${max}) must be greater than or equal to minDecibels (${min}).`, "IndexSizeError");
      this.#min = Number(min); this.#max = Number(max);
      if (options.smoothingTimeConstant !== undefined) this.smoothingTimeConstant = options.smoothingTimeConstant;
    }
  }
  get fftSize() { return this.#fft; }
  set fftSize(v) {
    const n = Number(v) >>> 0;
    if (n < 32 || n > 32768) throw indexError("fftSize", `The FFT size provided (${n}) is outside the range [32, 32768].`);
    if (!isPowerOfTwo(n)) throw indexError("fftSize", `The value provided (${n}) is not a power of two.`);
    if (n !== this.#fft) { this.#fft = n; this.#smoothed = new Float64Array(n >> 1); this.#frames = -2; }
  }
  get frequencyBinCount() { return this.#fft >> 1; }
  get minDecibels() { return this.#min; }
  set minDecibels(v) {
    v = finite("minDecibels", v);
    if (v >= this.#max) throw indexError("minDecibels", `The minDecibels provided (${v}) is greater than the maximum bound (${this.#max}).`);
    this.#min = v;
  }
  get maxDecibels() { return this.#max; }
  set maxDecibels(v) {
    v = finite("maxDecibels", v);
    if (v <= this.#min) throw indexError("maxDecibels", `The maxDecibels provided (${v}) is less than the minimum bound (${this.#min}).`);
    this.#max = v;
  }
  get smoothingTimeConstant() { return this.#smoothing; }
  set smoothingTimeConstant(v) {
    v = finite("smoothingTimeConstant", v);
    if (!(v >= 0 && v <= 1)) throw indexError("smoothingTimeConstant", `The smoothing value provided (${v}) is outside the range [0, 1].`);
    this.#smoothing = v;
  }

  /** The latest fftSize samples this node sees (silence when no live source reaches it). */
  #input() { return this[FED]() ? samples(this.#fft) : { frames: -1, data: new Float32Array(this.#fft) }; }
  /** The smoothed magnitudes, analysed again only when new samples came (Chrome: once per render quantum). */
  #analyse() {
    const { frames, data } = this.#input();
    if (frames === this.#frames && frames >= 0) return this.#smoothed;
    this.#frames = frames;
    const m = magnitudes(data, this.#fft), k = this.#smoothing, s = this.#smoothed;
    for (let i = 0; i < m.length; i++) { const v = k * s[i] + (1 - k) * m[i]; s[i] = Number.isFinite(v) ? v : 0; }
    return s;
  }
  getFloatFrequencyData(array) {
    want("getFloatFrequencyData", array, Float32Array, arguments.length);
    const s = this.#analyse();
    for (let i = 0, n = Math.min(array.length, s.length); i < n; i++) array[i] = 20 * Math.log10(s[i]);
  }
  getByteFrequencyData(array) {
    want("getByteFrequencyData", array, Uint8Array, arguments.length);
    const s = this.#analyse(), min = this.#min, scale = 255 / (this.#max - min);
    for (let i = 0, n = Math.min(array.length, s.length); i < n; i++) {
      const db = s[i] === 0 ? min : 20 * Math.log10(s[i]);
      array[i] = Math.max(0, Math.min(255, Math.trunc(scale * (db - min))));
    }
  }
  getFloatTimeDomainData(array) {
    want("getFloatTimeDomainData", array, Float32Array, arguments.length);
    const { data } = this.#input();
    array.set(data.length > array.length ? data.subarray(0, array.length) : data);
  }
  getByteTimeDomainData(array) {
    want("getByteTimeDomainData", array, Uint8Array, arguments.length);
    const { data } = this.#input();
    for (let i = 0, n = Math.min(array.length, data.length); i < n; i++) array[i] = Math.max(0, Math.min(255, Math.trunc(128 * (data[i] + 1))));
  }
}
tag(AnalyserNode, "AnalyserNode");
