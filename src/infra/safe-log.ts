/**
 * Error summary safe to log: name, code and message with email addresses
 * redacted. Never the raw error object (it can carry SQL params, user input).
 */
export function safeError(error: unknown): { name: string; code?: string; message: string } {
  const redact = (text: string) => text.replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g, "[redacted-email]");
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: error.name,
      ...(typeof code === "string" || typeof code === "number" ? { code: String(code) } : {}),
      message: redact(error.message).slice(0, 300),
    };
  }
  return { name: "NonError", message: redact(String(error)).slice(0, 300) };
}
