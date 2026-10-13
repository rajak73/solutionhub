import { guardPost, json, readBody, route, str } from "@/lib/api";
import { sendAccessOtp } from "@/lib/provisioning";

/** POST /access-requests/otp (FR-62): sends the email OTP (and mobile OTP if enabled). */
export const POST = route(async (req) => {
  const { ip, blocked } = await guardPost(req, "access-request-otp");
  if (blocked) return blocked;
  const body = await readBody(req);
  const result = await sendAccessOtp(
    { email: str(body, "email", 254), dialCode: str(body, "dialCode", 6), phone: str(body, "phone", 30) },
    ip,
  );
  return json(result);
});
