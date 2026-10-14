import { expertRequest, json, readBody, route, taskIdParam } from "@/lib/api";
import { submitResponse } from "@/lib/tasks/service";

/** POST /api/tasks/{id}/responses { pastedText } (FR-84/85): saves the response and queues the review. */
export const POST = route(async (req, ctx: RouteContext<"/api/tasks/[id]/responses">) => {
  const { session, ip } = await expertRequest(req);
  const body = await readBody(req);
  const text = typeof body.pastedText === "string" ? body.pastedText : "";
  return json(await submitResponse(session.uid, await taskIdParam(ctx), text, ip), 202);
});
