import { adminRequest, json, readBody, route, str } from "@/lib/api";
import { listUsers } from "@/lib/admin-queries";
import { createAccount } from "@/lib/provisioning";

/** GET /admin/users?q= : search. */
export const GET = route(async (req) => {
  await adminRequest(req);
  return json({ users: await listUsers(new URL(req.url).searchParams.get("q") ?? "") });
});

/** POST /admin/users (FR-66): create an account directly; the set-password email goes out. */
export const POST = route(async (req) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  const result = await createAccount(
    {
      fullName: str(body, "fullName", 80),
      email: str(body, "email", 254),
      dialCode: str(body, "dialCode", 6),
      phone: str(body, "phone", 30),
      username: str(body, "username", 30),
      note: str(body, "note"),
    },
    admin.uid,
    ip,
  );
  return json(result, 201);
});
