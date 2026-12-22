import { Suspense } from "react";
import type { Metadata } from "next";
import PublishedApp from "@/components/published/PublishedApp";

export const metadata: Metadata = {
  title: "Atoms 应用",
  robots: { index: false, follow: false },
};

async function PublishedAppLoader({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PublishedApp slug={slug} />;
}

export default function PublishedAppPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense
      fallback={
        <main className="grid h-dvh place-items-center bg-canvas text-sm text-muted">
          <span role="status">正在加载应用…</span>
        </main>
      }
    >
      <PublishedAppLoader params={params} />
    </Suspense>
  );
}
