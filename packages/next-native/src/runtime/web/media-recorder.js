// navigator.mediaDevices.getUserMedia({ audio }) + MediaRecorder in native client components (
// ), as Chrome 158 answers them (the probe's oracle runs): the platform's recorder writes
// an AAC .m4a; the clip is a Blob over that file (blob.js lazyBlob, as a picked file), so FormData uploads it and an
// object URL plays it in <audio> (the media elements resolve blob: URLs through NNBlobURLs). Web islands keep their
// WebView's own.
//   * getUserMedia: Chrome's TypeErrors; `video` → NotAllowedError (no camera, as the islands); the platform's
//     permission (iOS's prompt with permissions.microphone's text, Android's RECORD_AUDIO dialog) → a MediaStream with
//     one audio track, else NotAllowedError "Permission denied". The microphone opens at MediaRecorder.start().
//   * MediaRecorder: state changes at once, events as tasks in Chrome's order (start; pause / resume; stop() →
//     dataavailable → stop); mimeType "" (or the one asked for) until the start event, then "audio/mp4;codecs=mp4a.40.2";
//     isTypeSupported true for audio/mp4 (codecs mp4a.40.2) and "" only: no WebM / Opus encoder on either platform.
//     Unlike Chrome: one dataavailable at stop (an MP4 is readable once finished), `timeslice` changes nothing,
//     requestData() gives an empty Blob; one recording at a time on the device (a second recorder's start: error, then
//     an empty dataavailable + stop; the first records on); `track.enabled = false` records sound.
//   * Every track stopped while recording stops the recorder (dataavailable, stop), as Chrome.
// Native (__nnWeb.mic(op, arg, callbackId)): "state" → "granted" | "denied" | "prompt" (denied without the usage text /
// RECORD_AUDIO); "ask" resolves "granted" | "denied"; "start" (arg: bits per second) resolves once recording, or rejects
// with a DOMException name; "pause" / "resume" / "stop" (arg: the start's callback id: only the recording that start
// began is stopped, "" from older runtime JS stops any) resolves JSON {path, size} (a file in the caches' nn-rec, path ""
// when nothing was recorded). An interruption while recording: __nnWebEvent("mic", {error}).
// iOS JS/Web/iOS/NNRecorder.swift (AVAudioRecorder), Android js/NNRecorder.kt (framework MediaRecorder).
import { DOMException, ErrorEvent, Event, EventTarget, defineEventHandlers, platformEvent } from "./events.js";
import { nativeAsync, onNative } from "./window.js";
import { lazyBlob } from "./blob.js";

const g = globalThis;
const KEY = Symbol("internal");
const ENDED = Symbol("ended");
const FAIL = Symbol("fail");
const MIME = "audio/mp4;codecs=mp4a.40.2";
const mic = (op, arg = "", id = 0) => g.__nnWeb.mic(op, String(arg), id);
const illegal = (name) => new TypeError(`Failed to construct '${name}': Illegal constructor`);
const tag = (C, name) => Object.defineProperty(C.prototype, Symbol.toStringTag, { get: () => name, configurable: true });
const recording = new Set(); // recorders not inactive
export const trackStopped = new Set(); // web-audio.js: a stopped track closes the capture
onNative("mic", ({ error }) => { for (const r of recording) r[FAIL](new DOMException(String(error), "UnknownError")); });

export class MediaStreamTrack extends EventTarget {
  #id = g.crypto.randomUUID(); #live = true; #enabled = true;
  constructor(key) { if (key !== KEY) throw illegal("MediaStreamTrack"); super(); }
  get kind() { return "audio"; }
  get id() { return this.#id; }
  get label() { return "Microphone"; }
  get enabled() { return this.#enabled; }
  set enabled(v) { this.#enabled = !!v; }
  get muted() { return false; }
  get readyState() { return this.#live ? "live" : "ended"; }
  get contentHint() { return ""; }
  getSettings() { return { deviceId: "default", groupId: "default", channelCount: 1, sampleRate: 44100, sampleSize: 16 }; }
  getConstraints() { return {}; }
  getCapabilities() { return {}; }
  applyConstraints() { return Promise.resolve(); }
  stop() { // (no "ended" event for the page's own stop(), as the spec)
    if (!this.#live) return;
    this.#live = false;
    for (const r of recording) r[ENDED]();
    for (const f of trackStopped) f(this);
  }
}
tag(MediaStreamTrack, "MediaStreamTrack");
defineEventHandlers(MediaStreamTrack.prototype, ["ended", "mute", "unmute"]);

export class MediaStream extends EventTarget {
  #id = g.crypto.randomUUID(); #tracks;
  constructor(tracks) {
    super();
    const list = tracks instanceof MediaStream ? tracks.getTracks() : tracks === undefined ? [] : Array.from(tracks);
    if (list.some((t) => !(t instanceof MediaStreamTrack))) throw new TypeError("Failed to construct 'MediaStream': Failed to convert value to 'MediaStreamTrack'.");
    this.#tracks = [...new Set(list)];
  }
  get id() { return this.#id; }
  get active() { return this.#tracks.some((t) => t.readyState === "live"); }
  getTracks() { return this.#tracks.slice(); }
  getAudioTracks() { return this.#tracks.slice(); }
  getVideoTracks() { return []; }
  getTrackById(id) { return this.#tracks.find((t) => t.id === id) ?? null; }
  addTrack(t) { if (!this.#tracks.includes(t)) this.#tracks.push(t); }
  removeTrack(t) { this.#tracks = this.#tracks.filter((x) => x !== t); }
}
tag(MediaStream, "MediaStream");
defineEventHandlers(MediaStream.prototype, ["addtrack", "removetrack"]);

const gumError = (msg) => new TypeError(`Failed to execute 'getUserMedia' on 'MediaDevices': ${msg}`);
const denied = () => new DOMException("Permission denied", "NotAllowedError");
export class MediaDevices extends EventTarget {
  constructor(key) { if (key !== KEY) throw illegal("MediaDevices"); super(); }
  getUserMedia(constraints) {
    try {
      if (constraints != null && typeof constraints !== "object" && typeof constraints !== "function")
        throw gumError("The provided value is not of type 'UserMediaStreamConstraints'.");
      const { audio, video } = constraints ?? {};
      if (!audio && !video) throw gumError("At least one of audio and video must be requested");
      if (video) return Promise.reject(denied()); // no camera natively (photos: <input type="file" capture>)
      const state = mic("state");
      const answer = state === "prompt" ? nativeAsync((id) => mic("ask", "", id)) : Promise.resolve(state);
      return answer.then((s) => {
        if (s !== "granted") throw denied();
        return new MediaStream([new MediaStreamTrack(KEY)]);
      });
    } catch (e) {
      return Promise.reject(e);
    }
  }
}
tag(MediaDevices, "MediaDevices");
defineEventHandlers(MediaDevices.prototype, ["devicechange"]);

export class BlobEvent extends Event {
  #data; #timecode;
  constructor(type, init) {
    if (arguments.length < 2) throw new TypeError(`Failed to construct 'BlobEvent': 2 arguments required, but only ${arguments.length} present.`);
    if (!(init?.data instanceof g.Blob)) throw new TypeError("Failed to construct 'BlobEvent': Failed to read the 'data' property from 'BlobEventInit': Required member is undefined.");
    super(type, init);
    this.#data = init.data;
    this.#timecode = Number(init.timecode ?? 0);
  }
  get data() { return this.#data; }
  get timecode() { return this.#timecode; }
}
tag(BlobEvent, "BlobEvent");

const stateError = (op, state) => new DOMException(`Failed to execute '${op}' on 'MediaRecorder': The MediaRecorder's state is '${state}'.`, "InvalidStateError");
export class MediaRecorder extends EventTarget {
  #stream; #mime; #bps; #state = "inactive"; #chain = Promise.resolve(); #token = 0;
  static isTypeSupported(type) {
    const m = /^audio\/mp4\s*(?:;\s*codecs\s*=\s*"?([^";]*)"?\s*)?$/.exec(String(type));
    return String(type) === "" || (!!m && (m[1] === undefined || m[1] === "mp4a.40.2"));
  }
  constructor(stream, options) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'MediaRecorder': 1 argument required, but only 0 present.");
    if (!(stream instanceof MediaStream)) throw new TypeError("Failed to construct 'MediaRecorder': parameter 1 is not of type 'MediaStream'.");
    const type = options?.mimeType === undefined ? "" : String(options.mimeType);
    if (!MediaRecorder.isTypeSupported(type))
      throw new DOMException(`Failed to construct 'MediaRecorder': Failed to initialize native MediaRecorder the type provided (${type}) is not supported.`, "NotSupportedError");
    super();
    this.#stream = stream;
    this.#mime = type;
    this.#bps = Number(options?.audioBitsPerSecond ?? options?.bitsPerSecond ?? 128000) || 128000;
  }
  get stream() { return this.#stream; }
  get mimeType() { return this.#mime; }
  get state() { return this.#state; }
  get audioBitsPerSecond() { return this.#bps; }
  get videoBitsPerSecond() { return 2500000; }
  get audioBitrateMode() { return "variable"; }

  /** Events run as tasks, one after another (a start waits for the platform's recorder). */
  #queue(fn) { this.#chain = this.#chain.then(fn).catch((e) => g.reportError?.(e)); }
  #fire(e) { e.isTrusted = true; this.dispatchEvent(e); }

  start() {
    if (this.#state !== "inactive") throw stateError("start", this.#state);
    if (!this.#stream.active) throw new DOMException("Failed to execute 'start' on 'MediaRecorder': There was an error starting the MediaRecorder.", "NotSupportedError");
    this.#state = "recording";
    recording.add(this);
    const started = nativeAsync((id) => mic("start", Math.round(this.#bps), this.#token = id));
    this.#queue(() => started.then(() => {
      this.#mime = MIME;
      this.#fire(platformEvent("start"));
    }, (e) => { this.#token = 0; this[FAIL](e, true); })); // (refused: its stop asks nothing of native)
  }
  stop() {
    if (this.#state === "inactive") return;
    this.#state = "inactive";
    recording.delete(this);
    // (the start's id: a refused start owns no recording, so another recorder's goes on)
    const clip = this.#token ? nativeAsync((id) => mic("stop", this.#token, id)).catch(() => "") : Promise.resolve("");
    this.#queue(() => clip.then((json) => {
      const { path, size } = json ? JSON.parse(json) : {};
      const blob = new g.Blob([], { type: this.#mime || MIME });
      this.#fire(new BlobEvent("dataavailable", { data: path ? lazyBlob(blob, size, () => g.__nnWeb.readFile(path), path) : blob, timecode: Date.now() }));
      this.#fire(platformEvent("stop"));
    }));
  }
  pause() {
    if (this.#state === "inactive") throw stateError("pause", "inactive");
    if (this.#state === "paused") return;
    this.#state = "paused";
    mic("pause", this.#token);
    this.#queue(() => this.#fire(platformEvent("pause")));
  }
  resume() {
    if (this.#state === "inactive") throw stateError("resume", "inactive");
    if (this.#state === "recording") return;
    this.#state = "recording";
    mic("resume", this.#token);
    this.#queue(() => this.#fire(platformEvent("resume")));
  }
  requestData() {
    if (this.#state === "inactive") throw stateError("requestData", "inactive");
    this.#queue(() => this.#fire(new BlobEvent("dataavailable", { data: new g.Blob([], { type: this.#mime || MIME }), timecode: Date.now() })));
  }
  /** Every track of the stream stopped: the recording ends (a task later, as Chrome). */
  [ENDED]() { if (!this.#stream.active) g.setTimeout(() => this.stop(), 0); }
  /** The platform failed (a start refused, an interruption): error, then dataavailable + stop. */
  [FAIL](error, now) {
    const fire = () => this.#fire(platformEvent("error", { error, message: error.message }, ErrorEvent));
    if (now) { this.stop(); fire(); } else { this.#queue(fire); this.stop(); } // (inactive first, the error before dataavailable)
  }
}
tag(MediaRecorder, "MediaRecorder");
defineEventHandlers(MediaRecorder.prototype, ["start", "stop", "dataavailable", "pause", "resume", "error"]);

let devices = null;
export const mediaDevices = () => (devices ??= new MediaDevices(KEY));
