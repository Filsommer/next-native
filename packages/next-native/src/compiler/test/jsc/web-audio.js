// Web Audio's level-meter subset (src/runtime/web/web-audio.js) over a fake capture (`__fakeAudio`, the harness's
// __nnWeb.audio) that serves's signal: the analyser's four
// get…Data against Chrome 158's values for the same samples (web-audio-chrome.js: an OfflineAudioContext read at the
// same frames), Chrome's errors and defaults (the oracle's api lines), the capture opened / closed with the graph, and
// RecoTravels' meter (components/voice-recorder.tsx: fftSize 1024, RMS of getFloatTimeDomainData in dBFS every 80 ms).
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var thrown = function (fn) { try { var v = fn(); return "ok " + v; } catch (e) { return e.name + ": " + e.message; } };
var SR = 48000;
var signal = function (n) { return 0.8 * Math.min(1, n / SR) * Math.sin(2 * Math.PI * 1000 * n / SR) + 0.05 * Math.sin(2 * Math.PI * 3000 * n / SR + 0.3); };
var A = { calls: [], frame: 0 };
globalThis.__fakeMic = function (op) { return op === "state" ? "granted" : ""; };
globalThis.__fakeAudio = function (op, n) {
  if (op === "rate") return SR;
  if (op !== "read") { A.calls.push(op); return ""; }
  var bytes = new Uint8Array(8 + 4 * n), view = new DataView(bytes.buffer);
  view.setFloat64(0, A.frame, true);
  for (var i = 0; i < n; i++) { var f = A.frame - n + i; view.setFloat32(8 + 4 * i, f >= 0 ? signal(f) : 0, true); }
  return bytes;
};
var r3 = function (v) { return isFinite(v) ? Math.round(v * 1000) / 1000 : String(v); };
var S = {};
var ctx, src, an;

/** All four reads at frame F, compared with Chrome's (ff within 0.01 dB above -100 dB, 1 dB to -150 dB; below, both under -150 dB: Chrome's single-precision FFT's floor). */
function compare(expect) {
  A.frame = expect.frame;
  var n = an.fftSize, ft = new Float32Array(n), bt = new Uint8Array(n), ff = new Float32Array(n / 2), bf = new Uint8Array(n / 2);
  an.getFloatTimeDomainData(ft); an.getByteTimeDomainData(bt); an.getFloatFrequencyData(ff); an.getByteFrequencyData(bf);
  var ff2 = new Float32Array(n / 2); an.getFloatFrequencyData(ff2);
  var rms = 0; for (var i = 0; i < n; i++) rms += ft[i] * ft[i]; rms = Math.sqrt(rms / n);
  var what = "read " + expect.label + " @" + expect.frame;
  same([Array.from(ft.subarray(0, 8), r3), r3(ft[n - 1]), r3(rms)], [expect.ft, expect.ftLast, expect.rms], what + ": float time domain (the latest fftSize samples)");
  var btSum = 0; for (var j = 0; j < n; j++) btSum += bt[j];
  same([Array.from(bt.subarray(0, 64)), btSum], [expect.bt, expect.btSum], what + ": byte time domain");
  var worst = 0, at = -1, bytesOff = [];
  expect.bins.forEach(function (b, k) {
    var e = expect.ff[k], d = e > -150 ? Math.abs(ff[b] - e) : Math.max(0, ff[b] + 150), tol = e > -100 ? 0.01 : 1;
    if (d / tol > worst) { worst = d / tol; at = b; }
    if (Math.abs(bf[b] - expect.bf[k]) > (e > -100 ? 0 : 1)) bytesOff.push(b + ":" + bf[b] + "≠" + expect.bf[k]);
  });
  check(worst <= 1, what + ": float frequency data as Chrome's (worst bin " + at + ": " + ff[at] + " vs " + expect.ff[expect.bins.indexOf(at)] + ")");
  same(bytesOff, [], what + ": byte frequency data as Chrome's");
  check(ff2.every(function (v, i) { return v === ff[i]; }) === expect.sameQuantum, what + ": a second read without new samples smooths nothing");
}

globalThis.__scenario = [
  {
    name: "web-audio: the interfaces, an AudioContext's and an analyser's defaults, Chrome 158's errors",
    run() {
      same(["AudioContext", "BaseAudioContext", "AudioNode", "AnalyserNode", "MediaStreamAudioSourceNode", "AudioDestinationNode", "webkitAudioContext"].map(function (n) { return typeof globalThis[n]; }),
        ["function", "function", "function", "function", "function", "function", "undefined"], "the subset's interfaces (no webkitAudioContext, as Chrome)");
      ctx = new AudioContext();
      var d = ctx.destination;
      same([ctx.sampleRate, ctx.state, typeof ctx.baseLatency, typeof ctx.currentTime, Object.prototype.toString.call(d), d.maxChannelCount, d.numberOfInputs, d.numberOfOutputs, d.channelCount, d.channelCountMode, Object.prototype.toString.call(ctx), Object.getPrototypeOf(AudioContext.prototype) === BaseAudioContext.prototype],
        [48000, "running", "number", "number", "[object AudioDestinationNode]", 2, 1, 0, 2, "explicit", "[object AudioContext]", true], "the context (Chrome's line)");
      var a = ctx.createAnalyser();
      same([a.fftSize, a.frequencyBinCount, a.minDecibels, a.maxDecibels, a.smoothingTimeConstant, a.numberOfInputs, a.numberOfOutputs, a.channelCount, a.channelCountMode, a.channelInterpretation, a.context === ctx, Object.prototype.toString.call(a), a instanceof AudioNode],
        [2048, 1024, -100, -30, 0.8, 1, 1, 2, "max", "speakers", true, "[object AnalyserNode]", true], "an analyser (Chrome's line)");
      var F = "IndexSizeError: Failed to set the 'fftSize' property on 'AnalyserNode': ";
      same([1000, 16, 65536, 0, 33].map(function (v) { return thrown(function () { a.fftSize = v; }); }),
        [F + "The value provided (1000) is not a power of two.", F + "The FFT size provided (16) is outside the range [32, 32768].", F + "The FFT size provided (65536) is outside the range [32, 32768].",
          F + "The FFT size provided (0) is outside the range [32, 32768].", F + "The value provided (33) is not a power of two."], "fftSize errors");
      a.fftSize = "512";
      same(a.fftSize, 512, "fftSize = \"512\"");
      a.fftSize = 2048;
      same(thrown(function () { a.minDecibels = -20; }), "IndexSizeError: Failed to set the 'minDecibels' property on 'AnalyserNode': The minDecibels provided (-20) is greater than the maximum bound (-30).", "minDecibels");
      same(thrown(function () { a.maxDecibels = -120; }), "IndexSizeError: Failed to set the 'maxDecibels' property on 'AnalyserNode': The maxDecibels provided (-120) is less than the minimum bound (-100).", "maxDecibels");
      var T = "Failed to set the 'smoothingTimeConstant' property on 'AnalyserNode': ";
      same([2, -0.1, NaN].map(function (v) { return thrown(function () { a.smoothingTimeConstant = v; }); }),
        ["IndexSizeError: " + T + "The smoothing value provided (2) is outside the range [0, 1].", "IndexSizeError: " + T + "The smoothing value provided (-0.1) is outside the range [0, 1].", "TypeError: " + T + "The provided double value is non-finite."], "smoothingTimeConstant");
      same([thrown(function () { a.getFloatTimeDomainData([]); }), thrown(function () { a.getFloatTimeDomainData(new Uint8Array(4)); }), thrown(function () { a.getByteFrequencyData(new Float32Array(4)); }), thrown(function () { a.getByteTimeDomainData(); })],
        ["TypeError: Failed to execute 'getFloatTimeDomainData' on 'AnalyserNode': parameter 1 is not of type 'Float32Array'.", "TypeError: Failed to execute 'getFloatTimeDomainData' on 'AnalyserNode': parameter 1 is not of type 'Float32Array'.",
          "TypeError: Failed to execute 'getByteFrequencyData' on 'AnalyserNode': parameter 1 is not of type 'Uint8Array'.", "TypeError: Failed to execute 'getByteTimeDomainData' on 'AnalyserNode': 1 argument required, but only 0 present."], "get…Data arguments");
      var t = new Float32Array(4), tb = new Uint8Array(4), f = new Float32Array(4), fb = new Uint8Array(4);
      a.getFloatTimeDomainData(t); a.getByteTimeDomainData(tb); a.getFloatFrequencyData(f); a.getByteFrequencyData(fb);
      same([Array.from(t), Array.from(tb), Array.from(f, String), Array.from(fb)], [[0, 0, 0, 0], [128, 128, 128, 128], ["-Infinity", "-Infinity", "-Infinity", "-Infinity"], [0, 0, 0, 0]], "an unconnected analyser: silence (Chrome's line)");
      same(thrown(function () { var x = new AnalyserNode(ctx, { fftSize: 512, smoothingTimeConstant: 0.5 }); return x.fftSize + " " + x.smoothingTimeConstant; }), "ok 512 0.5", "new AnalyserNode(ctx, options)");
      same(thrown(function () { return new AnalyserNode(ctx, { minDecibels: -10 }); }), "IndexSizeError: Failed to construct 'AnalyserNode': maxDecibels (-30) must be greater than or equal to minDecibels (-10).", "options' decibels");
      same([thrown(function () { return new AnalyserNode(); }), thrown(function () { return new AnalyserNode({}); }), thrown(function () { return new AudioNode(); }), thrown(function () { return new BaseAudioContext(); }), thrown(function () { return new AudioDestinationNode(); })],
        ["TypeError: Failed to construct 'AnalyserNode': 1 argument required, but only 0 present.", "TypeError: Failed to construct 'AnalyserNode': parameter 1 is not of type 'BaseAudioContext'.", "TypeError: Failed to construct 'AudioNode': Illegal constructor",
          "TypeError: Failed to construct 'BaseAudioContext': Illegal constructor", "TypeError: Failed to construct 'AudioDestinationNode': Illegal constructor"], "constructors");
      same(thrown(function () { return new AudioContext(5); }), "TypeError: Failed to construct 'AudioContext': The provided value is not of type 'AudioContextOptions'.", "new AudioContext(5)");
      same([thrown(function () { return ctx.createMediaStreamSource(); }), thrown(function () { return ctx.createMediaStreamSource({}); }), thrown(function () { return ctx.createMediaStreamSource(new MediaStream()); })],
        ["TypeError: Failed to execute 'createMediaStreamSource' on 'AudioContext': 1 argument required, but only 0 present.", "TypeError: Failed to execute 'createMediaStreamSource' on 'AudioContext': parameter 1 is not of type 'MediaStream'.",
          "InvalidStateError: Failed to execute 'createMediaStreamSource' on 'AudioContext': MediaStream has no audio track"], "createMediaStreamSource errors");
      same([thrown(function () { return new MediaStreamAudioSourceNode(ctx); }), thrown(function () { return new MediaStreamAudioSourceNode(ctx, {}); })],
        ["TypeError: Failed to construct 'MediaStreamAudioSourceNode': 2 arguments required, but only 1 present.", "TypeError: Failed to construct 'MediaStreamAudioSourceNode': Failed to read the 'mediaStream' property from 'MediaStreamAudioSourceOptions': Required member is undefined."], "MediaStreamAudioSourceNode errors");
      var other = new AudioContext();
      same([thrown(function () { return a.connect(other.createAnalyser()); }), thrown(function () { return a.connect(5); }), a.connect(ctx.destination) === ctx.destination, thrown(function () { return a.connect(ctx.destination, 1); }), thrown(function () { return a.connect(ctx.createAnalyser(), 0, 1); }), thrown(function () { return ctx.destination.connect(a); })],
        ["InvalidAccessError: Failed to execute 'connect' on 'AudioNode': cannot connect to an AudioNode belonging to a different audio context.", "TypeError: Failed to execute 'connect' on 'AudioNode': Overload resolution failed.", true,
          "IndexSizeError: Failed to execute 'connect' on 'AudioNode': output index (1) exceeds number of outputs (1).", "IndexSizeError: Failed to execute 'connect' on 'AudioNode': input index (1) exceeds number of inputs (1).", "IndexSizeError: Failed to execute 'connect' on 'AudioNode': output index (0) exceeds number of outputs (0)."], "connect");
      same([thrown(function () { return a.disconnect(ctx.createAnalyser()); }), thrown(function () { return a.disconnect(); }), thrown(function () { return a.disconnect(); })],
        ["InvalidAccessError: Failed to execute 'disconnect' on 'AudioNode': the given destination is not connected.", "ok undefined", "ok undefined"], "disconnect");
      same(A.calls, [], "no capture without a source");
      other.close().then(function () { S.otherClose = other.state; });
      other.close().then(function () {}, function (e) { S.closedClose = e.name + ": " + e.message; });
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) { S.stream = s; });
    },
  },
  {
    name: "web-audio: a source on getUserMedia's stream opens the capture; the analyser against Chrome's reads",
    run() {
      same([S.otherClose, S.closedClose], ["closed", "InvalidStateError: Cannot close a closed AudioContext."], "close, then close again (Chrome's message)");
      src = ctx.createMediaStreamSource(S.stream);
      same([A.calls, src.mediaStream === S.stream, src.numberOfInputs, src.numberOfOutputs, Object.prototype.toString.call(src)], [["open"], true, 0, 1, "[object MediaStreamAudioSourceNode]"], "the capture opens with the source");
      an = ctx.createAnalyser();
      var dry = new Float32Array(4); A.frame = 6144; an.getFloatTimeDomainData(dry);
      same(Array.from(dry), [0, 0, 0, 0], "an analyser the source does not reach: silence");
      check(src.connect(an) === an, "connect returns its destination");
      __chromeReads.forEach(function (r) {
        if (r.label[0] === "e") { an.fftSize = 256; an.smoothingTimeConstant = 0; an.minDecibels = -90; an.maxDecibels = -10; }
        if (r.label[0] === "f") an.fftSize = 32;
        compare(r);
      });
    },
  },
  {
    name: "web-audio: a disabled track reads silence; suspend / resume / close drive the capture; statechange",
    run() {
      var t = S.stream.getAudioTracks()[0], buf = new Float32Array(32);
      t.enabled = false; an.getFloatTimeDomainData(buf);
      same(buf.every(function (v) { return v === 0; }), true, "track.enabled = false: silence (Chrome)");
      t.enabled = true; an.getFloatTimeDomainData(buf);
      same(buf.some(function (v) { return v !== 0; }), true, "enabled again: the signal");
      S.events = [];
      ctx.onstatechange = function () { S.events.push(ctx.state); };
      ctx.suspend();
      same(A.calls, ["open", "close"], "suspend closes the capture");
      an.getFloatTimeDomainData(buf);
      same(buf.every(function (v) { return v === 0; }), true, "a suspended context: silence");
      S.t0 = ctx.currentTime;
      ctx.resume();
      same(A.calls, ["open", "close", "open"], "resume opens it again");
    },
  },
  {
    name: "web-audio: track.stop() closes the capture; RecoTravels' meter (dBFS rising with the signal)",
    run() {
      same(S.events, ["running", "running"], "statechange: one per change, as tasks (the state at dispatch)");
      S.stream.getAudioTracks()[0].stop();
      same(A.calls, ["open", "close", "open", "close"], "the track stopped: the capture closes");
      // the meter of components/voice-recorder.tsx on a new stream (fftSize 1024, RMS → dBFS), read along the ramp
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        var c = new AudioContext(), a = c.createAnalyser();
        a.fftSize = 1024;
        c.createMediaStreamSource(stream).connect(a);
        var buffer = new Float32Array(a.fftSize), levels = [];
        for (var f = 1024; f <= 48000; f += 3840) { // (80 ms apart)
          A.frame = f;
          a.getFloatTimeDomainData(buffer);
          var sum = 0; for (var i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
          var rms = Math.sqrt(sum / buffer.length);
          levels.push(Math.round(rms > 0 ? 20 * Math.log10(rms) : -160));
        }
        S.levels = levels;
        // the waveform (components/voice-input-waveform.tsx): amplitude = (dB + 50) / 44, clamped to [0.12, 1]
        S.bars = levels.map(function (db) { return Math.round(Math.max(0.12, Math.min(1, (db + 50) / 44)) * 100) / 100; });
        c.close();
        stream.getTracks().forEach(function (t) { t.stop(); });
      });
    },
  },
  {
    name: "web-audio: the meter's levels and bars",
    run() {
      check(S.levels.every(function (v, i) { return i === 0 || v >= S.levels[i - 1]; }), "dBFS never falls while the tone ramps up: " + S.levels);
      same([S.levels[0] < -25, S.levels[S.levels.length - 1]], [true, -5], "from quiet to the tone's 0.8 peak (RMS ~0.57: -5 dBFS)");
      check(S.bars[S.bars.length - 1] > 0.95 && S.bars[0] < 0.5, "the bars rise from low to full: " + S.bars);
      same(A.calls.slice(4), ["open", "close"], "the meter's capture opened, then closed with its context");
    },
  },
];
