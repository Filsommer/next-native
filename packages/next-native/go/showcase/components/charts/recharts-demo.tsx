"use client";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { useEffect, useRef, useState } from "react";

const visits = [
  { month: "Jan", desktop: 186, mobile: 80 }, { month: "Feb", desktop: 305, mobile: 200 }, { month: "Mar", desktop: 237, mobile: 120 },
  { month: "Apr", desktop: 73, mobile: 190 }, { month: "May", desktop: 209, mobile: 130 }, { month: "Jun", desktop: 214, mobile: 140 },
];

/** The box's width, for the charts (recharts draws at a size; next-native measures the box as a browser does). */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const tooltip = { contentStyle: { background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, color: "var(--foreground)" } };

// recharts 3 in a client component: tap or drag over a chart for its tooltip.
export function RechartsDemo() {
  const [ref, w] = useWidth();
  return (
    <div ref={ref} className="px-2">
      {w > 0 && (
        <>
          <AreaChart width={w} height={200} data={visits} margin={{ left: -16, right: 12, top: 8 }}>
            <defs>
              <linearGradient id="fillDesktop" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#0a84ff" stopOpacity={0.7} /><stop offset="95%" stopColor="#0a84ff" stopOpacity={0.05} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 12 }} />
            <YAxis tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 12 }} />
            <Tooltip {...tooltip} />
            <Area type="monotone" dataKey="desktop" stroke="#0a84ff" strokeWidth={2} fill="url(#fillDesktop)" />
          </AreaChart>
          <BarChart width={w} height={200} data={visits} margin={{ left: -16, right: 12, top: 16 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 12 }} />
            <YAxis tickLine={false} axisLine={false} tick={{ fill: "var(--muted)", fontSize: 12 }} />
            <Tooltip {...tooltip} cursor={{ fill: "var(--chip)" }} />
            <Bar dataKey="desktop" fill="#0a84ff" radius={4} />
            <Bar dataKey="mobile" fill="#ff9f0a" radius={4} />
          </BarChart>
        </>
      )}
    </div>
  );
}
