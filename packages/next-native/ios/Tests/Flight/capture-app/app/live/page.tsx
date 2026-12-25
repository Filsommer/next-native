import { Suspense } from "react";
import { connection } from "next/server";
import Thing from "../../components/thing";

async function Slow() {
  await new Promise((r) => setTimeout(r, 800));
  return (
    <ul className="list-disc pl-4" data-ms={800}>
      {["alpha", "beta", "gamma"].map((x) => <li key={x}>{x}</li>)}
    </ul>
  );
}

export default async function Live() {
  await connection();
  const now = new Date();
  return (
    <div className="flex flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">Live (dynamic) page</h1>
      <p>Rendered at {now.toISOString()}</p>
      <Thing label="Live" initial={1} tags={["x"]} meta={{ color: "blue", nested: { ok: false, nothing: null } }} since={now}>
        <b>server child on dynamic route</b>
      </Thing>
      <Suspense fallback={<p className="italic">Loading slow data…</p>}>
        <Slow />
      </Suspense>
    </div>
  );
}
