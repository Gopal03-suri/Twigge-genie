"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getCityDefaultLocation, SUPPORTED_CITIES } from "@/lib/cities";
import { DIET_VALUES, KNOWN_ALLERGENS, type DietValue } from "@/lib/validation";

interface UserInfo {
  id: string;
  email: string;
  name: string;
}

interface ProfileInfo {
  userId: string;
  diet: DietValue;
  allergens: string[];
  city: string;
  addressLabel: string | null;
  lat: number | null;
  lng: number | null;
  budgetPaise: number | null;
}

interface TokenItem {
  id: string;
  name: string;
  tokenPrefix: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export default function ProfilePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [addressLabel, setAddressLabel] = useState("");
  const [city, setCity] = useState<string>(SUPPORTED_CITIES[0] ?? "Bengaluru");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [diet, setDiet] = useState<DietValue>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [customAllergen, setCustomAllergen] = useState("");
  const [budgetRupees, setBudgetRupees] = useState("");
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [newTokenName, setNewTokenName] = useState("MCP client");
  const [newTokenDays, setNewTokenDays] = useState("30");
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch("/api/auth/me");
      if (meRes.status === 401) {
        router.push("/login");
        return;
      }
      if (!meRes.ok) {
        setError("Could not load profile.");
        return;
      }
      const meData = (await meRes.json()) as {
        user: UserInfo;
        profile: ProfileInfo;
      };
      setUser(meData.user);
      setCity(meData.profile.city);
      setAddressLabel(meData.profile.addressLabel ?? "");
      setLat(meData.profile.lat !== null ? String(meData.profile.lat) : "");
      setLng(meData.profile.lng !== null ? String(meData.profile.lng) : "");
      setDiet(meData.profile.diet);
      setAllergens(meData.profile.allergens);
      setBudgetRupees(
        meData.profile.budgetPaise !== null
          ? String(meData.profile.budgetPaise / 100)
          : ""
      );

      const tokRes = await fetch("/api/tokens");
      if (tokRes.ok) {
        const tokData = (await tokRes.json()) as { tokens: TokenItem[] };
        setTokens(tokData.tokens);
      }
    } catch {
      setError("Network error while loading profile.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  }

  function addCustomAllergen() {
    const cleaned = customAllergen.trim().toLowerCase();
    if (!cleaned) return;
    setAllergens((prev) => (prev.includes(cleaned) ? prev : [...prev, cleaned]));
    setCustomAllergen("");
  }

  function applyCityDefaultCoords() {
    const defaults = getCityDefaultLocation(city);
    if (!defaults) return;
    setLat(String(defaults.lat));
    setLng(String(defaults.lng));
    if (!addressLabel.trim()) {
      setAddressLabel(defaults.addressLabel);
    }
  }

  async function onSaveProfile(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setStatus(null);
    setSaving(true);
    try {
      const parsedLat = lat.trim() === "" ? null : Number(lat);
      const parsedLng = lng.trim() === "" ? null : Number(lng);
      const parsedBudgetPaise =
        budgetRupees.trim() === ""
          ? null
          : Math.round(Number(budgetRupees) * 100);

      const res = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          addressLabel: addressLabel.trim() === "" ? null : addressLabel.trim(),
          city,
          lat: parsedLat,
          lng: parsedLng,
          diet,
          allergens,
          budgetPaise: parsedBudgetPaise,
        }),
      });
      const data = (await res.json()) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(data.error?.message ?? "Failed to update profile");
        return;
      }
      setStatus("Profile saved.");
    } catch {
      setError("Network error while saving profile.");
    } finally {
      setSaving(false);
    }
  }

  async function onCreateToken(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIssuedToken(null);
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newTokenName,
          expiresInDays: Number(newTokenDays),
        }),
      });
      const data = (await res.json()) as {
        token?: string;
        metadata?: TokenItem;
        error?: { message?: string };
      };
      if (!res.ok || !data.token || !data.metadata) {
        setError(data.error?.message ?? "Failed to create API token");
        return;
      }
      setIssuedToken(data.token);
      setTokens((prev) => [data.metadata as TokenItem, ...prev]);
    } catch {
      setError("Network error while creating token.");
    }
  }

  async function onRevokeToken(id: string) {
    setError(null);
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setError("Failed to revoke token.");
        return;
      }
      setTokens((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, revokedAt: new Date().toISOString() } : t
        )
      );
    } catch {
      setError("Network error while revoking token.");
    }
  }

  async function onLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  if (loading) {
    return (
      <main className="container">
        <p className="muted">Loading profile...</p>
      </main>
    );
  }

  const allAllergenOptions = [
    ...new Set([...KNOWN_ALLERGENS, ...allergens]),
  ].sort();

  return (
    <main className="container">
      <div className="nav">
        <Link href="/">← Twiggy Genie</Link>
        <div className="nav-links">
          {user ? <span className="muted">{user.email}</span> : null}
          <button type="button" className="secondary" onClick={onLogout}>
            Log out
          </button>
        </div>
      </div>

      {error ? <div className="alert error">{error}</div> : null}
      {status ? <div className="alert ok">{status}</div> : null}

      <section className="card">
        <h1>Delivery profile</h1>
        <form onSubmit={onSaveProfile}>
          <div className="row">
            <div className="field">
              <label htmlFor="city">City</label>
              <select
                id="city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
              >
                {SUPPORTED_CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="diet">Diet</label>
              <select
                id="diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value as DietValue)}
              >
                {DIET_VALUES.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="budget">Default budget (₹)</label>
              <input
                id="budget"
                type="number"
                min="0"
                step="1"
                placeholder="Optional"
                value={budgetRupees}
                onChange={(e) => setBudgetRupees(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="address">Address</label>
            <input
              id="address"
              type="text"
              placeholder="Flat / Street / Area"
              value={addressLabel}
              onChange={(e) => setAddressLabel(e.target.value)}
            />
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="lat">Latitude</label>
              <input
                id="lat"
                type="number"
                step="any"
                min="-90"
                max="90"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="lng">Longitude</label>
              <input
                id="lng"
                type="number"
                step="any"
                min="-180"
                max="180"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <button
              type="button"
              className="secondary"
              onClick={applyCityDefaultCoords}
            >
              Use default coordinates for {city}
            </button>
          </div>

          <div className="field">
            <label>Allergens</label>
            <div className="checkbox-grid">
              {allAllergenOptions.map((item) => (
                <label key={item} className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={allergens.includes(item)}
                    onChange={() => toggleAllergen(item)}
                  />
                  {item}
                </label>
              ))}
            </div>
          </div>

          <div className="row" style={{ alignItems: "end", marginBottom: "1rem" }}>
            <div>
              <label htmlFor="customAllergen">Add custom allergen</label>
              <input
                id="customAllergen"
                type="text"
                placeholder="e.g. sesame"
                value={customAllergen}
                onChange={(e) => setCustomAllergen(e.target.value)}
              />
            </div>
            <div>
              <button
                type="button"
                className="secondary"
                onClick={addCustomAllergen}
              >
                Add
              </button>
            </div>
          </div>

          <button type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save profile"}
          </button>
        </form>
      </section>

      <section className="card">
        <h2>API tokens</h2>
        <p className="muted">
          Tokens are stored only as hashes and shown once when created.
        </p>
        {issuedToken ? (
          <div className="field">
            <label>Copy your new token now</label>
            <div className="token-box">{issuedToken}</div>
          </div>
        ) : null}
        <form onSubmit={onCreateToken}>
          <div className="row" style={{ alignItems: "end" }}>
            <div className="field">
              <label htmlFor="tokenName">Token name</label>
              <input
                id="tokenName"
                type="text"
                required
                value={newTokenName}
                onChange={(e) => setNewTokenName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="tokenDays">Expires in (days)</label>
              <input
                id="tokenDays"
                type="number"
                min="1"
                max="365"
                required
                value={newTokenDays}
                onChange={(e) => setNewTokenDays(e.target.value)}
              />
            </div>
            <div className="field">
              <button type="submit">Create token</button>
            </div>
          </div>
        </form>

        <div>
          {tokens.length === 0 ? (
            <p className="muted">No API tokens yet.</p>
          ) : (
            tokens.map((tok) => (
              <div key={tok.id} className="token-item">
                <div>
                  <strong>{tok.name}</strong> ({tok.tokenPrefix}…)
                  <div className="muted" style={{ fontSize: "0.85rem" }}>
                    Expires: {new Date(tok.expiresAt).toLocaleString()}
                    {tok.revokedAt ? " · Revoked" : ""}
                  </div>
                </div>
                {!tok.revokedAt ? (
                  <button
                    type="button"
                    className="danger"
                    onClick={() => onRevokeToken(tok.id)}
                  >
                    Revoke
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
