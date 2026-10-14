import { adminRequest, json, readBody, route, str } from "@/lib/api";
import { setUsageLimits } from "@/lib/tasks/admin-ai";
import { globalLimits } from "@/lib/tasks/limits";

/** GET /admin/usage-limits: the global limits currently in force. */
export const GET = route(async (req) => {
  await adminRequest(req);
  return json(await globalLimits());
});

/**
 * PUT /admin/usage-limits (FR-88):
 *   { scope: "GLOBAL", dailyTaskLimit?, monthlyBudget?, currency?: "USD"|"INR", note }
 *   { scope: "USER", userId, dailyTaskLimit: number | null (null = back to default), note }
 */
export const PUT = route(async (req) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(
    await setUsageLimits(
      {
        scope: str(body, "scope", 10).toUpperCase(),
        userId: body.userId as number | undefined,
        dailyTaskLimit: body.dailyTaskLimit as number | null | undefined,
        monthlyBudget: body.monthlyBudget as number | null | undefined,
        currency: str(body, "currency", 5) || undefined,
        note: str(body, "note"),
      },
      admin.uid,
      ip,
    ),
  );
});
