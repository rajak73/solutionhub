import { expertRequest, json, route, taskIdParam } from "@/lib/api";
import { retry } from "@/lib/tasks/service";

/** POST /api/tasks/{id}/retry: Re-queue the failed generation or review (AC-31). */
export const POST = route(async (req, ctx: RouteContext<"/api/tasks/[id]/retry">) => {
  const { session, ip } = await expertRequest(req);
  return json(await retry(session.uid, await taskIdParam(ctx), ip), 202);
});
