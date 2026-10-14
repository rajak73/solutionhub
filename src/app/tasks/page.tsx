import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCurrentSession } from "@/lib/session";
import { TasksDashboard } from "./tasks-dashboard";

export const metadata: Metadata = { title: "My tasks" };

export default function TasksPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
      <Suspense fallback={<p className="text-muted">Loading your tasks…</p>}>
        <Gate />
      </Suspense>
    </div>
  );
}

// FR-91: the workspace needs a valid session on the bound device.
async function Gate() {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  return <TasksDashboard firstName={s.name.split(" ")[0]} />;
}
