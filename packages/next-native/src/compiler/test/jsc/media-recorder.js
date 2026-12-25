// getUserMedia({ audio }) + MediaRecorder (src/runtime/web/media-recorder.js) over a fake recorder (`__fakeMic`, the
// harness's __nnWeb.mic). Expected values: Chrome 158 on the probe page (
// its chrome-* lines): messages, states, the event order; and the native differences (AAC in MP4 only, one clip at
// stop, the clip a Blob over the recorded file).
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var M = { calls: [], pending: {}, state: "prompt" };
globalThis.__fakeMic = function (op, arg, id) {
  if (op === "state") return M.state;
  // (pause / resume / stop name the start they belong to: logged bare when it is the last start's, microphone-native-
  // recorder fix)
  M.calls.push(op + (arg && !(op !== "start" && arg === String(M.started)) ? " " + arg : ""));
  if (op === "start") M.started = id;
  if (id) M.pending[op] = id;
  return "";
};
var reply = function (op, error, value) { var id = M.pending[op]; delete M.pending[op]; __nnWebResolve(id, error, value); };
var S = {};
var settle = function (tag, p) { p.then(function (v) { S[tag] = { ok: v }; }, function (e) { S[tag] = { err: e.name + ": " + e.message, dom: e instanceof DOMException }; }); };
var thrown = function (fn) { try { var v = fn(); return "ok " + v; } catch (e) { return e.name + ": " + e.message; } };
var MIME = "audio/mp4;codecs=mp4a.40.2";
var G = "Failed to execute 'getUserMedia' on 'MediaDevices': ";
var log = [];
var watch = function (r) {
  ["start", "pause", "resume", "stop", "error"].forEach(function (t) {
    r.addEventListener(t, function (e) { log.push(t + " " + r.state + (t === "start" ? " " + r.mimeType : "") + (t === "error" ? " " + e.error.name + " " + (e instanceof ErrorEvent) : "")); });
  });
  r.ondataavailable = function (e) { log.push("dataavailable " + r.state + " " + e.data.size + " " + e.data.type + " " + (e instanceof BlobEvent) + " " + typeof e.timecode); S.blob = e.data; };
};
var rec; var stream;

globalThis.__scenario = [
  {
    name: "media-recorder: the API's shape, isTypeSupported, Chrome's argument errors, a permission prompt",
    run() {
      check("mediaDevices" in navigator && navigator.mediaDevices === navigator.mediaDevices, "navigator.mediaDevices, [SameObject]");
      same([navigator.mediaDevices, MediaRecorder.prototype, MediaStream.prototype, MediaStreamTrack.prototype].map(function (o) { return Object.prototype.toString.call(o); }),
        ["[object MediaDevices]", "[object MediaRecorder]", "[object MediaStream]", "[object MediaStreamTrack]"], "toString tags");
      same(["", "audio/mp4", "audio/mp4;codecs=mp4a.40.2", 'audio/mp4; codecs="mp4a.40.2"', "audio/mp4;codecs=aac", "AUDIO/MP4", "audio/ogg", "audio/aac"].map(MediaRecorder.isTypeSupported),
        [true, true, true, true, false, false, false, false], "isTypeSupported as Chrome 158 (its eight answers here)");
      same(["audio/webm", "audio/webm;codecs=opus", "audio/mp4;codecs=opus", "video/mp4"].map(MediaRecorder.isTypeSupported), [false, false, false, false], "no WebM / Opus / video natively (Chrome: true)");
      settle("perm", navigator.permissions.query({ name: "microphone" }));
      settle("none", navigator.mediaDevices.getUserMedia());
      settle("empty", navigator.mediaDevices.getUserMedia({}));
      settle("audioFalse", navigator.mediaDevices.getUserMedia({ audio: false }));
      settle("five", navigator.mediaDevices.getUserMedia(5));
      settle("video", navigator.mediaDevices.getUserMedia({ audio: true, video: true }));
      same(thrown(function () { return new MediaRecorder(); }), "TypeError: Failed to construct 'MediaRecorder': 1 argument required, but only 0 present.", "new MediaRecorder()");
      same(thrown(function () { return new MediaRecorder({}); }), "TypeError: Failed to construct 'MediaRecorder': parameter 1 is not of type 'MediaStream'.", "new MediaRecorder({})");
      same(thrown(function () { return new MediaStreamTrack(); }), "TypeError: Failed to construct 'MediaStreamTrack': Illegal constructor", "new MediaStreamTrack()");
      same(M.calls, [], "nothing asked of native yet");
      settle("gum", navigator.mediaDevices.getUserMedia({ audio: true }));
    },
  },
  {
    name: "media-recorder: the errors' results; the prompt answered; the stream and an idle recorder",
    run() {
      same(S.perm.ok.state, "prompt", "permissions.query microphone: the platform's state");
      same([S.none.err, S.empty.err, S.audioFalse.err], [0, 0, 0].map(function () { return "TypeError: " + G + "At least one of audio and video must be requested"; }), "no audio / video");
      same(S.five.err, "TypeError: " + G + "The provided value is not of type 'UserMediaStreamConstraints'.", "not a dictionary");
      same([S.video.err, S.video.dom], ["NotAllowedError: Permission denied", true], "video: refused (no camera natively)");
      same(M.calls, ["ask"], "the prompt asked once");
      check(S.gum === undefined, "getUserMedia waits for the answer");
      reply("ask", null, "granted");
    },
  },
  {
    name: "media-recorder: a stream, an idle recorder's errors, start()",
    run() {
      stream = S.gum.ok;
      var t = stream.getAudioTracks()[0];
      same([stream instanceof MediaStream, stream.active, stream.getTracks().length, stream.getVideoTracks().length, stream.getTrackById(t.id) === t, stream.id.length], [true, true, 1, 0, true, 36], "the stream");
      same([t.kind, t.readyState, t.enabled, t.muted, t.id.length, t.contentHint], ["audio", "live", true, false, 36, ""], "its track");
      same(thrown(function () { return new MediaRecorder(stream, { mimeType: "audio/ogg" }); }),
        "NotSupportedError: Failed to construct 'MediaRecorder': Failed to initialize native MediaRecorder the type provided (audio/ogg) is not supported.", "unsupported type: Chrome's NotSupportedError");
      same(thrown(function () { return new MediaRecorder(stream, { mimeType: "audio/webm" }).mimeType; }).slice(0, 17), "NotSupportedError", "audio/webm natively: NotSupportedError (feature-test with isTypeSupported)");
      same(new MediaRecorder(stream, { mimeType: "audio/mp4" }).mimeType, "audio/mp4", "the type asked for, until the start event");
      rec = new MediaRecorder(stream);
      same([rec.state, rec.mimeType, rec.stream === stream, rec.audioBitsPerSecond, rec.videoBitsPerSecond, rec.onstart, rec.ondataavailable], ["inactive", "", true, 128000, 2500000, null, null], "idle recorder (Chrome's values)");
      same([thrown(function () { return rec.stop(); }), thrown(function () { return rec.pause(); }), thrown(function () { return rec.resume(); }), thrown(function () { return rec.requestData(); })],
        ["ok undefined", "InvalidStateError: Failed to execute 'pause' on 'MediaRecorder': The MediaRecorder's state is 'inactive'.",
          "InvalidStateError: Failed to execute 'resume' on 'MediaRecorder': The MediaRecorder's state is 'inactive'.",
          "InvalidStateError: Failed to execute 'requestData' on 'MediaRecorder': The MediaRecorder's state is 'inactive'."], "inactive: stop() a no-op, the rest InvalidStateError");
      watch(rec);
      rec.start(250);
      same([rec.state, rec.mimeType], ["recording", ""], "start(): recording at once, mimeType set by the start event");
      same(thrown(function () { return rec.start(); }), "InvalidStateError: Failed to execute 'start' on 'MediaRecorder': The MediaRecorder's state is 'recording'.", "start() twice");
      same(M.calls.slice(1), ["start 128000"], "native start with the bit rate");
    },
  },
  {
    name: "media-recorder: start event after the platform records; pause, resume, stop: Chrome's order; the clip",
    run() {
      same(log, [], "no start event before the platform records");
      reply("start", null, "");
      rec.pause(); rec.pause(); rec.resume(); rec.resume();
      rec.stop();
      same(rec.state, "inactive", "stop(): inactive at once");
      same(M.calls.slice(2), ["pause", "resume", "stop"], "native pause, resume (once each), stop");
      reply("stop", null, JSON.stringify({ path: JSON.parse(__test.pickedFile()).path, size: 3 }));
    },
  },
  {
    name: "media-recorder: the clip's Blob reads the recorded file",
    run() {
      same(log, ["start inactive " + MIME, "pause inactive", "resume inactive", "dataavailable inactive 3 " + MIME + " true number", "stop inactive"], "events as tasks after the calls (Chrome: start, pause, resume, then dataavailable, stop; the state already inactive)");
      check(S.blob instanceof Blob, "the clip is a Blob");
      settle("text", S.blob.text());
      var fd = new FormData();
      fd.append("audio", S.blob, "clip.m4a");
      same([fd.get("audio").size, fd.get("audio").type, fd.get("audio").name], [3, MIME, "clip.m4a"], "FormData takes it as a File");
    },
  },
  {
    name: "media-recorder: track.stop() ends the recording; a start the platform refuses; an interruption",
    run() {
      same(S.text.ok, "abc", "the Blob's bytes are the recorded file's");
      log = [];
      rec = new MediaRecorder(stream);
      watch(rec);
      rec.start();
      reply("start", null, "");
      stream.getTracks()[0].stop();
      same([rec.state, stream.active], ["recording", false], "track.stop(): the recorder still recording (a task later: Chrome)");
    },
  },
  {
    name: "media-recorder: … the recorder stopped",
    run() {
      same(M.calls.slice(-2), ["start 128000", "stop"], "native stop after the track ended");
      reply("stop", null, JSON.stringify({ path: "", size: 0 }));
      same(log.slice(0, 1), ["start recording " + MIME], "start");
    },
  },
  {
    name: "media-recorder: … dataavailable, stop; a start on an ended stream; a refused start",
    run() {
      same(log, ["start recording " + MIME, "dataavailable inactive 0 " + MIME + " true number", "stop inactive"], "track ended: dataavailable, stop");
      same(thrown(function () { new MediaRecorder(stream).start(); }), "NotSupportedError: Failed to execute 'start' on 'MediaRecorder': There was an error starting the MediaRecorder.", "start() on an ended stream (Chrome's)");
      log = [];
      M.state = "granted";
      settle("gum2", navigator.mediaDevices.getUserMedia({ audio: true }));
    },
  },
  {
    name: "media-recorder: … a start the platform refuses: error, dataavailable, stop",
    run() {
      same(M.calls.slice(-1), ["stop"], "granted: no prompt");
      stream = S.gum2.ok;
      rec = new MediaRecorder(stream);
      watch(rec);
      rec.start();
      reply("start", "NotReadableError", "Could not start audio source");
    },
  },
  {
    name: "media-recorder: … refused; then an interruption while recording",
    run() {
      same(rec.state, "inactive", "inactive after the refusal");
      reply("stop", null, "");
      rec = new MediaRecorder(stream);
      watch(rec);
      rec.start();
      reply("start", null, "");
      __nnWebEvent("mic", JSON.stringify({ error: "The recording was interrupted" }));
      reply("stop", null, "");
    },
  },
  {
    name: "media-recorder: … and a denial",
    run() {
      same(log, ["error inactive NotReadableError true", "dataavailable inactive 0 " + MIME + " true number", "stop inactive",
        "start inactive " + MIME, "error inactive UnknownError true", "dataavailable inactive 0 " + MIME + " true number", "stop inactive"], "refused start / interruption: error, dataavailable, stop");
      M.state = "denied";
      settle("denied", navigator.mediaDevices.getUserMedia({ audio: true }));
      settle("perm2", navigator.permissions.query({ name: "microphone" }));
    },
  },
  {
    name: "media-recorder: denied: NotAllowedError, no prompt",
    run() {
      same([S.denied.err, S.denied.dom, S.perm2.ok.state], ["NotAllowedError: Permission denied", true, "denied"], "denied (Chrome's error)");
      same(M.calls.filter(function (c) { return c === "ask"; }).length, 1, "asked once in the whole run");
      M.state = "granted";
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) { stream = s; });
    },
  },
  // microphone-native-recorder fix (its scripts/skeptic-two.js):
  // a second recorder's refused start must not stop the first one's recording (natively: "stop" only stops the
  // recording its start began; Chrome records both)
  {
    name: "media-recorder: two recorders: A records",
    run() {
      log = []; M.calls = [];
      var A = (S.A = new MediaRecorder(stream)), B = (S.B = new MediaRecorder(stream));
      [["A", A], ["B", B]].forEach(function (x) {
        ["start", "stop", "error"].forEach(function (t) { x[1].addEventListener(t, function (e) { log.push(x[0] + " " + t + (t === "error" ? " " + e.error.name : "")); }); });
        x[1].addEventListener("dataavailable", function (e) { log.push(x[0] + " dataavailable " + e.data.size); });
      });
      A.start(); S.aStart = M.started; reply("start", null, "");
    },
  },
  {
    name: "media-recorder: two recorders: B.start() while A records: refused",
    run() {
      same(log, ["A start"], "A started");
      S.B.start();
      reply("start", "NotReadableError", "next-native records one clip at a time");
    },
  },
  {
    name: "media-recorder: two recorders: B gets an empty clip, A records on",
    run() {
      same(M.calls, ["start 128000", "start 128000"], "B's refused start asks nothing more of native");
      same([S.A.state, S.B.state], ["recording", "inactive"], "states");
      same(log.slice(1), ["B error NotReadableError", "B dataavailable 0", "B stop"], "B: error, an empty clip, stop");
      S.A.stop();
      same(M.calls.slice(-1), ["stop " + S.aStart], "A's stop names A's start");
      reply("stop", null, JSON.stringify({ path: JSON.parse(__test.pickedFile()).path, size: 3 }));
    },
  },
  {
    name: "media-recorder: two recorders: A's clip",
    run() {
      same(log.filter(function (l) { return l.indexOf("A ") === 0; }), ["A start", "A dataavailable 3", "A stop"], "A gets its own clip");
    },
  },
];
