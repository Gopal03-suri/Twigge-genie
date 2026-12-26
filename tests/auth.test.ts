import { describe, expect, it } from "vitest";
import { getCityDefaultLocation } from "@/lib/cities";
import { createSlidingWindowRateLimiter } from "@/lib/rate-limit";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createAuthService,
} from "@/server/auth";
import { hashPassword, hashToken, verifyPassword } from "@/server/crypto";
import { AppError } from "@/server/errors";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";

describe("password hashing", () => {
  it("uses random salts and verifies matching password only", async () => {
    const h1 = await hashPassword("correct-horse-123");
    const h2 = await hashPassword("correct-horse-123");
    expect(h1).not.toBe(h2);
    expect(await verifyPassword("correct-horse-123", h1)).toBe(true);
    expect(await verifyPassword("wrong-password", h1)).toBe(false);
    expect(await verifyPassword("correct-horse-123", null)).toBe(false);
  });
});

describe("auth, profile, and tokens", () => {
  it("rejects bad input across signup, profile, token creation, and eval token", async () => {
    const { repo } = createMemoryAuthRepository();
    const auth = createAuthService(repo);

    await expect(
      auth.signup({ email: "not-an-email", password: "short", name: "" })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    await expect(
      auth.issueEvalToken({
        diet: "carnivore",
        allergens: [],
        city: "Bengaluru",
        budget: 300,
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    await expect(
      auth.issueEvalToken({
        diet: "veg",
        allergens: [],
        city: "Atlantis",
        budget: 300,
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    await expect(
      auth.issueEvalToken({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget: -50,
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    const { user } = await auth.signup({
      email: "a@example.com",
      password: "password123",
      name: "Alice",
    });

    await expect(
      auth.updateProfile(user.id, { lat: 12.97, lng: null })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    await expect(
      auth.updateProfile(user.id, { budgetPaise: -100 })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    await expect(
      auth.createApiToken(user.id, { name: "", expiresInDays: 999 })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

    await expect(auth.revokeApiToken(user.id, "not-a-uuid")).rejects.toMatchObject(
      { status: 400, code: "INVALID_INPUT" }
    );
  });

  it("enforces unique users on signup and creates unique users on each eval token call", async () => {
    const { repo, store } = createMemoryAuthRepository();
    const auth = createAuthService(repo);

    await auth.signup({
      email: "alice@example.com",
      password: "password123",
      name: "Alice",
      city: "Mumbai",
      diet: "eggetarian",
    });

    await expect(
      auth.signup({
        email: "ALICE@example.com",
        password: "other-password-123",
        name: "Alice 2",
      })
    ).rejects.toThrow(AppError);

    const t1 = await auth.issueEvalToken({
      diet: "veg",
      allergens: ["Peanut"],
      city: "Bengaluru",
      budget: 300,
    });
    const t2 = await auth.issueEvalToken({
      diet: "jain",
      allergens: ["gluten"],
      city: "Delhi",
      budget: 450,
    });

    expect(t1.token).not.toBe(t2.token);
    expect(store.users.size).toBe(3);

    const auth1 = await auth.authenticateBearerToken(t1.token);
    const auth2 = await auth.authenticateBearerToken(t2.token);
    expect(auth1?.user.id).not.toBe(auth2?.user.id);

    const p1 = await auth.getProfile(auth1!.user.id);
    const defaults = getCityDefaultLocation("Bengaluru")!;
    expect(p1.city).toBe("Bengaluru");
    expect(p1.diet).toBe("veg");
    expect(p1.allergens).toEqual(["peanut"]);
    expect(p1.budgetPaise).toBe(30000);
    expect(p1.lat).toBe(defaults.lat);
    expect(p1.lng).toBe(defaults.lng);
  });

  it("stores tokens only as hashes and rejects expired or revoked tokens", async () => {
    let nowMs = Date.UTC(2026, 11, 21, 8, 0, 0);
    const { repo, store } = createMemoryAuthRepository();
    const auth = createAuthService(repo, () => new Date(nowMs));

    const { user } = await auth.signup({
      email: "bob@example.com",
      password: "password123",
      name: "Bob",
    });

    const created = await auth.createApiToken(user.id, {
      name: "Short-lived",
      expiresInDays: 1,
    });

    const stored = [...store.tokens.values()][0]!;
    expect(stored.tokenHash).toBe(hashToken(created.token));
    expect(stored.tokenHash).not.toBe(created.token);
    expect(JSON.stringify(stored)).not.toContain(created.token);

    // Valid right after creation.
    const valid = await auth.resolveAuth({
      authorizationHeader: `Bearer ${created.token}`,
      sessionCookie: null,
    });
    expect(valid?.user.id).toBe(user.id);
    expect(valid?.authMethod).toBe("token");

    // Expired after 1 day + 1 ms.
    nowMs += 24 * 60 * 60 * 1000 + 1;
    const expired = await auth.resolveAuth({
      authorizationHeader: `Bearer ${created.token}`,
      sessionCookie: null,
    });
    expect(expired).toBeNull();

    // Revoked token is rejected even before expiry.
    const fresh = await auth.createApiToken(user.id, {
      name: "Revocable",
      expiresInDays: 7,
    });
    await auth.revokeApiToken(user.id, fresh.metadata.id);
    const revoked = await auth.authenticateBearerToken(fresh.token);
    expect(revoked).toBeNull();
  });

  it("isolates users: profiles, tokens, and ignoring injected user_id fields", async () => {
    const { repo } = createMemoryAuthRepository();
    const auth = createAuthService(repo);

    const alice = await auth.signup({
      email: "alice@example.com",
      password: "password123",
      name: "Alice",
      city: "Pune",
      diet: "veg",
    });
    const bob = await auth.signup({
      email: "bob@example.com",
      password: "password123",
      name: "Bob",
      city: "Chennai",
      diet: "nonveg",
    });

    const bobToken = await auth.createApiToken(bob.user.id, {
      name: "Bob Token",
    });

    // Alice cannot list or revoke Bob's token.
    const aliceTokens = await auth.listApiTokens(alice.user.id);
    expect(aliceTokens).toEqual([]);
    await expect(
      auth.revokeApiToken(alice.user.id, bobToken.metadata.id)
    ).rejects.toMatchObject({ status: 404, code: "TOKEN_NOT_FOUND" });

    // Passing Bob's user_id in Alice's profile update body has no effect.
    await auth.updateProfile(alice.user.id, {
      user_id: bob.user.id,
      userId: bob.user.id,
      diet: "jain",
      allergens: ["dairy"],
      city: "Mumbai",
      addressLabel: "Alice Home",
      lat: 19.05,
      lng: 72.88,
      budgetPaise: 50000,
    });

    const aliceProfile = await auth.getProfile(alice.user.id);
    const bobProfile = await auth.getProfile(bob.user.id);
    expect(aliceProfile.diet).toBe("jain");
    expect(bobProfile.diet).toBe("nonveg");
    expect(bobProfile.city).toBe("Chennai");
    expect(bobProfile.allergens).toEqual([]);
  });

  it("supports httpOnly cookie login/logout lifecycle", async () => {
    const { repo } = createMemoryAuthRepository();
    const auth = createAuthService(repo);

    const { user } = await auth.signup({
      email: "cookie@example.com",
      password: "password123",
      name: "Cookie User",
    });
    const loginRes = await auth.login({
      email: "cookie@example.com",
      password: "password123",
    });

    const cookie = buildSessionCookie(
      loginRes.session.rawToken,
      loginRes.session.expiresAt
    );
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("lax");
    expect(cookie.path).toBe("/");
    expect(cookie.expires).toBeUndefined();

    const resolved = await auth.resolveAuth({
      authorizationHeader: null,
      sessionCookie: cookie.value,
    });
    expect(resolved?.user.id).toBe(user.id);
    expect(resolved?.authMethod).toBe("cookie");

    await auth.logout(cookie.value);
    const afterLogout = await auth.resolveAuth({
      authorizationHeader: null,
      sessionCookie: cookie.value,
    });
    expect(afterLogout).toBeNull();

    const cleared = buildClearSessionCookie();
    expect(cleared.httpOnly).toBe(true);
    expect(cleared.value).toBe("");
    expect(cleared.expires?.getTime()).toBe(0);
  });

  it("rate limits above threshold without blocking normal test runs", () => {
    const limiter = createSlidingWindowRateLimiter({
      maxRequests: 120,
      windowMs: 60_000,
    });
    const base = 1_000_000;
    for (let i = 0; i < 40; i++) {
      expect(limiter.check("127.0.0.1", base + i * 10).allowed).toBe(true);
    }
    for (let i = 40; i < 120; i++) {
      expect(limiter.check("127.0.0.1", base + i * 10).allowed).toBe(true);
    }
    const blocked = limiter.check("127.0.0.1", base + 1500);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Different client IP is isolated.
    expect(limiter.check("10.0.0.2", base + 1500).allowed).toBe(true);

    // Window expiry allows requests again.
    expect(limiter.check("127.0.0.1", base + 61_000).allowed).toBe(true);
  });
});
