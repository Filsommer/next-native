"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeftIcon } from "lucide-react";

/** Goes back in history like a navigation bar's back button; opens `href` when there is nothing to go back to. */
export function BackButton({ href, label }: { href: string; label: string }) {
  const router = useRouter();
  return (
    <Link
      href={href}
      onClick={(event) => {
        if (window.history.length > 1) {
          event.preventDefault();
          router.back();
        }
      }}
      data-testid="back"
      className="flex min-w-0 items-center rounded-lg py-1 pr-2 text-sm font-medium hover:bg-muted"
    >
      <ChevronLeftIcon aria-hidden className="size-5 shrink-0" />
      <span className="truncate">{label}</span>
    </Link>
  );
}
