import { Suspense } from "react";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen w-full items-center justify-center bg-background font-mono text-xs text-muted-foreground">
          Loading Jarvis Dashboard…
        </div>
      }
    >
      <DashboardShell />
    </Suspense>
  );
}
