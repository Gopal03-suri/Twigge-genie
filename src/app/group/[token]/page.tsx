"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatReadableError, formatRupeesFromPaise } from "@/lib/chat-display";

type DietOption = "veg" | "jain" | "eggetarian" | "nonveg";

interface GuestMenuDish {
  id: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

interface GuestCartItem {
  dishId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  addedBy: string;
  isMine: boolean;
}

interface GuestViewPayload {
  group: {
    status: "open";
    expiresAt: string;
    requestCount: number;
    maxRequests: number;
    maxItemsPerGuest: number;
  };
  restaurant: {
    id: string;
    name: string;
    cuisine: string;
    openHours: string;
    isOpenNow: boolean;
  } | null;
  menu: GuestMenuDish[];
  items: GuestCartItem[];
  itemCount: number;
  totalPaise: number;
}

export default function GroupOrderGuestPage() {
  const params = useParams<{ token: string }>();
  const token = typeof params.token === "string" ? params.token : "";

  const [view, setView] = useState<GuestViewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyDishId, setBusyDishId] = useState<string | null>(null);

  const [guestName, setGuestName] = useState("");
  const [guestDiet, setGuestDiet] = useState<DietOption>("veg");
  const [guestAllergens, setGuestAllergens] = useState("");

  const loadView = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/group/${encodeURIComponent(token)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setView(null);
        setError(formatReadableError(await res.text()));
        return;
      }
      const data = (await res.json()) as GuestViewPayload;
      setView(data);
      setError(null);
    } catch (err) {
      setError(formatReadableError(err));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadView();
  }, [loadView]);

  async function handleAddDish(dishId: string, quantity = 1) {
    setActionError(null);
    const trimmedName = guestName.trim();
    if (!trimmedName) {
      setActionError("Please enter your name before adding a dish.");
      return;
    }
    const allergens = guestAllergens
      .split(",")
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);

    setBusyDishId(dishId);
    try {
      const res = await fetch(
        `/api/group/${encodeURIComponent(token)}/items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dishId,
            quantity,
            guest: {
              name: trimmedName,
              diet: guestDiet,
              allergens,
            },
          }),
        }
      );
      if (!res.ok) {
        setActionError(formatReadableError(await res.text()));
        return;
      }
      const data = (await res.json()) as GuestViewPayload;
      setView(data);
    } catch (err) {
      setActionError(formatReadableError(err));
    } finally {
      setBusyDishId(null);
    }
  }

  async function handleRemoveDish(dishId: string) {
    setActionError(null);
    setBusyDishId(dishId);
    try {
      const res = await fetch(
        `/api/group/${encodeURIComponent(token)}/items/${encodeURIComponent(dishId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        setActionError(formatReadableError(await res.text()));
        return;
      }
      const data = (await res.json()) as GuestViewPayload;
      setView(data);
    } catch (err) {
      setActionError(formatReadableError(err));
    } finally {
      setBusyDishId(null);
    }
  }

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Group Order</h1>
          <p className="muted">
            Add your dishes to the shared cart. Only the host can preview and place the order.
          </p>
        </div>
        <button
          type="button"
          className="secondary btn-sm"
          onClick={() => void loadView()}
          disabled={loading}
        >
          {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}

      {!error && loading && !view && (
        <p className="muted">Loading group order...</p>
      )}

      {view && (
        <div className="chat-layout">
          <section className="card" style={{ display: "grid", gap: "1rem" }}>
            <div>
              <h2>Your details</h2>
              <p className="muted" style={{ marginTop: "0.2rem" }}>
                Dishes are checked against both your profile and the group order restrictions.
              </p>
              <div
                style={{
                  display: "grid",
                  gap: "0.6rem",
                  gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                  marginTop: "0.6rem",
                }}
              >
                <label style={{ display: "grid", gap: "0.25rem", fontSize: "0.88rem" }}>
                  Name
                  <input
                    type="text"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="Your name"
                    maxLength={50}
                  />
                </label>
                <label style={{ display: "grid", gap: "0.25rem", fontSize: "0.88rem" }}>
                  Diet
                  <select
                    value={guestDiet}
                    onChange={(e) => setGuestDiet(e.target.value as DietOption)}
                  >
                    <option value="veg">Veg</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-veg</option>
                  </select>
                </label>
                <label style={{ display: "grid", gap: "0.25rem", fontSize: "0.88rem" }}>
                  Allergens (comma-separated)
                  <input
                    type="text"
                    value={guestAllergens}
                    onChange={(e) => setGuestAllergens(e.target.value)}
                    placeholder="e.g. peanut, dairy"
                  />
                </label>
              </div>
            </div>

            {actionError && (
              <div className="alert error" role="alert">
                {actionError}
              </div>
            )}

            <div>
              <h2>
                {view.restaurant ? view.restaurant.name : "Menu"}
              </h2>
              {!view.restaurant ? (
                <p className="muted">
                  Waiting for the host to add the first dish from a restaurant.
                </p>
              ) : (
                <>
                  <p className="muted" style={{ marginTop: "0.2rem" }}>
                    {view.restaurant.cuisine} · {view.restaurant.openHours}
                    {!view.restaurant.isOpenNow ? " · Closed" : ""}
                  </p>
                  <ul
                    style={{
                      listStyle: "none",
                      padding: 0,
                      margin: "0.75rem 0 0",
                      display: "grid",
                      gap: "0.5rem",
                    }}
                  >
                    {view.menu.map((dish) => (
                      <li
                        key={dish.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "0.75rem",
                          padding: "0.6rem 0.75rem",
                          border: "1px solid var(--border)",
                          borderRadius: "8px",
                        }}
                      >
                        <div>
                          <strong>{dish.name}</strong>
                          <div className="muted" style={{ fontSize: "0.82rem" }}>
                            {dish.vegType}
                            {dish.jainFriendly ? " · jain" : ""}
                            {dish.allergens.length > 0
                              ? ` · allergens: ${dish.allergens.join(", ")}`
                              : ""}
                            {" · "}
                            {formatRupeesFromPaise(dish.pricePaise)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={
                            busyDishId === dish.id || !view.restaurant?.isOpenNow
                          }
                          onClick={() => void handleAddDish(dish.id, 1)}
                        >
                          {busyDishId === dish.id ? "..." : "Add"}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </section>

          <aside className="card cart-panel" aria-label="Shared cart">
            <div className="cart-header">
              <h2>Shared cart</h2>
              <span className="muted" style={{ fontSize: "0.8rem" }}>
                Expires {new Date(view.group.expiresAt).toLocaleTimeString()}
              </span>
            </div>

            {view.items.length === 0 ? (
              <p className="muted">No items in the shared cart yet.</p>
            ) : (
              <>
                <ul className="cart-items">
                  {view.items.map((item) => (
                    <li
                      key={item.dishId}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "0.5rem",
                      }}
                    >
                      <div>
                        <div>
                          {item.quantity} × {item.name}
                        </div>
                        <div className="muted" style={{ fontSize: "0.78rem" }}>
                          Added by {item.addedBy}
                          {item.isMine ? " (you)" : ""}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                        <span>{formatRupeesFromPaise(item.lineTotalPaise)}</span>
                        {item.isMine && (
                          <button
                            type="button"
                            className="secondary btn-sm"
                            disabled={busyDishId === item.dishId}
                            onClick={() => void handleRemoveDish(item.dishId)}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>

                <div className="cart-totals">
                  <div className="cart-total-row">
                    <strong>Total</strong>
                    <strong>{formatRupeesFromPaise(view.totalPaise)}</strong>
                  </div>
                  <div className="cart-total-row muted">
                    <span>Items</span>
                    <span>{view.itemCount}</span>
                  </div>
                </div>
              </>
            )}

            <p className="muted" style={{ fontSize: "0.78rem", marginTop: "0.5rem" }}>
              Max {view.group.maxItemsPerGuest} items per guest. You can remove only your own items.
            </p>
          </aside>
        </div>
      )}
    </main>
  );
}
