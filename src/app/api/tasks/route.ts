import { expertRequest, json, readBody, route, str } from "@/lib/api";
import { createTask, limitsFor, listTasks } from "@/lib/tasks/service";

/** GET /api/tasks?q=&page= (FR-80): the expert's own tasks, newest first, searchable by Task ID. */
export const GET = route(async (req) => {
  const { session } = await expertRequest(req);
  const sp = new URL(req.url).searchParams;
  const [list, limits] = await Promise.all([
    listTasks(session.uid, { q: sp.get("q") ?? "", page: Number(sp.get("page")) || 1, pageSize: Number(sp.get("pageSize")) || 20 }),
    limitsFor(session.uid),
  ]);
  return json({ ...list, limits });
});

/** POST /api/tasks { taskId, templateId, brief? } (FR-81/87/88): validates, checks limits, queues generation. */
export const POST = route(async (req) => {
  const { session, ip } = await expertRequest(req);
  const body = await readBody(req);
  const r = await createTask(session.uid, str(body, "taskId", 100), Number(body.templateId), ip, typeof body.brief === "string" ? body.brief : "");
  return json(r, r.existing ? 200 : 201);
});
