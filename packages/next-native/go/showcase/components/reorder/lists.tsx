"use client";
import { memo, useState } from "react";
import { motion, Reorder, useDragControls } from "motion/react";
import { rows, type Row } from "@/lib/rows";
import { LIFTED, RESTING, ReorderMotionContext, ReorderMotionToggles, useLongPressLift, useReorderMotion } from "./lift";

// Drag to reorder with Motion's Reorder (the recommended way, next-native's docs/guides/reorder.md): hold an item to
// lift it (or drag a row's grip at once); the others move out of the way; the list scrolls at its edges. The two
// checkboxes switch Motion's own animation props (no layout animation, no drop spring).
const KINDS = { vertical: "List", horizontal: "Strip", grid: "Grid" } as const;
type Kind = keyof typeof KINDS;

export function ReorderDemo() {
  const [kind, setKind] = useState<Kind>("vertical");
  const [options, setOptions] = useState({ slide: true, spring: true });
  return (
    <ReorderMotionContext.Provider value={options}>
      <div role="tablist" className="mx-4 mb-3 flex rounded-xl bg-chip p-1">
        {(Object.keys(KINDS) as Kind[]).map((k) => (
          <button key={k} role="tab" aria-selected={k === kind} type="button" onClick={() => setKind(k)}
            className={`flex-1 rounded-lg py-1.5 text-[15px] font-medium ${k === kind ? "bg-card shadow-sm" : "text-muted"}`}>{KINDS[k]}</button>
        ))}
      </div>
      <ReorderMotionToggles value={options} onChange={setOptions} />
      {kind === "vertical" ? <VerticalList /> : kind === "horizontal" ? <HorizontalStrip /> : <IconGrid />}
    </ReorderMotionContext.Provider>
  );
}

// memo: each move past a neighbour re-renders the group; the rows' content does not render again
const ListItem = memo(function ListItem({ row }: { row: Row }) {
  const controls = useDragControls();
  const lp = useLongPressLift<HTMLLIElement>(controls);
  const motionProps = useReorderMotion();
  return (
    <Reorder.Item as="li" value={row} ref={lp.ref} dragListener={false} dragControls={controls} onDragEnd={lp.drop}
      animate={lp.lifted ? LIFTED : RESTING}
      className="relative flex select-none items-center gap-3 border-b border-line bg-card px-4 py-2.5"
      style={{ WebkitTouchCallout: "none" }} {...lp.pressProps} {...motionProps}>
      <div className="grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold text-white" style={{ backgroundColor: `hsl(${row.hue} 60% 50%)` }}>{row.title[0]}</div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-medium">{row.title}</p>
        <p className="truncate text-[13px] text-muted">{row.subtitle}</p>
      </div>
      <span aria-label={`Move ${row.title}`} className="-mr-2 grid size-9 shrink-0 place-items-center text-muted" style={{ touchAction: "none" }}
        onPointerDown={(e) => { e.stopPropagation(); lp.lift(e); }}>
        <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden><path d="M9 5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM9 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM9 16a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z" /></svg>
      </span>
    </Reorder.Item>
  );
});

function VerticalList() {
  const [items, setItems] = useState<Row[]>(() => rows(40));
  return (
    <Reorder.Group as="ul" axis="y" values={items} onReorder={setItems}>
      {items.map((r) => <ListItem key={r.id} row={r} />)}
    </Reorder.Group>
  );
}

type Card = { id: number; title: string; hue: number };
const CITIES = ["Lisbon", "Kyoto", "Oslo", "Lima", "Cairo", "Quebec", "Hanoi", "Accra", "Perth", "Bergen"];

const CardItem = memo(function CardItem({ card }: { card: Card }) {
  const controls = useDragControls();
  const lp = useLongPressLift<HTMLLIElement>(controls);
  const motionProps = useReorderMotion();
  return (
    <Reorder.Item as="li" value={card} ref={lp.ref} dragListener={false} dragControls={controls} onDragEnd={lp.drop}
      animate={lp.lifted ? LIFTED : RESTING}
      className="relative flex h-44 w-36 shrink-0 select-none flex-col justify-between rounded-2xl p-3 text-white"
      style={{ background: `linear-gradient(160deg, hsl(${card.hue} 70% 55%), hsl(${(card.hue + 40) % 360} 70% 40%))`, WebkitTouchCallout: "none" }}
      {...lp.pressProps} {...motionProps}>
      <span className="text-3xl font-semibold">{card.id + 1}</span>
      <span className="text-sm font-medium">{card.title}</span>
    </Reorder.Item>
  );
});

// the scroller wraps the group (Motion's auto-scroll looks for the group's scrolling ancestor) and is `layoutScroll`
function HorizontalStrip() {
  const [items, setItems] = useState<Card[]>(() => Array.from({ length: 20 }, (_, i) => ({ id: i, title: CITIES[i % CITIES.length], hue: (i * 37) % 360 })));
  return (
    <>
      <motion.div layoutScroll className="overflow-x-auto pb-3">
        <Reorder.Group as="ul" axis="x" values={items} onReorder={setItems} className="flex w-max gap-3 px-4 pt-1">
          {items.map((c) => <CardItem key={c.id} card={c} />)}
        </Reorder.Group>
      </motion.div>
      <p className="px-4 text-[13px] text-muted">Swipe the strip sideways to scroll it: only a held card moves.</p>
    </>
  );
}

type App = { id: number; name: string; hue: number };
const NAMES = ["Mail", "Maps", "Notes", "Music", "Photos", "Clock", "Files", "Books", "News", "Stocks", "Health", "Wallet"];

const Tile = memo(function Tile({ app }: { app: App }) {
  const controls = useDragControls();
  const lp = useLongPressLift<HTMLLIElement>(controls);
  const motionProps = useReorderMotion();
  return (
    <Reorder.Item as="li" value={app} ref={lp.ref} dragListener={false} dragControls={controls} onDragEnd={lp.drop}
      className="flex select-none flex-col items-center gap-1.5" style={{ WebkitTouchCallout: "none" }} {...lp.pressProps} {...motionProps}>
      <motion.div animate={lp.lifted ? LIFTED : RESTING}
        className="flex size-[68px] items-center justify-center rounded-[18px] text-2xl font-semibold text-white"
        style={{ background: `linear-gradient(160deg, hsl(${app.hue} 75% 60%), hsl(${(app.hue + 30) % 360} 75% 45%))` }}>
        {app.name[0]}
      </motion.div>
      <span className="max-w-full truncate text-xs">{app.name}</span>
    </Reorder.Item>
  );
});

function IconGrid() {
  const [items, setItems] = useState<App[]>(() => Array.from({ length: 24 }, (_, i) => ({ id: i, name: `${NAMES[i % NAMES.length]}${i >= NAMES.length ? " 2" : ""}`, hue: (i * 47) % 360 })));
  return (
    <Reorder.Group as="ul" axis="xy" values={items} onReorder={setItems} className="grid grid-cols-3 gap-x-4 gap-y-5 px-6 pt-1">
      {items.map((a) => <Tile key={a.id} app={a} />)}
    </Reorder.Group>
  );
}
