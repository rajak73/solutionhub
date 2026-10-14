import { expertRequest, json, route, taskIdParam } from "@/lib/api";
import { regenerate } from "@/lib/tasks/service";

/** POST /api/tasks/{id}/regenerate: Re-run generation as a new version (counts toward the daily limit; earlier versions kept). */
export const POST = route(async (req, ctx: RouteContext<"/api/tasks/[id]/regenerate">) => {
  const { session, ip } = await expertRequest(req);
  return json(await regenerate(session.uid, await taskIdParam(ctx), ip), 202);
});
