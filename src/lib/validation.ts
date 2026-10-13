import { DIAL_CODES } from "./countries";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: string) {
  return raw.trim().toLowerCase();
}

export function validateEmail(email: string): string | null {
  if (!email) return "Email is required.";
  if (email.length > 254 || !EMAIL_RE.test(email)) return "Enter a valid email address.";
  return null;
}

// Returns the phone in E.164 form (e.g. "+919876543210") or an error message.
export function parsePhone(
  dialCode: string,
  rawNumber: string,
): { phone: string; error: null } | { phone: null; error: string } {
  const country = DIAL_CODES.find((c) => c.code === dialCode);
  if (!country) return { phone: null, error: "Choose a country code." };

  // Allow spaces, dashes, dots and brackets while typing; drop a leading trunk 0.
  const digits = rawNumber.replace(/[\s\-().]/g, "").replace(/^0+/, "");
  if (!digits) return { phone: null, error: "Phone number is required." };
  if (!/^\d+$/.test(digits)) return { phone: null, error: "Phone number can only contain digits." };

  const { minDigits, maxDigits, pattern } = country;
  const lengthOk = digits.length >= minDigits && digits.length <= maxDigits;
  if (!lengthOk || (pattern && !pattern.test(digits))) {
    const expected = minDigits === maxDigits ? `${minDigits}` : `${minDigits}–${maxDigits}`;
    return {
      phone: null,
      error: `Enter a valid ${country.label} number (${expected} digits).`,
    };
  }

  return { phone: `${country.code}${digits}`, error: null };
}

export function validatePassword(password: string): string[] {
  const errors: string[] = [];
  if (password.length < 8) errors.push("At least 8 characters.");
  if (password.length > 128) errors.push("At most 128 characters.");
  if (!/[A-Za-z]/.test(password)) errors.push("At least one letter.");
  if (!/\d/.test(password)) errors.push("At least one number.");
  return errors;
}

export function validateName(name: string): string | null {
  if (name.length < 2) return "Enter your full name.";
  if (name.length > 80) return "Name is too long.";
  return null;
}
