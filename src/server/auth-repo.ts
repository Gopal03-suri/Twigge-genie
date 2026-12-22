import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import {
  apiTokens,
  profiles,
  sessions,
  users,
  type DietType,
} from "@/db/schema";
import { AppError, isPgUniqueViolation } from "./errors";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  createdAt: Date;
}

export interface StoredUser extends PublicUser {
  passwordHash: string | null;
}

export interface UserProfile {
  userId: string;
  diet: DietType;
  allergens: string[];
  city: string;
  addressLabel: string | null;
  lat: number | null;
  lng: number | null;
  budgetPaise: number | null;
  updatedAt: Date;
}

export interface ApiTokenMetadata {
  id: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface StoredApiToken extends ApiTokenMetadata {
  tokenHash: string;
}

export interface StoredSession {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface AuthRepository {
  createUserWithProfile(input: {
    email: string;
    name: string;
    passwordHash: string | null;
    profile: {
      diet: DietType;
      allergens: string[];
      city: string;
      addressLabel: string | null;
      lat: number | null;
      lng: number | null;
      budgetPaise: number | null;
    };
  }): Promise<{ user: PublicUser; profile: UserProfile }>;

  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(userId: string): Promise<PublicUser | null>;

  createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<StoredSession>;
  findValidSessionWithUser(
    tokenHash: string,
    now: Date
  ): Promise<{ session: StoredSession; user: PublicUser } | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;

  getProfileByUserId(userId: string): Promise<UserProfile | null>;
  updateProfileByUserId(
    userId: string,
    patch: Partial<{
      diet: DietType;
      allergens: string[];
      city: string;
      addressLabel: string | null;
      lat: number | null;
      lng: number | null;
      budgetPaise: number | null;
    }>
  ): Promise<UserProfile | null>;

  createApiToken(input: {
    userId: string;
    name: string;
    tokenHash: string;
    tokenPrefix: string;
    scopes: string[];
    expiresAt: Date;
  }): Promise<ApiTokenMetadata>;
  listApiTokensByUserId(userId: string): Promise<ApiTokenMetadata[]>;
  revokeApiTokenByIdForUser(
    tokenId: string,
    userId: string,
    now: Date
  ): Promise<boolean>;
  findValidApiTokenWithUser(
    tokenHash: string,
    now: Date
  ): Promise<{ token: ApiTokenMetadata; user: PublicUser } | null>;
  touchApiTokenLastUsed(tokenId: string, now: Date): Promise<void>;
}

function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    createdAt: row.createdAt,
  };
}

function toTokenMetadata(
  row: typeof apiTokens.$inferSelect
): ApiTokenMetadata {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    scopes: row.scopes,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export function createPgAuthRepository(db: Database): AuthRepository {
  return {
    async createUserWithProfile(input) {
      try {
        return await db.transaction(async (tx) => {
          const [userRow] = await tx
            .insert(users)
            .values({
              email: input.email,
              name: input.name,
              passwordHash: input.passwordHash,
            })
            .returning();
          if (!userRow) {
            throw new AppError(500, "USER_CREATE_FAILED", "Failed to create user");
          }

          const [profileRow] = await tx
            .insert(profiles)
            .values({
              userId: userRow.id,
              diet: input.profile.diet,
              allergens: input.profile.allergens,
              city: input.profile.city,
              addressLabel: input.profile.addressLabel,
              lat: input.profile.lat,
              lng: input.profile.lng,
              budgetPaise: input.profile.budgetPaise,
            })
            .returning();
          if (!profileRow) {
            throw new AppError(
              500,
              "PROFILE_CREATE_FAILED",
              "Failed to create profile"
            );
          }

          return { user: toPublicUser(userRow), profile: profileRow };
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            "EMAIL_TAKEN",
            "An account with that email already exists"
          );
        }
        throw err;
      }
    },

    async findUserByEmail(email) {
      const [row] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (!row) return null;
      return { ...toPublicUser(row), passwordHash: row.passwordHash };
    },

    async findUserById(userId) {
      const [row] = await db
        .select()
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return row ? toPublicUser(row) : null;
    },

    async createSession(input) {
      const [row] = await db
        .insert(sessions)
        .values({
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
        })
        .returning();
      if (!row) {
        throw new AppError(
          500,
          "SESSION_CREATE_FAILED",
          "Failed to create session"
        );
      }
      return row;
    },

    async findValidSessionWithUser(tokenHash, now) {
      const [row] = await db
        .select({
          session: sessions,
          user: users,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
        .limit(1);
      if (!row) return null;
      return { session: row.session, user: toPublicUser(row.user) };
    },

    async deleteSessionByTokenHash(tokenHash) {
      await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    },

    async getProfileByUserId(userId) {
      const [row] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.userId, userId))
        .limit(1);
      return row ?? null;
    },

    async updateProfileByUserId(userId, patch) {
      const [row] = await db
        .update(profiles)
        .set({
          ...patch,
          updatedAt: new Date(),
        })
        .where(eq(profiles.userId, userId))
        .returning();
      return row ?? null;
    },

    async createApiToken(input) {
      const [row] = await db
        .insert(apiTokens)
        .values({
          userId: input.userId,
          name: input.name,
          tokenHash: input.tokenHash,
          tokenPrefix: input.tokenPrefix,
          scopes: input.scopes,
          expiresAt: input.expiresAt,
        })
        .returning();
      if (!row) {
        throw new AppError(
          500,
          "TOKEN_CREATE_FAILED",
          "Failed to create API token"
        );
      }
      return toTokenMetadata(row);
    },

    async listApiTokensByUserId(userId) {
      const rows = await db
        .select()
        .from(apiTokens)
        .where(eq(apiTokens.userId, userId))
        .orderBy(desc(apiTokens.createdAt));
      return rows.map(toTokenMetadata);
    },

    async revokeApiTokenByIdForUser(tokenId, userId, now) {
      const rows = await db
        .update(apiTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(apiTokens.id, tokenId),
            eq(apiTokens.userId, userId),
            isNull(apiTokens.revokedAt)
          )
        )
        .returning({ id: apiTokens.id });
      return rows.length > 0;
    },

    async findValidApiTokenWithUser(tokenHash, now) {
      const [row] = await db
        .select({
          token: apiTokens,
          user: users,
        })
        .from(apiTokens)
        .innerJoin(users, eq(apiTokens.userId, users.id))
        .where(
          and(
            eq(apiTokens.tokenHash, tokenHash),
            isNull(apiTokens.revokedAt),
            gt(apiTokens.expiresAt, now)
          )
        )
        .limit(1);
      if (!row) return null;
      return { token: toTokenMetadata(row.token), user: toPublicUser(row.user) };
    },

    async touchApiTokenLastUsed(tokenId, now) {
      await db
        .update(apiTokens)
        .set({ lastUsedAt: now })
        .where(eq(apiTokens.id, tokenId));
    },
  };
}

let defaultRepo: AuthRepository | undefined;

export function getAuthRepository(): AuthRepository {
  if (!defaultRepo) {
    defaultRepo = createPgAuthRepository(getDb());
  }
  return defaultRepo;
}
