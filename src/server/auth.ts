import { randomUUID } from "node:crypto";
import { getCityDefaultLocation } from "@/lib/cities";
import {
  createTokenSchema,
  evalTokenSchema,
  formatZodError,
  loginSchema,
  profileUpdateSchema,
  signupSchema,
  tokenIdParamSchema,
} from "@/lib/validation";
import {
  getAuthRepository,
  type ApiTokenMetadata,
  type AuthRepository,
  type PublicUser,
  type UserProfile,
} from "./auth-repo";
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from "./crypto";
import { AppError } from "./errors";

export const SESSION_COOKIE_NAME = "tg_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_API_TOKEN_DAYS = 30;
export const EVAL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CITY = "Bengaluru";

export interface AuthContext {
  user: PublicUser;
  authMethod: "cookie" | "token";
  tokenId?: string;
  tokenExpiresAt?: Date;
}

export interface SessionCookieConfig {
  name: string;
  value: string;
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  expires?: Date;
}

/**
 * Builds an httpOnly browser session cookie (no Expires/Max-Age) so closing
 * the browser clears the cookie instead of persisting it on disk. Server-side
 * session expiry is still enforced via the database `sessions.expires_at` column.
 */
export function buildSessionCookie(
  rawToken: string,
  _expiresAt?: Date
): SessionCookieConfig {
  return {
    name: SESSION_COOKIE_NAME,
    value: rawToken,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}

export function buildClearSessionCookie(): SessionCookieConfig {
  return {
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(0),
  };
}

function parseOrThrow<T>(
  parsed:
    | { success: true; data: T }
    | { success: false; error: Parameters<typeof formatZodError>[0] }
): T {
  if (!parsed.success) {
    throw new AppError(400, "INVALID_INPUT", formatZodError(parsed.error));
  }
  return parsed.data;
}

export function createAuthService(
  repo: AuthRepository = getAuthRepository(),
  nowFn: () => Date = () => new Date()
) {
  async function createSessionForUser(userId: string) {
    const { rawToken, tokenHash } = generateOpaqueToken("tgs");
    const expiresAt = new Date(nowFn().getTime() + SESSION_TTL_MS);
    await repo.createSession({ userId, tokenHash, expiresAt });
    return { rawToken, expiresAt };
  }

  return {
    async signup(rawInput: unknown) {
      const input = parseOrThrow(signupSchema.safeParse(rawInput));
      const existing = await repo.findUserByEmail(input.email);
      if (existing) {
        throw new AppError(
          409,
          "EMAIL_TAKEN",
          "An account with that email already exists"
        );
      }
      const passwordHash = await hashPassword(input.password);
      const cityInfo = getCityDefaultLocation(input.city ?? DEFAULT_CITY);
      const { user, profile } = await repo.createUserWithProfile({
        email: input.email,
        name: input.name,
        passwordHash,
        profile: {
          diet: input.diet ?? "nonveg",
          allergens: [],
          city: cityInfo?.city ?? DEFAULT_CITY,
          addressLabel: cityInfo?.addressLabel ?? null,
          lat: cityInfo?.lat ?? null,
          lng: cityInfo?.lng ?? null,
          budgetPaise: null,
        },
      });
      const session = await createSessionForUser(user.id);
      return { user, profile, session };
    },

    async login(rawInput: unknown) {
      const input = parseOrThrow(loginSchema.safeParse(rawInput));
      const userWithHash = await repo.findUserByEmail(input.email);
      const ok = userWithHash
        ? await verifyPassword(input.password, userWithHash.passwordHash)
        : false;
      if (!userWithHash || !ok) {
        throw new AppError(
          401,
          "INVALID_CREDENTIALS",
          "Invalid email or password"
        );
      }
      const { passwordHash: _ignored, ...user } = userWithHash;
      const session = await createSessionForUser(user.id);
      return { user, session };
    },

    async logout(rawSessionToken: string | null | undefined) {
      if (!rawSessionToken) return;
      await repo.deleteSessionByTokenHash(hashToken(rawSessionToken));
    },

    async authenticateSession(
      rawSessionToken: string | null | undefined
    ): Promise<AuthContext | null> {
      if (!rawSessionToken || rawSessionToken.trim().length === 0) return null;
      const found = await repo.findValidSessionWithUser(
        hashToken(rawSessionToken),
        nowFn()
      );
      if (!found) return null;
      return { user: found.user, authMethod: "cookie" };
    },

    async authenticateBearerToken(
      rawToken: string | null | undefined
    ): Promise<AuthContext | null> {
      if (!rawToken || rawToken.trim().length === 0) return null;
      const now = nowFn();
      const found = await repo.findValidApiTokenWithUser(
        hashToken(rawToken),
        now
      );
      if (!found) return null;
      await repo.touchApiTokenLastUsed(found.token.id, now);
      return {
        user: found.user,
        authMethod: "token",
        tokenId: found.token.id,
        tokenExpiresAt: found.token.expiresAt,
      };
    },

    async resolveAuth(options: {
      authorizationHeader: string | null;
      sessionCookie: string | null;
    }): Promise<AuthContext | null> {
      const authHeader = options.authorizationHeader?.trim() ?? "";
      if (authHeader.length > 0) {
        const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
        if (!match || !match[1]) {
          return null;
        }
        return this.authenticateBearerToken(match[1]);
      }
      return this.authenticateSession(options.sessionCookie);
    },

    async getProfile(userId: string): Promise<UserProfile> {
      const profile = await repo.getProfileByUserId(userId);
      if (!profile) {
        throw new AppError(404, "PROFILE_NOT_FOUND", "Profile not found");
      }
      return profile;
    },

    async whoami(userId: string): Promise<{ diet: string; city: string }> {
      const profile = await this.getProfile(userId);
      return {
        diet: profile.diet,
        city: profile.city,
      };
    },

    async updateProfile(
      userId: string,
      rawInput: unknown
    ): Promise<UserProfile> {
      // Zod strips unknown keys such as user_id / userId so callers cannot target another user.
      const input = parseOrThrow(profileUpdateSchema.safeParse(rawInput));
      const patch: Parameters<AuthRepository["updateProfileByUserId"]>[1] = {};
      if (input.addressLabel !== undefined)
        patch.addressLabel = input.addressLabel;
      if (input.lat !== undefined) patch.lat = input.lat;
      if (input.lng !== undefined) patch.lng = input.lng;
      if (input.city !== undefined) patch.city = input.city;
      if (input.diet !== undefined) patch.diet = input.diet;
      if (input.allergens !== undefined) patch.allergens = input.allergens;
      if (input.budgetPaise !== undefined) patch.budgetPaise = input.budgetPaise;

      if (Object.keys(patch).length === 0) {
        return this.getProfile(userId);
      }

      const updated = await repo.updateProfileByUserId(userId, patch);
      if (!updated) {
        throw new AppError(404, "PROFILE_NOT_FOUND", "Profile not found");
      }
      return updated;
    },

    async createApiToken(
      userId: string,
      rawInput: unknown
    ): Promise<{ token: string; metadata: ApiTokenMetadata }> {
      const input = parseOrThrow(createTokenSchema.safeParse(rawInput));
      const days = input.expiresInDays ?? DEFAULT_API_TOKEN_DAYS;
      const expiresAt = new Date(nowFn().getTime() + days * DAY_MS);
      const { rawToken, tokenHash, tokenPrefix } = generateOpaqueToken("tg");

      const metadata = await repo.createApiToken({
        userId,
        name: input.name,
        tokenHash,
        tokenPrefix,
        scopes: input.scopes ?? [],
        expiresAt,
      });

      return { token: rawToken, metadata };
    },

    async listApiTokens(userId: string): Promise<ApiTokenMetadata[]> {
      return repo.listApiTokensByUserId(userId);
    },

    async revokeApiToken(userId: string, rawTokenId: string): Promise<void> {
      const tokenId = parseOrThrow(tokenIdParamSchema.safeParse(rawTokenId));
      const revoked = await repo.revokeApiTokenByIdForUser(
        tokenId,
        userId,
        nowFn()
      );
      if (!revoked) {
        throw new AppError(404, "TOKEN_NOT_FOUND", "API token not found");
      }
    },

    async issueEvalToken(rawInput: unknown): Promise<{ token: string }> {
      const input = parseOrThrow(evalTokenSchema.safeParse(rawInput));
      const cityInfo = getCityDefaultLocation(input.city);
      if (!cityInfo) {
        throw new AppError(400, "UNSUPPORTED_CITY", "Unsupported city");
      }

      const uniqueId = randomUUID();
      const email = `eval-${uniqueId}@eval.twiggy.local`;
      const budgetPaise =
        input.budget === null || input.budget === undefined
          ? null
          : Math.round(input.budget * 100);

      const { user } = await repo.createUserWithProfile({
        email,
        name: `Eval User ${uniqueId.slice(0, 8)}`,
        passwordHash: null,
        profile: {
          diet: input.diet,
          allergens: input.allergens,
          city: cityInfo.city,
          addressLabel: cityInfo.addressLabel,
          lat: cityInfo.lat,
          lng: cityInfo.lng,
          budgetPaise,
        },
      });

      const { rawToken, tokenHash, tokenPrefix } = generateOpaqueToken("tg");
      const expiresAt = new Date(nowFn().getTime() + EVAL_TOKEN_TTL_MS);

      await repo.createApiToken({
        userId: user.id,
        name: "Eval token",
        tokenHash,
        tokenPrefix,
        scopes: [],
        expiresAt,
      });

      return { token: rawToken };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;

let defaultService: AuthService | undefined;

export function getAuthService(): AuthService {
  if (!defaultService) {
    defaultService = createAuthService();
  }
  return defaultService;
}
