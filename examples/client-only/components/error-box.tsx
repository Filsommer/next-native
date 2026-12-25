"use client";

export function ErrorBox({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div role="alert" className="mx-4 rounded-xl border border-line bg-card p-4">
      <p className="font-medium">Could not load the recipes.</p>
      <p className="mt-1 text-sm text-muted">{error.message}</p>
      <button type="button" onClick={retry} className="mt-3 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white">
        Try again
      </button>
    </div>
  );
}
