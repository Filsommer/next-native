import { cn } from "@/lib/utils";

const tab =
  "relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-full text-[0.65rem] font-medium transition-colors [&_svg]:size-5";

/** One item of the tab bar drawn as active or not (the cart sheet's trigger: active while the sheet is open). */
export function tabClass(active: boolean) {
  return cn(tab, active ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:text-foreground");
}

/** A TabBar.Tab: drawn as active while it is the current tab (`aria-current="page"`), like `tabClass(true)`. */
export const tabLinkClass = cn(
  tab,
  "text-muted-foreground hover:text-foreground aria-[current=page]:bg-foreground/10 aria-[current=page]:text-foreground",
);

export const tabBadgeClass =
  "absolute top-1 left-1/2 ml-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.6rem] font-semibold text-primary-foreground tabular-nums";
