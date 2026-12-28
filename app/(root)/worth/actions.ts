"use server";

import { HorizonReallocationCommand } from "./horizon-reallocation-command";

/**
 * Legacy form action (Worth list, deposit menu): last write wins; a refusal throws;
 * invalid input is ignored. The reallocation dialog uses `reallocation-actions.ts`.
 */
export async function setLineHorizon(formData: FormData): Promise<void> {
  const result = await new HorizonReallocationCommand().commit(formData);
  if (result && !result.ok) throw new Error(result.message);
}
