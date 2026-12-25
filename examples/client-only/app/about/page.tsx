import Link from "next/link";

// A server component: in a static build it runs once, at `next build`, and the app bakes its output in.
export default function AboutPage() {
  return (
    <main className="mx-auto max-w-2xl px-4 pt-[calc(env(safe-area-inset-top)+1rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)]">
      <Link href="/" className="text-accent">
        ‹ Recipes
      </Link>
      <h1 className="mt-3 text-2xl font-bold">About</h1>
      <p className="mt-3 leading-relaxed">
        A client-only Next.js app: no Server Actions, no route handlers, no proxy. Every screen is built at{" "}
        <code>next build</code> and ships inside the app; the recipes come from{" "}
        <a href="https://dummyjson.com" className="text-accent underline">dummyjson.com</a>, fetched by the app itself.
      </p>
      <p className="mt-3 leading-relaxed text-muted">Built {new Date().toISOString().slice(0, 10)}.</p>
    </main>
  );
}
