import "server-only";

import { and, eq } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { config } from "@/core/config";
import { db } from "@/infra/db/client";
import { statementPasswords } from "@/infra/db/schema";
import { deriveBoxKey, openSecret, sealSecret } from "@/infra/secret-box";

/**
 * Saved statement passwords, one per account. The plaintext only exists inside
 * this module's callers for the length of an import; it is never logged and
 * never sent to the browser. See _architecture/requirements/statement-passwords.md.
 */
const key = () => deriveBoxKey(config.auth().secret, "kosh/statement-password/v1");
const context = (userId: UserId, accountId: string) => `${userId.value}:${accountId}`;

export type StatementPasswordInfo = {
  hint: string | null;
  hasPassword: boolean;
  updatedAt: Date | null;
};

async function row(userId: UserId, accountId: string) {
  const [found] = await db
    .select()
    .from(statementPasswords)
    .where(
      and(eq(statementPasswords.userId, userId.value), eq(statementPasswords.accountId, accountId)),
    )
    .limit(1);
  return found;
}

/** What the UI may show: the note and whether a password is saved. Never the password. */
export async function statementPasswordInfo(
  userId: UserId,
  accountId: string,
): Promise<StatementPasswordInfo> {
  const found = await row(userId, accountId);
  return {
    hint: found?.hint ?? null,
    hasPassword: Boolean(found?.ciphertext),
    updatedAt: found?.updatedAt ?? null,
  };
}

/** The saved password, or null if none is saved or it can no longer be opened. */
export async function savedStatementPassword(
  userId: UserId,
  accountId: string,
): Promise<string | null> {
  const found = await row(userId, accountId);
  if (!found?.ciphertext) return null;
  return openSecret(key(), found.ciphertext, context(userId, accountId));
}

/**
 * Saves the note and, when `password` is a string, the password.
 * `undefined` keeps the saved value (note or password); `null` clears it.
 * The caller has already checked the account belongs to `userId`.
 */
export async function saveStatementPassword(
  userId: UserId,
  accountId: string,
  input: { hint: string | null | undefined; password: string | null | undefined },
): Promise<void> {
  const existing = await row(userId, accountId);
  const ciphertext =
    input.password === undefined
      ? (existing?.ciphertext ?? null)
      : input.password === null
        ? null
        : sealSecret(key(), input.password, context(userId, accountId));
  const hint = input.hint === undefined ? (existing?.hint ?? null) : input.hint;
  const values = { hint, ciphertext, updatedAt: new Date() };
  if (existing) {
    await db
      .update(statementPasswords)
      .set(values)
      .where(
        and(
          eq(statementPasswords.userId, userId.value),
          eq(statementPasswords.accountId, accountId),
        ),
      );
  } else {
    await db.insert(statementPasswords).values({ accountId, userId: userId.value, ...values });
  }
}
