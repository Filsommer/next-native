// devicemotion / deviceorientation (src/runtime/web/motion.js) in JavaScriptCore over a fake native (motion.test.ts):
// NN_FAKE_GATE "1" plays iOS (Safari's requestPermission), else Android (Chrome: none). Samples are fed through
// __nnWebEvent as the natives send them.
var calls = [];
var gate = globalThis.__fakeGate === true;
__nnWeb.motion = function (op, kinds) {
  if (op === "info") return JSON.stringify({ gate: gate, declared: true, sensors: gate ? "agrq" : "agrqQ", interval: gate ? 1000 / 60 : 16 });
  calls.push(op + (kinds ? ":" + kinds : ""));
  return "";
};
var events = [];
function feed(sample) { __nnWebEvent("motion", JSON.stringify(sample)); }
// a quaternion [x, y, z, w] for a rotation of `deg` about a unit axis
function q(axis, deg) { var h = deg * Math.PI / 360, s = Math.sin(h); return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)]; }
function onMotion(e) { events.push(e); }
function onOrientation(e) { events.push(e); }
globalThis.__scenario = [
  {
    name: "shape",
    run() {
      nn.check(typeof DeviceMotionEvent === "function" && typeof DeviceOrientationEvent === "function", "constructors exist");
      nn.check(typeof DeviceMotionEvent.requestPermission === "function" && typeof DeviceOrientationEvent.requestPermission === "function", "requestPermission on both classes");
      if (!gate) DeviceMotionEvent.requestPermission().then(function (v) { nn.check(v === "granted", "Android: granted at once, no gesture, as Chrome 156: " + v); });
      var e = new DeviceMotionEvent("devicemotion");
      nn.check(e.acceleration === null && e.rotationRate === null && e.interval === 0, "empty DeviceMotionEvent");
      var o = new DeviceOrientationEvent("deviceorientation", { alpha: 10 });
      nn.check(o.alpha === 10 && o.beta === null && o.absolute === false, "DeviceOrientationEvent init");
      nn.check("ondevicemotion" in window && window.ondevicemotion === null, "ondevicemotion property");
      // Safari has no deviceorientationabsolute: a compass feature test must not pick a dead event (JSC is iOS's engine)
      if (gate) nn.check(!("ondeviceorientationabsolute" in window), "no ondeviceorientationabsolute property on iOS");
      nn.check(Object.prototype.toString.call(e) === "[object DeviceMotionEvent]", "toStringTag");
      nn.check(calls.length === 0, "no sensor started by feature detection: " + calls.join(","));
    },
  },
  {
    name: "listen",
    run() {
      window.addEventListener("devicemotion", onMotion);
      window.ondeviceorientation = onOrientation;
      if (gate) {
        nn.check(calls.length === 0, "iOS: nothing starts before the permission: " + calls.join(","));
        DeviceMotionEvent.requestPermission().then(function () { nn.check(false, "granted without a gesture"); }, function (err) {
          nn.check(err.name === "NotAllowedError", "iOS: requestPermission outside a gesture: " + err.name);
        });
      } else {
        nn.check(calls.join(",") === "start:m,start:mo", "started as listeners came: " + calls.join(","));
      }
    },
  },
  {
    name: "samples",
    run() {
      if (gate) return;
      feed({ a: [0.123, -0.051, 0.0], g: [0.04, 9.806, 0.16], r: [5.7296, -0.01, 12.34], q: q([1, 0, 0], 30) });
      feed({ g: [0.04, 9.806, 0.15], q: q([1, 0, 0], 30.04) }); // < 0.1°: no orientation event
      feed({ q: q([1, 0, 0], 30.1) }); // one rounding step: an event (30.1 - 30 is 0.1000…01; Chromium's |Δ| >= 0.1)
      feed({ q: q([0, 0, 1], 90) });
    },
  },
  {
    name: "events",
    run() {
      if (gate) return;
      var m = events.filter(function (e) { return e.type === "devicemotion"; });
      var o = events.filter(function (e) { return e.type === "deviceorientation"; });
      nn.check(m.length === 2, "two devicemotion events: " + m.length);
      var e = m[0];
      nn.check(e.isTrusted && e.interval === 16 && e.bubbles === false && e.cancelable === false, "motion event: trusted, interval 16, not bubbling");
      nn.check(e.acceleration.x === 0.1 && e.acceleration.y === -0.1 && e.acceleration.z === 0, "acceleration rounded to 0.1: " + [e.acceleration.x, e.acceleration.y, e.acceleration.z]);
      nn.check(e.accelerationIncludingGravity.y === 9.8 && Math.abs(e.accelerationIncludingGravity.z - 0.2) < 1e-9, "with gravity: " + [e.accelerationIncludingGravity.x, e.accelerationIncludingGravity.y, e.accelerationIncludingGravity.z]);
      nn.check(Math.abs(e.rotationRate.alpha - 5.7) < 1e-9 && Math.abs(e.rotationRate.beta) < 1e-9 && Math.abs(e.rotationRate.gamma - 12.3) < 1e-9, "rotation rate (deg/s, 0.1): " + [e.rotationRate.alpha, e.rotationRate.beta, e.rotationRate.gamma]);
      nn.check(m[1].acceleration === null && m[1].rotationRate === null, "fields without a reading are null");
      nn.check(o.length === 3, "orientation: change < 0.1° skipped, one 0.1° step fired: " + o.length + " " + o.map(function (x) { return x.beta; }));
      nn.check(o[0].alpha === 0 && o[0].beta === 30 && o[0].gamma === 0 && o[0].absolute === false, "30° about x: beta 30: " + [o[0].alpha, o[0].beta, o[0].gamma]);
      nn.check(o[2].alpha === 90 && o[2].beta === 0 && o[2].gamma === 0, "90° about z: alpha 90: " + [o[2].alpha, o[2].beta, o[2].gamma]);
    },
  },
  {
    name: "stop",
    run() {
      window.removeEventListener("devicemotion", onMotion);
      window.ondeviceorientation = null;
      nn.check(calls[calls.length - 1] === (gate ? undefined : "stop"), "stopped with the last listener: " + calls.join(","));
    },
  },
];
