/** Lets a string option appear without a value (`--device` → ''), which parseArgs cannot express. */
export function allowBare(argv: string[], flag: string): string[] {
  return argv.flatMap((a, i) => (a === flag && (i === argv.length - 1 || argv[i + 1].startsWith('-')) ? [a, ''] : [a]));
}

/** Marks a promise that is awaited later as handled now, so an early rejection is not "unhandled". */
export function background<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  return p;
}

/** The known name within two edits of a typo ("devv" → "dev", "--relase" → "--release"), else null. */
export function closest(word: string, names: string[]): string | null {
  const distance = (a: string, b: string) => {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row;
    }
    return prev[b.length];
  };
  const best = names.map((n) => [n, distance(word, n)] as const).sort((a, b) => a[1] - b[1])[0];
  return best && best[1] <= (word.length >= 5 ? 2 : 1) ? best[0] : null;
}
