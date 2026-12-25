import { Suspense } from "react";
import { connection } from "next/server";
import Thing from "../../components/thing";
import { send } from "../actions";

async function Logged() {
  console.log("logged");
  return <span>logged</span>;
}

async function Boom(): Promise<React.ReactNode> {
  await new Promise((r) => setTimeout(r, 300));
  throw new Error("boom");
}

export default async function Page() {
  await connection();
  return (
    <div className="p-8">
      <Logged />
      <form action={send}>
        <input name="q" defaultValue="hi" />
        <button type="submit">Send</button>
      </form>
      <Thing m={new Map()} s={new Set()} big={1} inf={1} neg={1} nan={1} undef={1} dollar="x" action={send} />
      <Thing m={new Map([["a", 1]])} s={new Set(["x", "y"])} big={BigInt("12345678901234567890")} inf={Infinity} neg={-0} nan={NaN}
        undef={undefined} dollar="$literal" />
      <Suspense fallback={<p>waiting for boom…</p>}>
        <Boom />
      </Suspense>
    </div>
  );
}
