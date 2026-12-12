/**
 * Whether a PDF needs a password — decided by trying to open it, never assumed.
 * Most statements are not locked; only a locked one should ever show the
 * password modal. The password is passed straight through and never stored or logged.
 */
import { extractPdfLines } from "@/infra/pdf-statements";
import { StatementLockedError } from "@/infra/statements";

export type PdfOpenResult =
  | { readonly state: "open"; readonly lines: string[] }
  | { readonly state: "needs-password" }
  | { readonly state: "wrong-password" };

export async function openPdf(bytes: Uint8Array, password?: string): Promise<PdfOpenResult> {
  try {
    return { state: "open", lines: await extractPdfLines(bytes, password || undefined) };
  } catch (cause) {
    if (cause instanceof StatementLockedError) {
      // A locked file that was given a password and still refused: the password was wrong.
      return { state: password ? "wrong-password" : "needs-password" };
    }
    throw cause;
  }
}
