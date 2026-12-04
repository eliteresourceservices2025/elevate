import type { Metadata } from "next";
import Image from "next/image";

// Public pages a client opens from an applicant pool link (no account). Never indexed; next.config.ts adds no-referrer, no framing and
// no caching for everything under /shared.
export const metadata: Metadata = { title: "Applicants for you", robots: { index: false, follow: false } };

export default function SharedLayout({ children }: LayoutProps<"/shared">) {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-4">
          <Image src="/elite-logo-icon.png" alt="" width={36} height={36} className="h-9 w-9 rounded-full" />
          <span className="font-heading text-lg font-bold">Elite Resource Services</span>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-6xl space-y-6 px-4 py-8">
        {children}
      </main>
    </div>
  );
}
