import { and, desc, eq, gt, lt, sql } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { groupOrders, type GroupOrderRow } from "@/db/schema";
import { AppError } from "./errors";

export type GroupOrderRecord = GroupOrderRow;

export interface GroupRepository {
  createGroupOrder(input: {
    hostUserId: string;
    cartId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<GroupOrderRecord>;

  getLatestByHostUserId(hostUserId: string): Promise<GroupOrderRecord | null>;

  getByTokenHash(tokenHash: string): Promise<GroupOrderRecord | null>;

  closeOpenByHostUserId(
    hostUserId: string,
    now: Date
  ): Promise<GroupOrderRecord | null>;

  /**
   * Atomically increments request_count when the group is open, unexpired,
   * and below maxRequests. Returns null if the limit was reached or row missing.
   */
  consumeRequest(
    id: string,
    now: Date,
    maxRequests: number
  ): Promise<GroupOrderRecord | null>;
}

export function createPgGroupRepository(db: Database): GroupRepository {
  return {
    async createGroupOrder(input) {
      return db.transaction(async (tx) => {
        // Close any previously open group order for this host so only one link is active.
        await tx
          .update(groupOrders)
          .set({
            status: "closed",
            closedAt: input.now,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(groupOrders.hostUserId, input.hostUserId),
              eq(groupOrders.status, "open")
            )
          );

        const [created] = await tx
          .insert(groupOrders)
          .values({
            hostUserId: input.hostUserId,
            cartId: input.cartId,
            tokenHash: input.tokenHash,
            status: "open",
            requestCount: 0,
            expiresAt: input.expiresAt,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning();
        if (!created) {
          throw new AppError(
            500,
            "GROUP_CREATE_FAILED",
            "Failed to create group order"
          );
        }
        return created;
      });
    },

    async getLatestByHostUserId(hostUserId) {
      const [row] = await db
        .select()
        .from(groupOrders)
        .where(eq(groupOrders.hostUserId, hostUserId))
        .orderBy(desc(groupOrders.createdAt))
        .limit(1);
      return row ?? null;
    },

    async getByTokenHash(tokenHash) {
      const [row] = await db
        .select()
        .from(groupOrders)
        .where(eq(groupOrders.tokenHash, tokenHash))
        .limit(1);
      return row ?? null;
    },

    async closeOpenByHostUserId(hostUserId, now) {
      const [updated] = await db
        .update(groupOrders)
        .set({
          status: "closed",
          closedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(groupOrders.hostUserId, hostUserId),
            eq(groupOrders.status, "open")
          )
        )
        .returning();
      return updated ?? null;
    },

    async consumeRequest(id, now, maxRequests) {
      const [updated] = await db
        .update(groupOrders)
        .set({
          requestCount: sql`${groupOrders.requestCount} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(groupOrders.id, id),
            eq(groupOrders.status, "open"),
            gt(groupOrders.expiresAt, now),
            lt(groupOrders.requestCount, maxRequests)
          )
        )
        .returning();
      return updated ?? null;
    },
  };
}

let defaultRepo: GroupRepository | undefined;

export function getGroupRepository(): GroupRepository {
  if (!defaultRepo) {
    defaultRepo = createPgGroupRepository(getDb());
  }
  return defaultRepo;
}
