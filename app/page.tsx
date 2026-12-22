import { Suspense } from "react";
import Workspace from "@/components/Workspace";

export default function Home() {
  return (
    <Suspense
      fallback={
        <div className="grid h-dvh place-items-center bg-canvas text-sm text-muted">
          正在加载工作台…
        </div>
      }
    >
      <Workspace />
    </Suspense>
  );
}
