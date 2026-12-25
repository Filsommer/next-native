import {
  BookOpenIcon, CookingPotIcon, DumbbellIcon, FootprintsIcon, HeadphonesIcon, LaptopIcon,
  PuzzleIcon, ShirtIcon, SofaIcon, SparklesIcon, TentIcon, WatchIcon, type LucideProps,
} from "lucide-react";
import type { CategoryIcon as IconName } from "@/lib/data";

const icons = {
  laptop: LaptopIcon,
  headphones: HeadphonesIcon,
  sofa: SofaIcon,
  "cooking-pot": CookingPotIcon,
  shirt: ShirtIcon,
  footprints: FootprintsIcon,
  sparkles: SparklesIcon,
  dumbbell: DumbbellIcon,
  tent: TentIcon,
  puzzle: PuzzleIcon,
  "book-open": BookOpenIcon,
  watch: WatchIcon,
} satisfies Record<IconName, unknown>;

export function CategoryIcon({ name, ...props }: { name: IconName } & LucideProps) {
  const Icon = icons[name];
  return <Icon {...props} />;
}
