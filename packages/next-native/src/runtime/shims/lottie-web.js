// lottie-web in the islands bundle (every module of the package: islands.ts PACKAGE_SHIMS): its player API over the
// native Lottie player of the container element (shims/lottie-player.js), the way lottie-react-native puts lottie-ios /
// lottie-android behind React Native's API. lottie-react (and any code calling `lottie.loadAnimation({container})`)
// runs unchanged: its <div ref> is where the animation is drawn. The web build keeps the real lottie-web.
//
// The AnimationItem's clock is native: lottie-web's frame bookkeeping (firstFrame / totalFrames of the segment, the
// segments queue of playSegments, playCount against `loop`, speed × direction) stays here, as AnimationItem has it
// (lottie-web 5.13 player/js/animation/AnimationItem.js), and each change asks native to play the rest of the segment.
// Events: config_ready, data_ready, loaded_images, DOMLoaded after the load (a task later: lottie-web's data manager
// answers from a worker), segmentStart, loopComplete (native reports each wrap while it is listened to or the loop has
// a count), complete, enterFrame (each drawn frame while listened to: a call into JS per frame), destroy, data_failed.
// Not native: the renderers' DOM (`renderer.elements`, the svg), expressions (lottie-ios / lottie-android evaluate
// none), text layer updates (updateDocumentData), audio layers, `drawnFrame`; rendererSettings beyond
// preserveAspectRatio (meet → contain, slice → cover, none → fill; centered).
import { NativeLottie, absoluteURL, animationText } from "./lottie-player.js";

const items = [];
const FIT = (par) => (!par || /meet/.test(par) ? "contain" : /slice/.test(par) ? "cover" : par === "none" ? "fill" : "contain");
const later = (fn) => setTimeout(fn, 0);

class AnimationItem {
  constructor(params) {
    this.name = params.name || "";
    this.wrapper = params.container || params.wrapper || null;
    this.animType = params.animType || params.renderer || "svg";
    this.renderer = { rendererType: this.animType, destroy() {} };
    this.loop = params.loop === "" || params.loop == null || params.loop === true ? true : params.loop === false ? false : parseInt(params.loop, 10);
    this.autoplay = "autoplay" in params ? params.autoplay : true;
    this.initialSegment = params.initialSegment;
    this.assetsPath = params.assetsPath;
    this.path = params.path || "";
    this.animationData = params.animationData || {};
    this.currentRawFrame = 0; this.currentFrame = 0; this.firstFrame = 0; this.totalFrames = 0; this.frameRate = 0; this.frameMult = 0;
    this.playSpeed = 1; this.playDirection = 1; this.frameModifier = 0; this.playCount = 0;
    this.isPaused = true; this.isLoaded = false; this.segments = []; this.timeCompleted = 0; this.isSubframeEnabled = true;
    this.markers = [];
    this._cbs = {};
    this._playing = false; // native is playing (isPaused is the item's own state)
    this.native = new NativeLottie(this.wrapper, (d) => this._native(d));
    const fit = FIT(params.rendererSettings && params.rendererSettings.preserveAspectRatio);
    const data = animationText(params.animationData);
    const r = data ? this.native.call("load", { data, fit }) : params.path ? this.native.call("load", { src: absoluteURL(params.path), fit }) : null;
    if (r && r.fr) this._configure(r);
    else if (!r || r.error || r.unlinked) later(() => this.trigger("data_failed"));
  }

  _configure(info) {
    this.frameRate = info.fr; this.frameMult = info.fr / 1000;
    const ip = info.ip || 0, op = info.op || 0;
    if (this.initialSegment) { this.totalFrames = Math.floor(this.initialSegment[1] - this.initialSegment[0]); this.firstFrame = Math.round(this.initialSegment[0]); }
    else { this.totalFrames = Math.floor(op - ip); this.firstFrame = Math.round(ip); }
    this.timeCompleted = this.totalFrames;
    this.animationData = this.animationData && this.animationData.fr ? this.animationData : { ...this.animationData, w: info.w, h: info.h, ip, op, fr: info.fr };
    this.markers = (info.markers || []).map((m) => ({ time: m.tm, duration: m.dr, payload: { name: m.cm } }));
    this.isLoaded = true;
    this._updateModifier();
    this._seek(this.currentRawFrame);
    if (this.autoplay) this.play();
    later(() => { for (const e of ["config_ready", "data_ready", "loaded_images", "DOMLoaded"]) this.trigger(e); });
  }

  _native(d) {
    if (d.type === "load") return this._configure(d);
    if (d.type === "error") return this.trigger("data_failed");
    if (d.type === "frame") { this._rawFromNative(d.frame); return this.trigger("enterFrame"); }
    if (d.type === "loop") {
      if (this.segments.length) { this._adjustSegment(this.segments.shift()); return this._start(); } // (checkSegments first)
      this.playCount += 1;
      return this.trigger("loopComplete");
    }
    if (d.type === "end") {
      this._playing = false;
      if (this.segments.length) { this._adjustSegment(this.segments.shift()); return this._start(); }
      this.isPaused = true;
      this._seek(this.frameModifier < 0 ? 0 : this.totalFrames - 1, true);
      this.trigger("complete");
    }
  }

  _rawFromNative(abs) { if (typeof abs === "number") { this.currentRawFrame = abs - this.firstFrame; this.currentFrame = this.isSubframeEnabled ? this.currentRawFrame : ~~this.currentRawFrame; } }
  _sync() { if (this._playing) { const s = this.native.call("state"); if (s) this._rawFromNative(s.frame); } }
  _updateModifier() { this.frameModifier = this.frameMult * this.playSpeed * this.playDirection; }
  /** Shows frame `raw` of the segment (native paused there). */
  _seek(raw, quiet) {
    this.currentRawFrame = raw;
    this.currentFrame = this.isSubframeEnabled ? raw : ~~raw;
    if (this.isLoaded) this.native.call("seek", { frame: this.firstFrame + raw });
    this._playing = false;
    if (!quiet) this.trigger("enterFrame");
  }
  /** Native plays the rest of the segment from the current frame, then its loops (lottie-web's advanceTime). A queued
   *  segment (playSegments, resetSegments) starts at the next wrap, looping or not: native plays the one cycle, its end
   *  takes the next segment. */
  _start() {
    if (!this.isLoaded || this.isPaused) return;
    if (!this.playSpeed) { this.native.call("pause"); this._playing = false; return; }
    const back = this.frameModifier < 0;
    const a = this.firstFrame, b = this.firstFrame + this.totalFrames;
    const loops = this.segments.length || !this.loop ? 0 : this.loop === true ? -1 : Math.max(0, this.loop - this.playCount);
    const at = Math.min(Math.max(this.currentRawFrame, 0), this.totalFrames);
    const events = loops !== -1 || this._listens("loopComplete") || this.onLoopComplete != null;
    this.native.call("play", { from: back ? b : a, to: back ? a : b, at: a + (back && at === 0 ? this.totalFrames : at), loops, speed: Math.abs(this.playSpeed), events });
    this._playing = true;
    this._events = events;
    this._loops = loops;
  }
  _listens(name) { return !!(this._cbs[name] && this._cbs[name].length); }
  _frames() { this.native.call("listen", { frame: this._listens("enterFrame") || this.onEnterFrame != null }); }

  play(name) { if (name && this.name !== name) return; if (this.isPaused) { this.isPaused = false; this._start(); } }
  pause(name) {
    if (name && this.name !== name) return;
    if (this.isPaused) return;
    this.isPaused = true;
    const r = this.native.call("pause");
    if (r && typeof r.frame === "number") this._rawFromNative(r.frame);
    this._playing = false;
  }
  togglePause(name) { if (name && this.name !== name) return; if (this.isPaused) this.play(); else this.pause(); }
  stop(name) { if (name && this.name !== name) return; this.pause(); this.playCount = 0; this._seek(0); }
  getMarkerData(name) { return this.markers.find((m) => m.payload && m.payload.name === name) || null; }
  goToAndStop(value, isFrame, name) {
    if (name && this.name !== name) return;
    const n = Number(value);
    if (isNaN(n)) { const m = this.getMarkerData(value); if (m) this.goToAndStop(m.time, true); }
    else this._seek(isFrame ? n : n * this.frameModifier);
    this.pause();
    this.isPaused = true;
  }
  goToAndPlay(value, isFrame, name) {
    if (name && this.name !== name) return;
    const n = Number(value);
    if (isNaN(n)) {
      const m = this.getMarkerData(value);
      if (m) { if (!m.duration) this.goToAndStop(m.time, true); else this.playSegments([m.time, m.time + m.duration], true); }
    } else this.goToAndStop(n, isFrame, name);
    this.play();
  }
  _adjustSegment(arr) {
    this.playCount = 0;
    if (arr[1] < arr[0]) {
      if (this.frameModifier > 0) { if (this.playSpeed < 0) this.setSpeed(-this.playSpeed); else this.setDirection(-1); }
      this.totalFrames = arr[0] - arr[1]; this.firstFrame = arr[1];
      this.currentRawFrame = this.totalFrames - 0.001;
    } else if (arr[1] > arr[0]) {
      if (this.frameModifier < 0) { if (this.playSpeed < 0) this.setSpeed(-this.playSpeed); else this.setDirection(1); }
      this.totalFrames = arr[1] - arr[0]; this.firstFrame = arr[0];
      this.currentRawFrame = 0.001;
    }
    this.timeCompleted = this.totalFrames;
    this.trigger("segmentStart");
  }
  setSegment(init, end) {
    this._sync();
    let pending = -1;
    if (this.isPaused) {
      if (this.currentRawFrame + this.firstFrame < init) pending = init;
      else if (this.currentRawFrame + this.firstFrame > end) pending = end - init;
    }
    const abs = this.currentRawFrame + this.firstFrame;
    this.firstFrame = init; this.totalFrames = end - init; this.timeCompleted = this.totalFrames;
    this.currentRawFrame = abs - init;
    if (pending !== -1) this.goToAndStop(pending, true);
    else if (!this.isPaused) this._start();
  }
  playSegments(arr, forceFlag) {
    if (forceFlag) this.segments.length = 0;
    if (typeof arr[0] === "object") for (const s of arr) this.segments.push(s);
    else this.segments.push(arr);
    if (this.segments.length && forceFlag) { this._adjustSegment(this.segments.shift()); this._playing = false; }
    if (this.isPaused) this.play();
    else if (forceFlag) this._start();
    else this._queued();
  }
  resetSegments(forceFlag) {
    this.segments.length = 0;
    this.segments.push([this.animationData.ip || 0, this.animationData.op || 0]);
    if (forceFlag) { this._adjustSegment(this.segments.shift()); this._start(); }
    else if (!this.isPaused) this._queued();
  }
  /** A segment queued while playing: a native loop ends at its next wrap instead (a non-looping play ends anyway). */
  _queued() { if (this._playing && this._loops !== 0) { this._sync(); this._start(); } }
  // (the same value again changes nothing: lottie-react 3 sets speed, direction and loop after every load)
  setSpeed(val) { if (val === this.playSpeed) return; this._sync(); this.playSpeed = val; this._updateModifier(); if (!this.isPaused) this._start(); }
  setDirection(val) { const d = val < 0 ? -1 : 1; if (d === this.playDirection) return; this._sync(); this.playDirection = d; this._updateModifier(); if (!this.isPaused) this._start(); }
  setLoop(isLooping) { if (isLooping === this.loop) return; this.loop = isLooping; if (!this.isPaused) { this._sync(); this._start(); } }
  setSubframe(flag) { this.isSubframeEnabled = !!flag; }
  getDuration(isFrame) { return isFrame ? this.totalFrames : this.totalFrames / this.frameRate; }
  getPath() { return this.path; }
  resize() {}
  hide() {} show() {}
  setVolume() {} getVolume() { return 1; } mute() {} unmute() {}
  updateDocumentData() {}
  destroy(name) {
    if (name && this.name !== name) return;
    if (!this.native.el) return;
    this.native.destroy();
    this.trigger("destroy");
    this._cbs = {};
    const i = items.indexOf(this);
    if (i >= 0) items.splice(i, 1);
  }

  // BaseEvent (lottie-web utils/BaseEvent.js): handlers by name; the BM*Event payloads lottie-web passes
  addEventListener(name, cb) {
    (this._cbs[name] || (this._cbs[name] = [])).push(cb);
    if (name === "enterFrame") this._frames();
    // native reports wraps from now on (once: lottie-react adds its handler again on every render)
    if (name === "loopComplete" && this._playing && !this._events) { this._sync(); this._start(); }
    return () => this.removeEventListener(name, cb);
  }
  removeEventListener(name, cb) {
    const list = this._cbs[name];
    if (!list) return;
    if (!cb) this._cbs[name] = null;
    else { const i = list.indexOf(cb); if (i >= 0) list.splice(i, 1); if (!list.length) this._cbs[name] = null; }
    if (name === "enterFrame") this._frames();
  }
  triggerEvent(name, args) { const list = this._cbs[name]; if (list) for (const cb of [...list]) cb(args); }
  _event(name) {
    const dir = this.frameModifier < 0 ? -1 : 1;
    switch (name) {
      case "enterFrame": return { type: name, currentTime: this.currentFrame, totalTime: this.totalFrames, direction: dir };
      case "loopComplete": return { type: name, loop: this.loop, currentLoop: this.playCount, totalLoops: this.loop, direction: dir };
      case "complete": return { type: name, direction: dir };
      case "segmentStart": return { type: name, firstFrame: this.firstFrame, totalFrames: this.totalFrames };
      case "destroy": return { type: name, target: this };
      default: return undefined;
    }
  }
  trigger(name) {
    if (this._cbs[name]) this.triggerEvent(name, this._event(name));
    const own = { enterFrame: this.onEnterFrame, loopComplete: this.onLoopComplete, complete: this.onComplete, segmentStart: this.onSegmentStart, destroy: this.onDestroy }[name];
    if (own) own.call(this, this._event(name));
  }
}
Object.defineProperty(AnimationItem.prototype, "onEnterFrame", { configurable: true, get() { return this._onEnterFrame; }, set(v) { this._onEnterFrame = v; this._frames(); } });

const each = (name, fn) => { for (const a of [...items]) if (!name || a.name === name) fn(a); };
const lottie = {
  version: "5.13.0",
  loadAnimation(params) {
    const a = new AnimationItem(params || {});
    items.push(a);
    return a;
  },
  play: (name) => each(name, (a) => a.play()),
  pause: (name) => each(name, (a) => a.pause()),
  stop: (name) => each(name, (a) => a.stop()),
  togglePause: (name) => each(name, (a) => a.togglePause()),
  setSpeed: (val, name) => each(name, (a) => a.setSpeed(val)),
  setDirection: (val, name) => each(name, (a) => a.setDirection(val)),
  goToAndStop: (value, isFrame, name) => each(name, (a) => a.goToAndStop(value, isFrame)),
  destroy: (name) => each(name, (a) => a.destroy()),
  resize() {}, freeze() {}, unfreeze() {}, setVolume() {}, mute() {}, unmute() {},
  searchAnimations() {}, registerAnimation() { return null; }, getRegisteredAnimations: () => [...items],
  setSubframeRendering() {}, setQuality() {}, setLocationHref() {}, setIDPrefix() {}, useWebWorker() {}, inBrowser: () => true,
  installPlugin() {}, setPrefix() {},
};

export { AnimationItem };
export default lottie;
