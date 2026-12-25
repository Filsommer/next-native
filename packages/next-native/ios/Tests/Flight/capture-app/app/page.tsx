import Image from "next/image";
import Link from "next/link";
import Thing, { NamedThing } from "../components/thing";

export default function Home() {
  return (
    <div className="flex flex-col flex-1 items-center justify-center">
      <main className="flex flex-1 w-full max-w-3xl flex-col items-center justify-between py-32 px-16">
        <Image className="dark:invert" src="/next.svg" alt="Next.js logo" width={100} height={20} priority />
        <h1>To get started, edit the page.tsx file.</h1>
        <Thing label="Count" initial={1} tags={["a", "b"]} meta={{ color: "red", nested: { ok: true, nothing: null } }}>
          <b>server child</b>
        </Thing>
        <NamedThing text="named export" />
        <nav>
          <Link href="/about">About</Link> · <Link href="/live">Live</Link> · <Link href="/posts/hello">Post</Link> ·{" "}
          <Link href="/spike">Spike</Link> · <Link href="/boom">Boom</Link>
        </nav>
      </main>
    </div>
  );
}
