/**
 * Wallet link + account-mapping store (config only; no transaction data).
 * Tables: wallet_links, wallet_account_map (migration 0028).
 */
import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import type { Database } from "@/infra/db/client";
import { walletAccountMap, walletLinks } from "@/infra/db/schema";
import { deriveBoxKey, openSecret, sealSecret } from "@/infra/secret-box";
import {
  WalletReconnectRequiredError,
  type PersonalTokenConnector,
  type WalletCredentialProvider,
  type WalletLink,
  type WalletLinkStatus,
  type WalletLinkStore,
  type WalletMapping,
} from "@/app/wallet-sync.usecases";

/** Seals the token per user (AAD = user id), so a row copied to another user fails to open. */
export class SecretBoxWalletTokens {
  private readonly key: Buffer;
  constructor(appSecret: string) {
    // Same app secret as statement passwords, distinct purpose.
    this.key = deriveBoxKey(appSecret, "wallet-token");
  }
  /** AAD binds user and link: a sealed value copied to another user or link fails to open. */
  seal(userId: UserId, linkId: string, token: string): string {
    return sealSecret(this.key, token, `wallet-token:${userId.value}:${linkId}`);
  }
  open(userId: UserId, linkId: string, sealed: string): string | null {
    return openSecret(this.key, sealed, `wallet-token:${userId.value}:${linkId}`);
  }
}

/**
 * The personal-token credential provider: the user's own Wallet API token,
 * sealed per user in `wallet_links.sealed_token`, no expiry. An OAuth provider
 * would implement the same interface using `sealed_refresh_token` and
 * `token_expires_at`. No code path reads a token from the environment.
 */
export class PersonalTokenProvider implements WalletCredentialProvider, PersonalTokenConnector {
  readonly kind = "personal_token" as const;
  constructor(
    private readonly store: WalletLinkStore,
    private readonly box: SecretBoxWalletTokens,
  ) {}

  async getAccessToken(userId: UserId): Promise<string> {
    const link = await this.store.get(userId);
    if (!link?.sealedToken || link.status !== "active") throw new WalletReconnectRequiredError();
    const token = this.box.open(userId, link.linkId, link.sealedToken);
    if (!token) throw new WalletReconnectRequiredError();
    return token;
  }

  async onUnauthorized(userId: UserId): Promise<void> {
    await this.store.setStatus(userId, "needs_reconnect", new Date());
  }

  async connect(userId: UserId, token: string, now: Date): Promise<void> {
    const linkId = randomUUID();
    await this.store.saveToken(userId, linkId, this.box.seal(userId, linkId, token), now);
  }
}

export class DrizzleWalletLinkStore implements WalletLinkStore {
  constructor(private readonly db: Database) {}

  async get(userId: UserId): Promise<WalletLink | null> {
    const [row] = await this.db
      .select()
      .from(walletLinks)
      .where(and(eq(walletLinks.userId, userId.value), isNull(walletLinks.deletedAt)))
      .limit(1);
    return row ? toLink(row) : null;
  }

  async saveToken(userId: UserId, linkId: string, sealedToken: string, now: Date): Promise<void> {
    await this.db
      .insert(walletLinks)
      .values({ userId: userId.value, linkId, authKind: "personal_token", status: "active", sealedToken, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: walletLinks.userId,
        set: {
          linkId,
          authKind: "personal_token",
          status: "active",
          sealedToken,
          sealedRefreshToken: null,
          tokenExpiresAt: null,
          updatedAt: now,
          lastRev: null,
          retryAfter: null,
        },
      });
  }

  async setStatus(userId: UserId, status: WalletLinkStatus, now: Date): Promise<void> {
    await this.db.update(walletLinks).set({ status, updatedAt: now }).where(eq(walletLinks.userId, userId.value));
  }

  async wipe(userId: UserId, now: Date): Promise<void> {
    await this.db
      .update(walletLinks)
      .set({
        sealedToken: null,
        sealedRefreshToken: null,
        tokenExpiresAt: null,
        status: "revoked",
        runningSince: null,
        updatedAt: now,
      })
      .where(eq(walletLinks.userId, userId.value));
  }

  async setInterval(userId: UserId, hours: number, now: Date): Promise<void> {
    await this.db
      .update(walletLinks)
      .set({ intervalHours: hours, updatedAt: now })
      .where(eq(walletLinks.userId, userId.value));
  }

  async mappings(userId: UserId): Promise<WalletMapping[]> {
    const rows = await this.db
      .select()
      .from(walletAccountMap)
      .where(and(eq(walletAccountMap.userId, userId.value), isNull(walletAccountMap.deletedAt)));
    return rows.map((row) => ({
      walletAccountId: row.walletAccountId,
      walletAccountName: row.walletAccountName,
      koshAccountId: row.koshAccountId,
    }));
  }

  async mappingHistory(userId: UserId): Promise<WalletMapping[]> {
    return this.db.select({ walletAccountId: walletAccountMap.walletAccountId, walletAccountName: walletAccountMap.walletAccountName, koshAccountId: walletAccountMap.koshAccountId })
      .from(walletAccountMap).where(eq(walletAccountMap.userId, userId.value));
  }

  async replaceMappings(userId: UserId, mappings: readonly WalletMapping[], now: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.update(walletAccountMap).set({ deletedAt: now }).where(and(eq(walletAccountMap.userId, userId.value), isNull(walletAccountMap.deletedAt)));
      if (mappings.length) await tx.insert(walletAccountMap).values(mappings.map((m) => ({ ...m, userId: userId.value, createdAt: now })));
      await tx.update(walletLinks).set({ lastRev: null, updatedAt: now }).where(eq(walletLinks.userId, userId.value));
    });
  }

  async setMapping(userId: UserId, walletAccountId: string, walletAccountName: string, koshAccountId: string | null, now: Date): Promise<void> {
    const current = (await this.mappings(userId)).filter((m) => m.walletAccountId !== walletAccountId);
    if (koshAccountId) current.push({ walletAccountId, walletAccountName, koshAccountId });
    await this.replaceMappings(userId, current, now);
  }

  async release(userId: UserId): Promise<void> {
    await this.db.update(walletLinks).set({ runningSince: null }).where(eq(walletLinks.userId, userId.value));
  }

  async claim(userId: UserId, now: Date, staleBefore: Date): Promise<boolean> {
    const result = await this.db
      .update(walletLinks)
      .set({ runningSince: now })
      .where(
        and(
          eq(walletLinks.userId, userId.value),
          or(isNull(walletLinks.runningSince), lt(walletLinks.runningSince, staleBefore)),
        ),
      );
    return (result as unknown as { rowsAffected?: number }).rowsAffected === 1;
  }

  async finish(
    userId: UserId,
    patch: { lastRev?: string | null; lastSyncAt?: Date; lastResult: unknown; retryAfter?: Date | null },
  ): Promise<void> {
    await this.db
      .update(walletLinks)
      .set({
        runningSince: null,
        lastResult: JSON.stringify(patch.lastResult),
        ...(patch.lastRev !== undefined ? { lastRev: patch.lastRev } : {}),
        ...(patch.lastSyncAt ? { lastSyncAt: patch.lastSyncAt } : {}),
        ...(patch.retryAfter !== undefined ? { retryAfter: patch.retryAfter } : {}),
      })
      .where(eq(walletLinks.userId, userId.value));
  }

  async withAutoSync(): Promise<{ userId: string; link: WalletLink }[]> {
    const rows = await this.db.select().from(walletLinks).where(and(gt(walletLinks.intervalHours, 0), isNull(walletLinks.deletedAt)));
    return rows.map((row) => ({ userId: row.userId, link: toLink(row) }));
  }
}

function toLink(row: typeof walletLinks.$inferSelect): WalletLink {
  let lastResult: unknown = null;
  try {
    lastResult = row.lastResult ? JSON.parse(row.lastResult) : null;
  } catch {
    lastResult = null;
  }
  return {
    linkId: row.linkId,
    authKind: row.authKind,
    status: row.status,
    sealedToken: row.sealedToken,
    intervalHours: row.intervalHours,
    lastRev: row.lastRev,
    lastSyncAt: row.lastSyncAt,
    lastResult,
    runningSince: row.runningSince,
    retryAfter: row.retryAfter,
  };
}
