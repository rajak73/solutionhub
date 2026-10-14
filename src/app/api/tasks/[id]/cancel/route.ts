import { expertRequest, json, route, taskIdParam } from "@/lib/api";
import { cancel } from "@/lib/tasks/service";

/** POST /api/tasks/{id}/cancel: Cancel a queued or running generation/review. */
export const POST = route(async (req, ctx: RouteContext<"/api/tasks/[id]/cancel">) => {
  const { session, ip } = await expertRequest(req);
  return json(await cancel(session.uid, await taskIdParam(ctx), ip), 202);
});
