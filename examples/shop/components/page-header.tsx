import type { ReactNode } from "react";
import { BackButton } from "@/components/back-button";

/**
 * The navigation bar of pushed screens: back button, centered title, actions. Sticky with a translucent background
 * and a backdrop blur, which the native app draws as the browser does (§10.2).
 */
export function PageHeader({ title, back, actions }: { title: string; back?: { href: string; label: string }; actions?: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
      <div className="mx-auto grid h-12 max-w-2xl grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-center px-2">
        <div className="flex min-w-0">{back && <BackButton href={back.href} label={back.label} />}</div>
        <h1 className="truncate text-center text-base font-semibold">{title}</h1>
        <div className="flex min-w-0 justify-end">{actions}</div>
      </div>
    </header>
  );
}

/** The large title of a tab's root screen. */
export function LargeTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header className="px-4 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-3">
      {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
    </header>
  );
}
