/**
 * Delivery ETA calculation.
 *
 * The dataset README specifies:
 *   Delivery ETA = prep_minutes + travel time from the restaurant's lat/lng to the user's address.
 *
 * No speed formula is defined in the README, so travel time uses Haversine
 * great-circle distance at a documented average urban delivery speed of 25 km/h
 * (~2.4 minutes per km), rounded up to the nearest whole minute.
 */

export const EARTH_RADIUS_KM = 6371;
export const DEFAULT_DELIVERY_SPEED_KMH = 25;

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface EtaBreakdown {
  distanceKm: number;
  travelMinutes: number;
  prepMinutes: number;
  etaMinutes: number;
}

export function isValidCoordinates(
  coords: { lat: number | null | undefined; lng: number | null | undefined } | null | undefined
): coords is Coordinates {
  if (!coords) return false;
  const { lat, lng } = coords;
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return EARTH_RADIUS_KM * c;
}

export function estimateTravelMinutes(
  distanceKm: number,
  speedKmh: number = DEFAULT_DELIVERY_SPEED_KMH
): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError("distanceKm must be a finite non-negative number");
  }
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new RangeError("speedKmh must be a finite positive number");
  }
  if (distanceKm === 0) {
    return 0;
  }
  return Math.ceil((distanceKm / speedKmh) * 60);
}

export function estimateEtaBreakdown(input: {
  prepMinutes: number;
  from: { lat: number | null | undefined; lng: number | null | undefined } | null | undefined;
  to: { lat: number | null | undefined; lng: number | null | undefined } | null | undefined;
  speedKmh?: number;
}): EtaBreakdown | null {
  const { prepMinutes, from, to, speedKmh = DEFAULT_DELIVERY_SPEED_KMH } = input;
  if (!Number.isFinite(prepMinutes) || prepMinutes < 0) {
    return null;
  }
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    return null;
  }
  if (!isValidCoordinates(from) || !isValidCoordinates(to)) {
    return null;
  }

  const rawDistanceKm = haversineDistanceKm(from, to);
  const travelMinutes = estimateTravelMinutes(rawDistanceKm, speedKmh);
  const distanceKm = Math.round(rawDistanceKm * 100) / 100;
  const roundedPrep = Math.ceil(prepMinutes);

  return {
    distanceKm,
    travelMinutes,
    prepMinutes: roundedPrep,
    etaMinutes: roundedPrep + travelMinutes,
  };
}

export function estimateEtaMinutes(input: {
  prepMinutes: number;
  from: { lat: number | null | undefined; lng: number | null | undefined } | null | undefined;
  to: { lat: number | null | undefined; lng: number | null | undefined } | null | undefined;
  speedKmh?: number;
}): number | null {
  return estimateEtaBreakdown(input)?.etaMinutes ?? null;
}
