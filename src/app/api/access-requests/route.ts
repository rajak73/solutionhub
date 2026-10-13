import { guardPost, json, readBody, route, str } from "@/lib/api";
import { submitAccessRequest } from "@/lib/provisioning";

/** POST /access-requests (FR-61..63): saves a PENDING request once the email OTP checks out. */
export const POST = route(async (req) => {
  const { ip, blocked } = await guardPost(req, "access-request");
  if (blocked) return blocked;
  const body = await readBody(req);
  const result = await submitAccessRequest(
    {
      fullName: str(body, "fullName", 80),
      email: str(body, "email", 254),
      dialCode: str(body, "dialCode", 6),
      phone: str(body, "phone", 30),
      organisation: str(body, "organisation", 200),
      reason: str(body, "reason", 1000),
      emailOtp: str(body, "emailOtp", 10),
      phoneOtp: str(body, "phoneOtp", 10),
      captchaToken: str(body, "captchaToken", 4000),
    },
    ip,
  );
  return json(result, 202);
});
