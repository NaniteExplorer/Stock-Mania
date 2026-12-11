import type { ReactNode } from "react";
import { requireAdmin } from "@/infra/auth/access";

/** Reserved admin scope. Non-admins (and anonymous visitors) get a 404. */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requireAdmin();
  return children;
}
