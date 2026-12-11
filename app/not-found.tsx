import Link from "next/link";

/**
 * SHELL-001: the root 404 for URLs that match no route. It renders inside the
 * root layout only (no app shell, no session needed), so it stays plain.
 */
export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center text-gray-400">
      <h1 className="text-2xl font-bold text-gray-100">Page not found</h1>
      <p>There is no page at this address.</p>
      <Link href="/dashboard" className="font-semibold text-brand-400 underline underline-offset-4">
        Back to Net Worth
      </Link>
    </main>
  );
}
