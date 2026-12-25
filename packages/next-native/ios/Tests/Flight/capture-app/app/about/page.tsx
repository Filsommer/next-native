import Link from "next/link";

export default function About() {
  return (
    <div className="flex flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">About</h1>
      <p>A static page.</p>
      <Link href="/">Home</Link>
    </div>
  );
}
