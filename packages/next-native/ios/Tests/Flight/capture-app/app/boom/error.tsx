"use client"; // Error boundaries must be Client Components (Next 16.4: `retry`, docs/01-app/03-api-reference/03-file-conventions/error.md)

export default function BoomError({ retry }: { error: unknown; retry: () => void }) {
  return <button onClick={() => retry()}>Try again</button>;
}
