import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { getCurrentSession } from "@/lib/session";
import { getOwnedTask } from "@/lib/tasks/service";
import { TaskWorkspace } from "./task-workspace";

export const metadata: Metadata = { title: "Task" };

export default function TaskPage(props: PageProps<"/tasks/[id]">) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <Suspense fallback={<p className="text-muted">Loading task…</p>}>
        <Gate params={props.params} />
      </Suspense>
    </div>
  );
}

async function Gate({ params }: { params: Promise<{ id: string }> }) {
  const s = await getCurrentSession();
  if (!s) redirect("/login");
  const { id } = await params;
  // AC-28: someone else's task (or a made-up id) is simply not found.
  if (!(await getOwnedTask(s.uid, id))) notFound();
  return <TaskWorkspace id={id} />;
}
