// Shared by the phone input (client) and validation (server).
export type DialCode = {
  code: string; // e.g. "+91"
  label: string;
  // Allowed length of the national number, and an optional pattern it must match.
  minDigits: number;
  maxDigits: number;
  pattern?: RegExp;
};

export const DIAL_CODES: DialCode[] = [
  { code: "+91", label: "India", minDigits: 10, maxDigits: 10, pattern: /^[6-9]/ },
  { code: "+1", label: "USA / Canada", minDigits: 10, maxDigits: 10 },
  { code: "+44", label: "United Kingdom", minDigits: 10, maxDigits: 10 },
  { code: "+971", label: "UAE", minDigits: 9, maxDigits: 9 },
  { code: "+61", label: "Australia", minDigits: 9, maxDigits: 9 },
  { code: "+65", label: "Singapore", minDigits: 8, maxDigits: 8 },
  { code: "+49", label: "Germany", minDigits: 10, maxDigits: 11 },
  { code: "+33", label: "France", minDigits: 9, maxDigits: 9 },
  { code: "+81", label: "Japan", minDigits: 10, maxDigits: 10 },
  { code: "+880", label: "Bangladesh", minDigits: 10, maxDigits: 10 },
  { code: "+977", label: "Nepal", minDigits: 10, maxDigits: 10 },
  { code: "+94", label: "Sri Lanka", minDigits: 9, maxDigits: 9 },
];

export const DEFAULT_DIAL_CODE = "+91";
