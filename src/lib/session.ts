/**
 * Client-side tab/page session guard.
 *
 * Uses `sessionStorage`, which persists across same-tab navigations and page
 * refreshes (`F5`) but is automatically cleared when the user closes the tab or
 * browser (including when browsers restore tabs on restart).
 */
export const TAB_SESSION_KEY = "tg_session_active";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export interface SessionProfile {
  userId: string;
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  addressLabel: string | null;
  lat: number | null;
  lng: number | null;
  budgetPaise: number | null;
}

export interface AuthMeResponse {
  user: SessionUser;
  profile: SessionProfile;
  authMethod: "cookie" | "token";
}

export function markTabSessionActive(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(TAB_SESSION_KEY, "1");
  } catch {
    // Ignore storage errors (e.g. restricted browsing contexts).
  }
}

export function clearTabSessionActive(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(TAB_SESSION_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function hasTabSessionActive(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(TAB_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Verifies the current browser session. If this tab has no active session
 * marker (meaning the user closed and reopened the page/browser), any leftover
 * cookie session is logged out on the server so it is revoked and cleared.
 */
export async function checkOrClearStaleSession(): Promise<AuthMeResponse | null> {
  const res = await fetch("/api/auth/me", { cache: "no-store" });
  if (res.status === 401) {
    clearTabSessionActive();
    return null;
  }
  if (!res.ok) {
    throw new Error("Could not verify session.");
  }

  const data = (await res.json()) as AuthMeResponse;
  if (data.authMethod === "cookie" && !hasTabSessionActive()) {
    await fetch("/api/auth/logout", {
      method: "POST",
      cache: "no-store",
    }).catch(() => {});
    clearTabSessionActive();
    return null;
  }

  return data;
}
