import { randomUUID } from "node:crypto";
import type {
  ApiTokenMetadata,
  AuthRepository,
  PublicUser,
  StoredApiToken,
  StoredSession,
  StoredUser,
  UserProfile,
} from "@/server/auth-repo";
import { AppError } from "@/server/errors";

export interface MemoryAuthStore {
  users: Map<string, StoredUser>;
  profiles: Map<string, UserProfile>;
  sessions: Map<string, StoredSession>;
  tokens: Map<string, StoredApiToken>;
}

export function createMemoryAuthRepository(): {
  repo: AuthRepository;
  store: MemoryAuthStore;
} {
  const store: MemoryAuthStore = {
    users: new Map(),
    profiles: new Map(),
    sessions: new Map(),
    tokens: new Map(),
  };

  function toPublicUser(u: StoredUser): PublicUser {
    return { id: u.id, email: u.email, name: u.name, createdAt: u.createdAt };
  }

  function toTokenMetadata(t: StoredApiToken): ApiTokenMetadata {
    const { tokenHash: _ignored, ...meta } = t;
    return meta;
  }

  const repo: AuthRepository = {
    async createUserWithProfile(input) {
      for (const u of store.users.values()) {
        if (u.email === input.email) {
          throw new AppError(
            409,
            "EMAIL_TAKEN",
            "An account with that email already exists"
          );
        }
      }
      const id = randomUUID();
      const now = new Date();
      const user: StoredUser = {
        id,
        email: input.email,
        name: input.name,
        passwordHash: input.passwordHash,
        createdAt: now,
      };
      const profile: UserProfile = {
        userId: id,
        ...input.profile,
        updatedAt: now,
      };
      store.users.set(id, user);
      store.profiles.set(id, profile);
      return { user: toPublicUser(user), profile: { ...profile } };
    },

    async findUserByEmail(email) {
      for (const u of store.users.values()) {
        if (u.email === email) return { ...u };
      }
      return null;
    },

    async findUserById(userId) {
      const u = store.users.get(userId);
      return u ? toPublicUser(u) : null;
    },

    async createSession(input) {
      const session: StoredSession = {
        id: randomUUID(),
        userId: input.userId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        createdAt: new Date(),
      };
      store.sessions.set(session.tokenHash, session);
      return { ...session };
    },

    async findValidSessionWithUser(tokenHash, now) {
      const session = store.sessions.get(tokenHash);
      if (!session || session.expiresAt <= now) return null;
      const user = store.users.get(session.userId);
      if (!user) return null;
      return { session: { ...session }, user: toPublicUser(user) };
    },

    async deleteSessionByTokenHash(tokenHash) {
      store.sessions.delete(tokenHash);
    },

    async getProfileByUserId(userId) {
      const p = store.profiles.get(userId);
      return p ? { ...p, allergens: [...p.allergens] } : null;
    },

    async updateProfileByUserId(userId, patch) {
      const existing = store.profiles.get(userId);
      if (!existing) return null;
      const updated: UserProfile = {
        ...existing,
        ...patch,
        updatedAt: new Date(),
      };
      store.profiles.set(userId, updated);
      return { ...updated, allergens: [...updated.allergens] };
    },

    async createApiToken(input) {
      for (const existing of store.tokens.values()) {
        if (existing.tokenHash === input.tokenHash) {
          throw new AppError(409, "TOKEN_HASH_COLLISION", "Token already exists");
        }
      }
      const token: StoredApiToken = {
        id: randomUUID(),
        userId: input.userId,
        name: input.name,
        tokenHash: input.tokenHash,
        tokenPrefix: input.tokenPrefix,
        scopes: [...input.scopes],
        lastUsedAt: null,
        expiresAt: input.expiresAt,
        revokedAt: null,
        createdAt: new Date(),
      };
      store.tokens.set(token.id, token);
      return toTokenMetadata(token);
    },

    async listApiTokensByUserId(userId) {
      return [...store.tokens.values()]
        .filter((t) => t.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map(toTokenMetadata);
    },

    async revokeApiTokenByIdForUser(tokenId, userId, now) {
      const token = store.tokens.get(tokenId);
      if (!token || token.userId !== userId || token.revokedAt !== null) {
        return false;
      }
      token.revokedAt = now;
      return true;
    },

    async findValidApiTokenWithUser(tokenHash, now) {
      for (const token of store.tokens.values()) {
        if (
          token.tokenHash === tokenHash &&
          token.revokedAt === null &&
          token.expiresAt > now
        ) {
          const user = store.users.get(token.userId);
          if (!user) return null;
          return { token: toTokenMetadata(token), user: toPublicUser(user) };
        }
      }
      return null;
    },

    async touchApiTokenLastUsed(tokenId, now) {
      const token = store.tokens.get(tokenId);
      if (token) {
        token.lastUsedAt = now;
      }
    },
  };

  return { repo, store };
}
