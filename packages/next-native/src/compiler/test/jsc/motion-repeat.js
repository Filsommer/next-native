// repeat / repeatType / repeatDelay, keyframes with times, per-key transform timings and stop() of the motion shim
// (src/runtime/shims/motion.js) in JavaScriptCore over motion-repeat-lab.tsx.fixture: the inline `animation` and the
// runtime keyframes (`$keyframes`, NNStyleTable.define) each element gets; the values they play are checked against
// Motion's tracks by motion-shim.test.ts ("emitted CSS animations"). Expected values: Motion 12.42.2.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function byTestId(id) { return nn.find(-1, function (n) { return n.props["data-testid"] === id; }); }
function style(id) { var n = byTestId(id); return (n && n.props.style) || {}; }
function log() { return nn.text(byTestId("log")); }
function tap(id) { return nn.tap(byTestId(id)); }
/** the element's animations: [{name, dur, delay, iter, dir, fill, stops}] */
function anims(id) {
  var s = style(id), a = String(s.animation || ""), frames = s.$keyframes ? JSON.parse(s.$keyframes) : {};
  return a ? a.split(", ").map(function (x) {
    var p = x.split(" ");
    return { name: p[0], dur: parseFloat(p[1]), delay: parseFloat(p[3]), iter: p[4], dir: p[5], fill: p[6], stops: frames[p[0]] };
  }) : [];
}
function deg(t) { var m = /rotate\((-?[\d.e-]+)deg\)/.exec(t || ""); return m ? +m[1] : null; }
function tx(t) { var m = /translateX\((-?[\d.e-]+)px\)/.exec(t || ""); return m ? +m[1] : null; }

globalThis.__scenario = [
  {
    name: "mount",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      // the first commit: what an entrance with a track starts, all of it together (skeptic M2)
      globalThis.__dflt = style("dflt").animation;
      var d = anims("dflt"), props = {};
      d.forEach(function (a) { (a.stops || []).forEach(function (s) { Object.keys(s[1]).forEach(function (k) { props[k] = 1; }); }); });
      nn.check(d.length >= 1 && props.opacity && props.transform && +style("dflt")["--nn-motion-epoch"] > 0,
        "default entrance (opacity tween, y / scale springs): opacity starts with y and scale at the first commit, one epoch: " + JSON.stringify(style("dflt")));
    },
  },
  {
    name: "repeat on mount without initial: a CSS animation over runtime keyframes",
    run: function () {
      var a = anims("spin");
      nn.check(a.length === 1 && a[0].dur === 1 && a[0].iter === "infinite" && a[0].dir === "normal", "spinner: one infinite 1 s animation: " + style("spin").animation);
      nn.check(a[0] && a[0].stops.length === 2 && deg(a[0].stops[0][1].transform) === 0 && deg(a[0].stops[1][1].transform) === 360 && a[0].stops[0][1].animationTimingFunction === "linear",
        "from rotate(0) (Motion reads the identity) to 360deg, linear: " + style("spin").$keyframes);
      nn.check(!/transform/.test(style("spin").transition || ""), "no transform transition under it: " + style("spin").transition);
      var p = anims("pulse");
      nn.check(p.length === 1 && p[0].dur === 2 && p[0].stops.length === 3 && p[0].stops[1][0] === 0.3 && p[0].stops[1][1].opacity === "0.6" && /scale\(1\.2\)/.test(p[0].stops[1][1].transform),
        "keyframes with times: scale and opacity share one animation's stops (0, 0.3, 1): " + style("pulse").$keyframes);
      nn.check(anims("still").length === 0 && /opacity 0\.2s/.test(style("still").transition || ""), "no repeat, one timing: a transition as before: " + JSON.stringify(style("still")));
      nn.check(style("dflt").animation === globalThis.__dflt, "the entrance's own render emits nothing again (a running track would restart): " + style("dflt").animation + " vs " + globalThis.__dflt);
      var s = anims("sprv");
      nn.check(s.length === 1 && Math.abs(s[0].dur - 1.15) < 1e-6 && s[0].dir === "alternate", "a repeating spring on mount: Motion's 1.15 s iterations (the change 0 -> 60 known): " + style("sprv").animation);
      nn.check(anims("dzero").length === 0 && style("dzero").opacity === 0.2, "duration 0 + repeatDelay: the last keyframe held, nothing animated (Motion's): " + JSON.stringify(style("dzero")));
      var m = anims("mixd");
      nn.check(m.length === 2 && m[0].iter === "infinite" && m[0].delay <= 0 && m[0].delay > -1 && m[1].iter === "1" && m[1].fill === "backwards" && Math.abs(m[0].delay + 0.5) < 0.05,
        "x once + rotate forever: the infinite part first, started with the finite one (delay -0.5 s, its period from the hand-off), the finite one over it: " + style("mixd").animation);
    },
  },
  {
    name: "after the entrance: reverse with repeatDelay, an odd mirror count, keys timed apart",
    run: function () {
      var r = anims("rev");
      nn.check(r.length === 1 && Math.abs(r[0].dur - 0.6) < 1e-6 && r[0].iter === "1.5" && r[0].fill === "both",
        "reverse + repeatDelay: two iterations per 0.6 s period, 1.5 of them: " + style("rev").animation);
      var st = r[0] ? r[0].stops.map(function (s) { return s[0] + ":" + s[1].opacity; }).join(" ") : "";
      nn.check(st === "0:0 0.33333:1 0.5:1 0.83333:0 1:0", "forward 0.2 s, held 0.1 s, back 0.2 s, held: " + st);
      nn.check(style("rev").opacity === 1, "its base value: the end (an even count of repeats): " + style("rev").opacity);
      globalThis.__odd = style("odd").animation;
      var o = anims("odd");
      nn.check(o.length === 1 && o[0].iter === "1" && tx(style("odd").transform) === 0, "an odd count of mirror repeats ends where it started (Motion's final keyframe): " + JSON.stringify(style("odd")));
      var x = anims("xs");
      // (sampled from 0.25 s before the emission: a list native carries onto the element's earlier clock may show early)
      nn.check(x.length === 1 && Math.abs(x[0].dur - 0.85) < 1e-6 && Math.abs(x[0].delay + 0.25) < 1e-6 && x[0].stops.length >= 45, "x (0.3 s) and scale (0.6 s): one composed transform, sampled: " + style("xs").animation);
      var mid = x[0] && x[0].stops.filter(function (s) { return Math.abs(s[0] - 0.55 / 0.85) < 0.01; })[0];
      nn.check(mid && tx(mid[1].transform) === 100 && /scale\(1\.2[45]/.test(mid[1].transform), "at 0.3 s x is at its end, scale half way: " + (mid && mid[1].transform));
    },
  },
  {
    name: "onAnimationComplete after the last iteration",
    run: function () {
      nn.check(log().indexOf("rev-done") >= 0, "complete after 3 × 0.2 s + 2 × 0.1 s: " + log());
      tap("stop-spinning");
      globalThis.__rev = style("rev").animation;
    },
  },
  {
    name: "a re-targeted spinner stops looping, from where it is",
    run: function () {
      nn.check(style("odd").animation === globalThis.__odd && style("rev").animation === globalThis.__rev && style("odd").transform === "translateX(0px)",
        "a re-render (the page's state) restarts nothing, also where the end is not the target: " + style("odd").animation + " " + style("odd").transform);
      var a = anims("toggle");
      nn.check(a.length === 1 && a[0].iter === "1" && Math.abs(a[0].dur - 0.3) < 1e-6, "one 0.3 s animation back to 0: " + style("toggle").animation);
      var from = a[0] && deg(a[0].stops[0][1].transform);
      nn.check(from != null && from > 0 && from < 360 && deg(a[0].stops[a[0].stops.length - 1][1].transform) === 0, "from its presented angle to 0: " + (a[0] && JSON.stringify(a[0].stops)));
      tap("busy");
    },
  },
  {
    name: "variants: a repeating child's transition, staggered",
    run: function () {
      var td = anims("tdot");
      nn.check(td.length === 1 && td[0].iter === "infinite" && td[0].stops.length === 3 && /-12px/.test(td[0].stops[1][1].transform),
        "variant child mounted in its state, keyframes ending where they start: it bounces (skeptic M4): " + style("tdot").animation);
      var d0 = anims("dot-0"), d1 = anims("dot-1");
      nn.check(d0.length === 1 && d0[0].iter === "infinite" && d0[0].stops.length === 3, "dot 0 bounces forever: " + style("dot-0").animation);
      nn.check(d1.length === 1 && d1[0].delay > 0.15 && d1[0].delay < 0.21, "dot 1 0.2 s later (staggerChildren): " + style("dot-1").animation);
      tap("ctl-go");
    },
  },
  {
    name: "controls.stop(): values where they are",
    run: function () {
      nn.check(log().indexOf("ctl-stopped") >= 0, log());
      var x = tx(style("ctl").transform), r = deg(style("ctl-spin").transform);
      nn.check(x > 25 && x < 70 && anims("ctl").length === 0, "x stopped near 40 (linear 1 s, 0.4 s in), no animation: " + JSON.stringify(style("ctl")));
      nn.check(r > 90 && r < 250 && anims("ctl-spin").length === 0, "the spinner stopped near 144deg: " + JSON.stringify(style("ctl-spin")));
      nn.check(/transform 0s/.test(style("ctl").transition || ""), "at once: " + style("ctl").transition);
      tap("imp-go");
    },
  },
  {
    name: "imperative: repeat, per-key timing, stop()",
    run: function () {
      // where it stopped: its time when stop() ran (the timer fires late under load: the angle follows a.time)
      var r = deg(style("imp").transform), t = /imp-stopped:([\d.]+)/.exec(log()), at = t ? (360 * +t[1]) % 360 : NaN;
      nn.check(t && +t[1] >= 0.29 && Math.abs(r - at) < 6 && !style("imp").animation, "stopped at its time's angle (" + at + "deg), no animation left: " + JSON.stringify(style("imp")) + " " + log());
      nn.check(log().indexOf("pk-done") >= 0 && tx(style("imp-pk").transform) === 50 && /scale\(2\)/.test(style("imp-pk").transform), "x (0.2 s) and scale (0.5 s): done at their ends: " + JSON.stringify(style("imp-pk")));
      nn.check(!style("imp-pk").animation, "nothing left running after the last: " + style("imp-pk").animation);
      var q = anims("seq-a"), x = q[0] && q[0].stops.map(function (s) { return s[0] + ":" + tx(s[1].transform) + "/" + s[1].opacity; }).join(" ");
      nn.check(q.length === 1 && Math.abs(q[0].dur - 0.5) < 1e-6 && q[0].iter === "infinite" && q[0].dir === "alternate",
        "a sequence repeated: its timeline (0.5 s) as one animation, reversed every other time: " + style("seq-a").animation);
      nn.check(x === "0:0/1 0.4:30/1 1:30/0.5", "x over its first 0.2 s, opacity after it: " + x);
    },
  },
];
