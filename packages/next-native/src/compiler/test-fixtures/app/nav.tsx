"use client";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export default function Nav() {
  const pathname = usePathname();
  const tab = useSearchParams().get("tab");
  const router = useRouter();
  return (
    <nav>
      <Image src="/next.svg" alt="logo" width={100} height={20} priority />
      <span>at {pathname} tab={tab}</span>
      <Link href="/about">About</Link>
      <Link href={{ pathname: "/docs", query: { q: "native" } }}>Docs</Link>
      <Link href="https://nextjs.org" target="_blank">External</Link>
      <Link href={(typeof location === "undefined" ? "http://nn.invalid" : location.origin) + "/abs?y=1"}>Same origin</Link>
      <button onClick={() => router.push("/pushed")}>push</button>
    </nav>
  );
}
