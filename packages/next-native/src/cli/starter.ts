// Whole files for create's TypeScript + Tailwind starter. The package ships compiled .ts, not .tsx.
export const home = `import Image from "next/image";
import Link from "next/link";
import { PickPhoto } from "./pick-photo";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-zinc-50 font-sans dark:bg-black">
      <main className="flex w-full max-w-3xl flex-1 flex-col items-center justify-between gap-8 bg-white px-16 py-24 dark:bg-black sm:items-start sm:py-32">
        <Image
          className="h-5 w-[100px] dark:invert"
          src="/next.svg"
          alt="Next.js logo"
          width={100}
          height={20}
          priority
        />
        <div className="flex flex-col items-center gap-6 text-center sm:items-start sm:text-left">
          <h1 className="max-w-xs text-3xl font-semibold leading-10 tracking-tight text-black dark:text-zinc-50">
            To get started, edit the{" "}
            <code className="rounded bg-black/[.06] px-1.5 py-0.5 font-mono text-[0.9em] dark:bg-white/[.08]">
              page.tsx
            </code>{" "}
            file.
          </h1>
          <p className="max-w-md text-lg leading-8 text-zinc-600 dark:text-zinc-400">
            This page runs on the web, iOS and Android. Try the buttons, or read
            the{" "}
            <a
              href="https://next-native.vercel.app/docs"
              className="font-medium text-zinc-950 dark:text-zinc-50"
            >
              documentation
            </a>
            .
          </p>
        </div>
        <div className="flex flex-col gap-4 text-base font-medium sm:flex-row sm:flex-wrap">
          <Link
            className="flex h-12 items-center justify-center rounded-full bg-foreground px-6 text-background transition-colors hover:bg-[#383838] dark:hover:bg-[#ccc]"
            href="/hello"
          >
            Next page
          </Link>
          <PickPhoto />
        </div>
      </main>
    </div>
  );
}
`;

export const pickPhoto = `"use client";

import Image from "next/image";
import { useRef, useState } from "react";

export function PickPhoto() {
  const input = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<string>();

  return (
    <>
      {photo && (
        <div className="order-first flex w-full justify-center sm:justify-start">
          <Image
            className="h-40 w-40 rounded-2xl object-cover"
            src={photo}
            alt="The photo you picked"
            width={160}
            height={160}
            unoptimized
          />
        </div>
      )}
      <button
        type="button"
        className="flex h-12 items-center justify-center rounded-full border border-solid border-black/[.08] px-6 transition-colors hover:border-transparent hover:bg-black/[.04] dark:border-white/[.145] dark:hover:bg-[#1a1a1a]"
        onClick={() => input.current?.click()}
      >
        {photo ? "Pick another photo" : "Pick a photo"}
      </button>
      <input
        ref={input}
        className="hidden"
        type="file"
        accept="image/*"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) setPhoto(URL.createObjectURL(file));
        }}
      />
    </>
  );
}
`;

export const hello = `import Link from "next/link";

export default function Hello() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-zinc-50 font-sans dark:bg-black">
      <main className="flex w-full max-w-3xl flex-1 flex-col items-center justify-center gap-10 bg-white px-16 py-32 dark:bg-black sm:items-start">
        <div className="flex flex-col items-center gap-6 text-center sm:items-start sm:text-left">
          <h1 className="text-3xl font-semibold leading-10 tracking-tight text-black dark:text-zinc-50">
            Hello
          </h1>
          <p className="max-w-md text-lg leading-8 text-zinc-600 dark:text-zinc-400">
            This is a normal Next.js page, opened with next/link. To change it,
            edit{" "}
            <code className="rounded bg-black/[.06] px-1.5 py-0.5 font-mono text-[0.9em] dark:bg-white/[.08]">
              hello/page.tsx
            </code>
            .
          </p>
        </div>
        <Link
          className="flex h-12 items-center justify-center rounded-full border border-solid border-black/[.08] px-6 text-base font-medium transition-colors hover:border-transparent hover:bg-black/[.04] dark:border-white/[.145] dark:hover:bg-[#1a1a1a]"
          href="/"
        >
          Go back
        </Link>
      </main>
    </div>
  );
}
`;
