/** A failure with an HTTP status, safe to show to the user. */
export class ServiceError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: Record<string, string | string[]> = {},
  ) {
    super(message);
  }
}
