"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

// Stack: a slab slides over the tower; tap to drop it. What overhangs falls off, the rest is the next floor; a miss
// ends the run. three.js draws it into a <canvas> (WebGL), so next-native runs this file as a web island (WebView).
// Procedural geometry and colours only. While playing, every 2 s: the frame rate and the longest frame to `report`
// (optional) and the console.

const H = 0.5; // slab height
const START = 3; // first slab's side
const SPEED = 3.2; // units per second at score 0

type Slab = { mesh: THREE.Mesh; x: number; z: number; w: number; d: number };
type Debris = { mesh: THREE.Mesh; vy: number; spin: THREE.Vector3 };

const colour = (i: number) => new THREE.Color().setHSL(((i * 9 + 200) % 360) / 360, 0.65, 0.58);

type Sample = { fps: number; worstMs: number; frames: number; w: number; h: number; dpr: number; ua: string };

export function StackGame({ report }: { report?: (s: Sample) => Promise<void> }) {
  const box = useRef<HTMLDivElement>(null);
  const [score, setScore] = useState(0);
  const [best, setBest] = useState(0);
  const [state, setState] = useState<"ready" | "play" | "over">("ready");
  const [fps, setFps] = useState(0);
  const tap = useRef<() => void>(() => {});
  const send = useRef(report);
  send.current = report;

  useEffect(() => {
    const el = box.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3));
    renderer.domElement.style.display = "block";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#101522");
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(6, 12, 4);
    scene.add(sun);

    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    let tower: Slab[] = [];
    let debris: Debris[] = [];
    let moving: Slab | null = null;
    let axis: "x" | "z" = "x";
    let t = 0;
    let camY = 4;
    let playing = false;

    const slab = (i: number, x: number, z: number, w: number, d: number): Slab => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: colour(i) }));
      mesh.scale.set(w, H, d);
      mesh.position.set(x, i * H, z);
      scene.add(mesh);
      return { mesh, x, z, w, d };
    };
    const drop = (i: number, x: number, z: number, w: number, d: number) => {
      const s = slab(i, x, z, w, d);
      debris.push({ mesh: s.mesh, vy: 0, spin: new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5) });
    };
    const clear = () => {
      for (const o of [...tower, ...debris]) {
        scene.remove(o.mesh);
        (o.mesh.material as THREE.Material).dispose();
      }
      if (moving) {
        scene.remove(moving.mesh);
        (moving.mesh.material as THREE.Material).dispose();
      }
      tower = [];
      debris = [];
      moving = null;
    };
    const next = () => {
      const top = tower[tower.length - 1];
      axis = tower.length % 2 ? "x" : "z";
      t = 0;
      moving = slab(tower.length, top.x, top.z, top.w, top.d);
    };
    const reset = () => {
      clear();
      tower.push(slab(0, 0, 0, START, START));
      setScore(0);
    };

    tap.current = () => {
      if (!playing) {
        reset();
        playing = true;
        setState("play");
        next();
        return;
      }
      if (!moving) return;
      const top = tower[tower.length - 1];
      const i = tower.length;
      const along = axis === "x" ? moving.x - top.x : moving.z - top.z;
      const size = axis === "x" ? top.w : top.d;
      const keep = size - Math.abs(along);
      scene.remove(moving.mesh);
      (moving.mesh.material as THREE.Material).dispose();
      const m = moving;
      moving = null;
      if (keep <= 0) {
        drop(i, m.x, m.z, m.w, m.d);
        playing = false;
        setState("over");
        setBest((b) => Math.max(b, tower.length - 1));
        return;
      }
      const perfect = Math.abs(along) < 0.08;
      const cut = perfect ? 0 : along;
      const fallen = size - keep;
      if (axis === "x") {
        const x = top.x + cut / 2;
        tower.push(slab(i, x, m.z, perfect ? top.w : keep, m.d));
        if (!perfect) drop(i, x + Math.sign(cut) * (keep + fallen) / 2, m.z, fallen, m.d);
      } else {
        const z = top.z + cut / 2;
        tower.push(slab(i, m.x, z, m.w, perfect ? top.d : keep));
        if (!perfect) drop(i, m.x, z + Math.sign(cut) * (keep + fallen) / 2, m.w, fallen);
      }
      setScore(tower.length - 1);
      next();
    };

    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, true);
      const half = Math.max(5, (3.8 * h) / w); // visible half-height in world units: the slide stays on a portrait screen
      camera.left = (-half * w) / h;
      camera.right = (half * w) / h;
      camera.top = half;
      camera.bottom = -half;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    reset();

    let last = performance.now();
    let frames = 0;
    let windowStart = last;
    let worst = 0;
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      worst = Math.max(worst, now - last);
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (moving) {
        t += dt * (SPEED + tower.length * 0.08);
        const off = (tower.length % 4 < 2 ? -1 : 1) * Math.cos(t) * 3.4; // comes in from a side, over the tower at t = π/2
        const top = tower[tower.length - 1];
        if (axis === "x") moving.x = top.x + off;
        else moving.z = top.z + off;
        moving.mesh.position.set(moving.x, moving.mesh.position.y, moving.z);
      }
      for (const d of debris) {
        d.vy -= 18 * dt;
        d.mesh.position.y += d.vy * dt;
        d.mesh.rotation.x += d.spin.x * dt * 4;
        d.mesh.rotation.z += d.spin.z * dt * 4;
      }
      debris = debris.filter((d) => {
        if (d.mesh.position.y > camY - 20) return true;
        scene.remove(d.mesh);
        (d.mesh.material as THREE.Material).dispose();
        return false;
      });
      camY += ((tower.length - 1) * H + 4 - camY) * Math.min(1, dt * 4);
      camera.position.set(8, camY + 6, 8);
      camera.lookAt(0, camY - 2, 0);
      renderer.render(scene, camera);
      frames++;
      if (now - windowStart >= 2000) {
        const f = Math.round((frames * 1000) / (now - windowStart));
        setFps(f);
        if (playing) {
          console.log(`game fps ${f} worst ${Math.round(worst)} ms`);
          const dpr = renderer.getPixelRatio();
          send.current?.({ fps: f, worstMs: Math.round(worst), frames, w: el.clientWidth, h: el.clientHeight, dpr, ua: navigator.userAgent }).catch(() => {});
        }
        frames = 0;
        worst = 0;
        windowStart = now;
      }
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      clear();
      geo.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <div
      ref={box}
      data-testid="stack-game"
      className="relative h-full w-full touch-none select-none overflow-hidden"
      onPointerDown={(e) => {
        e.preventDefault();
        tap.current();
      }}
    >
      <div className="pointer-events-none absolute inset-x-0 top-4 z-10 flex flex-col items-center text-white">
        <p className="text-5xl font-bold tabular-nums" data-testid="game-score">{score}</p>
        <p className="text-xs opacity-70 tabular-nums">best {best} · {fps} fps</p>
        {state !== "play" && (
          <p className="mt-6 rounded-full bg-white/15 px-4 py-2 text-sm font-medium">
            {state === "ready" ? "Tap to start" : `Game over · ${score} · tap to restart`}
          </p>
        )}
      </div>
    </div>
  );
}
