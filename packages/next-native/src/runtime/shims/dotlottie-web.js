// @lottiefiles/dotlottie-web in the islands bundle (every module of the package: islands.ts PACKAGE_SHIMS): DotLottie
// (and DotLottieWorker, the same here) over the native Lottie player of its canvas (shims/lottie-player.js) instead of
// ThorVG in WASM. @lottiefiles/dotlottie-react runs unchanged: its <canvas> is where the animation is drawn, at the
// canvas's ratio while its height is auto (its width / height attributes, else 300 × 150, as the canvas element's).
// The web build keeps the real package.
//
// Playback as dotlottie-web 0.83 has it: `mode` forward / reverse / bounce / reverse-bounce, `loop` with `loopCount`
// (0: forever), `segment` [start, end], `speed`, `autoplay`; events load, loadError, ready, play, pause, stop, frame
// (each drawn frame while listened to: a call into JS per frame), loop {loopCount}, complete, destroy, freeze, unfreeze.
// `src` is a .lottie (its first animation, or `animationId`) or a JSON file; `data` the JSON (text or object) or a
// .lottie's bytes (ArrayBuffer: not natively, a loadError). Not native: state machines (stateMachineLoad answers
// false), themes, slots, markers' playback (`marker`), `renderConfig`, `layout.align` other than the center (fit:
// contain, cover, fill, none; fit-width / fit-height as contain), `backgroundColor` (painted as the canvas's CSS
// background), the volume.
import { NativeLottie, absoluteURL, animationText } from "./lottie-player.js";

const FIT = { contain: "contain", cover: "cover", fill: "fill", none: "none" };

export class DotLottie {
  static setWasmUrl() {}
  static registerFont() { return Promise.resolve(true); }

  constructor(config = {}) {
    this.canvas = config.canvas || null;
    this._listeners = new Map();
    this._info = null;
    this._frame = 0; // the current frame (relative to the animation's first), while paused
    this._playing = false; this._paused = false; this._stopped = true; this._frozen = false;
    this._loopCount = 0; // loops played
    this._half = 1; // bounce: 1 the way out, -1 the way back
    this.native = new NativeLottie(this.canvas, (d) => this._native(d));
    this.load(config);
  }

  load(config) {
    const c = { ...this._config, ...config };
    this._config = c;
    this._loop = !!c.loop; this._loopLimit = c.loopCount || 0; this._speed = c.speed || 1; this._mode = c.mode || "forward";
    this._segment = Array.isArray(c.segment) && c.segment.length === 2 ? [c.segment[0], c.segment[1]] : null;
    this._autoplay = !!c.autoplay; this._useFrameInterpolation = c.useFrameInterpolation !== false;
    this._backgroundColor = c.backgroundColor || ""; this._layout = c.layout || { fit: "contain", align: [0.5, 0.5] };
    this._info = null; this._loopCount = 0;
    this._paint();
    const attr = (k) => Number(this.canvas && (this.canvas.props ? this.canvas.props[k] : this.canvas[k])) || 0;
    const natural = [attr("width") || 300, attr("height") || 150];
    const fit = FIT[this._layout.fit] || "contain";
    const data = c.data != null && typeof c.data !== "string" && !(c.data instanceof ArrayBuffer) && !ArrayBuffer.isView(c.data) ? animationText(c.data) : c.data;
    let r = null;
    if (typeof data === "string") r = this.native.call("load", { data, fit, natural });
    else if (c.src) r = this.native.call("load", { src: absoluteURL(c.src), fit, natural, animationId: c.animationId || "" });
    else if (data != null) r = { error: "a .lottie as bytes is not supported natively: pass its URL as src" };
    if (r && r.fr) this._loaded(r);
    else if (!r || r.error || r.unlinked) setTimeout(() => this._emit("loadError", { error: new Error((r && r.error) || "not loaded") }), 0);
  }

  _loaded(info) {
    this._info = info;
    this._frame = this._range()[this._reversed() ? 1 : 0] - this._start0();
    this.native.call("seek", { frame: this._start0() + this._frame });
    setTimeout(() => { this._emit("load"); this._emit("ready"); }, 0);
    if (this._autoplay) this.play();
  }

  _start0() { return this._info ? this._info.ip || 0 : 0; }
  /** The segment in absolute frames. */
  _range() { const ip = this._start0(), op = this._info ? this._info.op : 0; return this._segment ? [ip + this._segment[0], ip + this._segment[1]] : [ip, op]; }
  _reversed() { return this._mode === "reverse" || this._mode === "reverse-bounce"; }
  _bounce() { return this._mode === "bounce" || this._mode === "reverse-bounce"; }
  _paint() { if ((this._backgroundColor || this._painted) && this.canvas && this.canvas.style) { this.canvas.style.backgroundColor = this._backgroundColor; this._painted = true; } }

  _native(d) {
    if (d.type === "load") return this._loaded(d);
    if (d.type === "error") return this._emit("loadError", { error: new Error(d.message || "load failed") });
    if (d.type === "frame") { this._frame = d.frame - this._start0(); return this._emit("frame", { currentFrame: this._frame }); }
    if (d.type === "loop") { this._loopCount += 1; return this._emit("loop", { loopCount: this._loopCount }); }
    if (d.type === "end") {
      this._playing = false;
      const [a, b] = this._range();
      if (this._bounce() && this._half === 1) { this._half = -1; return this._run(); } // the way back
      this._half = 1;
      const more = this._loop && (!this._loopLimit || this._loopCount + 1 < this._loopLimit);
      if (more) { this._loopCount += 1; this._emit("loop", { loopCount: this._loopCount }); return this._run(true); }
      this._frame = (this._bounce() !== this._reversed() ? a : b) - this._start0();
      this._paused = false; this._stopped = false;
      this._emit("complete");
    }
  }

  /** Native plays from the current frame to the end of this half (bounce) or segment; a plain forward / reverse
   *  loop without a limit loops natively, a loop event per wrap. */
  _run(fromStart) {
    if (!this._info) return;
    const [a, b] = this._range();
    const back = this._reversed() !== (this._half === -1);
    const from = back ? b : a, to = back ? a : b;
    const at = fromStart ? from : Math.min(Math.max(this._start0() + this._frame, Math.min(a, b)), Math.max(a, b));
    const native = this._loop && !this._bounce() && !this._loopLimit;
    this.native.call("play", { from, to, at, loops: native ? -1 : 0, speed: this._speed, events: native });
    this._playing = true;
  }

  _emit(type, extra) {
    const list = this._listeners.get(type);
    if (list) for (const l of [...list]) l({ type, ...extra });
  }
  _syncFrame() { if (this._playing) { const s = this.native.call("state"); if (s) this._frame = s.frame - this._start0(); } }

  play() {
    if (!this._info) { this._autoplay = true; return; }
    if (this._playing) return;
    if (!this._paused) { const [a, b] = this._range(); this._half = 1; this._frame = (this._reversed() ? b : a) - this._start0(); }
    this._paused = false; this._stopped = false;
    this._run();
    this._emit("play");
  }
  pause() {
    if (!this._playing) return;
    const r = this.native.call("pause");
    if (r && typeof r.frame === "number") this._frame = r.frame - this._start0();
    this._playing = false; this._paused = true;
    this._emit("pause");
  }
  stop() {
    this._playing = false; this._paused = false; this._stopped = true; this._half = 1; this._loopCount = 0;
    const [a, b] = this._range();
    this._frame = (this._reversed() ? b : a) - this._start0();
    this.native.call("seek", { frame: this._start0() + this._frame });
    this._emit("stop");
  }
  setFrame(frame) {
    this._frame = Number(frame) || 0;
    if (this._playing) this._run(); else this.native.call("seek", { frame: this._start0() + this._frame });
    this._emit("frame", { currentFrame: this._frame });
  }
  _replay() { if (this._playing) { this._syncFrame(); this._run(); } }
  setSpeed(speed) { this._syncFrame(); this._speed = speed > 0 ? speed : 1; this._replay(); }
  setLoop(loop) { this._syncFrame(); this._loop = !!loop; this._replay(); }
  setLoopCount(n) { this._loopLimit = n || 0; this._replay(); }
  setMode(mode) { this._syncFrame(); this._mode = mode || "forward"; this._half = 1; this._replay(); }
  setSegment(start, end) { this._syncFrame(); this._segment = [start, end]; this._replay(); }
  resetSegment() { this._syncFrame(); this._segment = null; this._replay(); }
  setUseFrameInterpolation(v) { this._useFrameInterpolation = !!v; }
  setBackgroundColor(c) { this._backgroundColor = c || ""; this._paint(); }
  setLayout(layout) { this._layout = { ...this._layout, ...layout }; }
  setRenderConfig() {} setVolume() {} setMarker(m) { this._marker = m || ""; } setTheme() { return false; } setThemeData() { return false; } resetTheme() { return false; }
  setSlots() {} resetSlots() {}
  loadAnimation(id) { if (this._config) this.load({ ...this._config, animationId: id }); }
  markers() { return []; }
  animationSize() { return { width: this._info ? this._info.w : 0, height: this._info ? this._info.h : 0 }; }
  getLayerBoundingBox() { return undefined; }
  resize() {}
  freeze() { if (this._frozen) return; this._frozen = true; this._wasPlaying = this._playing; if (this._playing) this.pause(); this._emit("freeze"); }
  unfreeze() { if (!this._frozen) return; this._frozen = false; if (this._wasPlaying) this.play(); this._emit("unfreeze"); }
  stateMachineLoad() { return false; } stateMachineLoadData() { return false; } stateMachineStart() { return false; } stateMachineStop() { return false; }
  stateMachineSetConfig() {} stateMachineFire() {} stateMachineGetStatus() { return ""; }
  addEventListener(type, l) { const list = this._listeners.get(type) || []; list.push(l); this._listeners.set(type, list); if (type === "frame" || type === "render") this._listen(); }
  removeEventListener(type, l) {
    const list = this._listeners.get(type);
    if (!list) return;
    if (!l) this._listeners.delete(type);
    else { const i = list.indexOf(l); if (i >= 0) list.splice(i, 1); }
    if (type === "frame" || type === "render") this._listen();
  }
  _listen() { const n = (this._listeners.get("frame") || []).length; this.native.call("listen", { frame: n > 0 }); }
  destroy() { this._playing = false; this.native.destroy(); this._emit("destroy"); this._listeners.clear(); }

  get isLoaded() { return !!this._info; }
  get isReady() { return true; }
  get isPlaying() { return this._playing; }
  get isPaused() { return this._paused; }
  get isStopped() { return this._stopped; }
  get isFrozen() { return this._frozen; }
  get currentFrame() { this._syncFrame(); return Math.round(this._frame * 100) / 100; }
  get totalFrames() { return this._info ? this._info.op - (this._info.ip || 0) : 0; }
  get duration() { return this._info ? this.totalFrames / this._info.fr : 0; }
  get segmentDuration() { const [a, b] = this._range(); return this._info ? Math.abs(b - a) / this._info.fr : 0; }
  get loop() { return this._loop; }
  get loopCount() { return this._loopCount; }
  get speed() { return this._speed; }
  get mode() { return this._mode; }
  get segment() { return this._segment || undefined; }
  get autoplay() { return this._autoplay; }
  get useFrameInterpolation() { return this._useFrameInterpolation; }
  get backgroundColor() { return this._backgroundColor; }
  get layout() { return this._layout; }
  get marker() { return this._marker || ""; }
  get manifest() { return null; }
  get activeAnimationId() { return (this._config && this._config.animationId) || ""; }
  get activeThemeId() { return ""; }
  get renderConfig() { return {}; }
  get isLoadedFromCache() { return false; }
}

export class DotLottieWorker extends DotLottie {
  static setWorkerUrl() {}
}
