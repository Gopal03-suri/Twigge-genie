import { randomUUID } from "node:crypto";
import type { GroupOrderRecord, GroupRepository } from "@/server/group-repo";

export interface MemoryGroupStore {
  byId: Map<string, GroupOrderRecord>;
}

export function createMemoryGroupRepository(): {
  repo: GroupRepository;
  store: MemoryGroupStore;
} {
  const store: MemoryGroupStore = {
    byId: new Map(),
  };

  const repo: GroupRepository = {
    async createGroupOrder(input) {
      for (const row of store.byId.values()) {
        if (row.hostUserId === input.hostUserId && row.status === "open") {
          row.status = "closed";
          row.closedAt = input.now;
          row.updatedAt = input.now;
        }
      }
      const row: GroupOrderRecord = {
        id: randomUUID(),
        hostUserId: input.hostUserId,
        cartId: input.cartId,
        tokenHash: input.tokenHash,
        status: "open",
        requestCount: 0,
        expiresAt: input.expiresAt,
        closedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      };
      store.byId.set(row.id, row);
      return { ...row };
    },

    async getLatestByHostUserId(hostUserId) {
      const rows = [...store.byId.values()]
        .filter((r) => r.hostUserId === hostUserId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return rows[0] ? { ...rows[0] } : null;
    },

    async getByTokenHash(tokenHash) {
      for (const row of store.byId.values()) {
        if (row.tokenHash === tokenHash) return { ...row };
      }
      return null;
    },

    async closeOpenByHostUserId(hostUserId, now) {
      for (const row of store.byId.values()) {
        if (row.hostUserId === hostUserId && row.status === "open") {
          row.status = "closed";
          row.closedAt = now;
          row.updatedAt = now;
          return { ...row };
        }
      }
      return null;
    },

    async consumeRequest(id, now, maxRequests) {
      const row = store.byId.get(id);
      if (!row) return null;
      if (row.status !== "open") return null;
      if (row.expiresAt.getTime() <= now.getTime()) return null;
      if (row.requestCount >= maxRequests) return null;
      row.requestCount += 1;
      row.updatedAt = now;
      return { ...row };
    },
  };

  return { repo, store };
}
