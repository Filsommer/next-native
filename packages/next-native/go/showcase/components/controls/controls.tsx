"use client";
import { useState } from "react";

// Plain HTML controls. With `native-look-platform` on their section (next-native's docs/guides/native-look.md) the
// switch, slider, select and date / time fields are drawn as the phone's own controls (UISwitch / UIMenu /
// UIDatePicker on iOS, Switch / SeekBar / dropdown / the date dialogs on Android); values, events and forms stay the
// same. Off, they look as in the browser. A colour input opens the system colour picker either way.
export function Controls() {
  const [platform, setPlatform] = useState(true);
  const [wifi, setWifi] = useState(true);
  const [bluetooth, setBluetooth] = useState(false);
  const [volume, setVolume] = useState(60);
  const [size, setSize] = useState("Medium");
  const [date, setDate] = useState("2026-12-24");
  const [time, setTime] = useState("09:30");
  const [color, setColor] = useState("#0a84ff");
  const [wheels, setWheels] = useState(false);
  return (
    <div className={platform ? `native-look-platform ${wheels ? "native-picker-wheels" : ""}` : "native-look-web"}>
      <Group title="Look">
        <Row label="The phone's own controls">
          <input type="checkbox" role="switch" checked={platform} onChange={(e) => setPlatform(e.target.checked)} aria-label="The phone's own controls" />
        </Row>
        <Row label="Date wheels">
          <input type="checkbox" role="switch" checked={wheels} onChange={(e) => setWheels(e.target.checked)} aria-label="Date wheels" />
        </Row>
      </Group>
      <Group title="Switches">
        <Row label="Wi-Fi"><input type="checkbox" role="switch" checked={wifi} onChange={(e) => setWifi(e.target.checked)} aria-label="Wi-Fi" /></Row>
        <Row label="Bluetooth"><input type="checkbox" role="switch" checked={bluetooth} onChange={(e) => setBluetooth(e.target.checked)} aria-label="Bluetooth" /></Row>
      </Group>
      <Group title="Slider">
        <div className="flex items-center gap-3 px-4 py-3">
          <input type="range" min={0} max={100} value={volume} onChange={(e) => setVolume(Number(e.target.value))} aria-label="Volume" className="min-w-0 flex-1" />
          <span className="w-10 text-right text-[15px] tabular-nums text-muted">{volume}</span>
        </div>
      </Group>
      <Group title="Select">
        <Row label="Text size">
          <select value={size} onChange={(e) => setSize(e.target.value)} aria-label="Text size" className="rounded-lg bg-chip px-2 py-1 text-[15px]">
            {["Small", "Medium", "Large", "Extra large"].map((s) => <option key={s}>{s}</option>)}
          </select>
        </Row>
      </Group>
      <Group title="Date and time">
        <Row label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" className="rounded-lg bg-chip px-2 py-1 text-[15px]" /></Row>
        <Row label="Time"><input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" className="rounded-lg bg-chip px-2 py-1 text-[15px]" /></Row>
      </Group>
      <Group title="Colour">
        <Row label="Accent">
          <span className="flex items-center gap-2">
            <span className="font-mono text-[14px] text-muted">{color}</span>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Accent colour" className="h-9 w-12 rounded-lg" />
          </span>
        </Row>
      </Group>
      <p className="px-8 pt-1 text-[13px] text-muted" aria-live="polite">
        Wi-Fi {wifi ? "on" : "off"} · Bluetooth {bluetooth ? "on" : "off"} · volume {volume} · {size} · {date} {time}
      </p>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="px-8 pb-1.5 text-[13px] uppercase text-muted">{title}</h2>
      <div className="mx-4 overflow-hidden rounded-2xl bg-card">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-line px-4 py-2 last:border-b-0">
      <span className="text-[16px]">{label}</span>
      {children}
    </div>
  );
}
