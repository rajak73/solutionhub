import { expertRequest, json, readBody, route, taskIdParam } from "@/lib/api";
import { taskDetail, updateNotes } from "@/lib/tasks/service";

/** GET /api/tasks/{id}: status, outputs (all versions), responses and reviews. 404 unless it's yours. */
export const GET = route(async (req, ctx: RouteContext<"/api/tasks/[id]">) => {
  const { session } = await expertRequest(req);
  return json(await taskDetail(session.uid, await taskIdParam(ctx)));
});

/** PATCH /api/tasks/{id} { notes }: the expert's private notes (FR-86). */
export const PATCH = route(async (req, ctx: RouteContext<"/api/tasks/[id]">) => {
  const { session } = await expertRequest(req);
  const body = await readBody(req);
  return json(await updateNotes(session.uid, await taskIdParam(ctx), typeof body.notes === "string" ? body.notes : ""));
});
