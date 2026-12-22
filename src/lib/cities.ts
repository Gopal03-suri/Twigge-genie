export interface CityDefaultLocation {
  city: string;
  lat: number;
  lng: number;
  addressLabel: string;
}

// Computed from mean restaurant coordinates in the v1 dataset.
export const CITY_DEFAULTS: Record<string, CityDefaultLocation> = {
  bengaluru: {
    city: "Bengaluru",
    lat: 12.96801,
    lng: 77.5871,
    addressLabel: "Bengaluru City Centre",
  },
  mumbai: {
    city: "Mumbai",
    lat: 19.05897,
    lng: 72.87822,
    addressLabel: "Mumbai City Centre",
  },
  delhi: {
    city: "Delhi",
    lat: 28.62248,
    lng: 77.21457,
    addressLabel: "Delhi City Centre",
  },
  hyderabad: {
    city: "Hyderabad",
    lat: 17.38923,
    lng: 78.48036,
    addressLabel: "Hyderabad City Centre",
  },
  pune: {
    city: "Pune",
    lat: 18.51159,
    lng: 73.87447,
    addressLabel: "Pune City Centre",
  },
  chennai: {
    city: "Chennai",
    lat: 13.06893,
    lng: 80.27467,
    addressLabel: "Chennai City Centre",
  },
};

export const SUPPORTED_CITIES = Object.values(CITY_DEFAULTS).map((c) => c.city);

export function getCityDefaultLocation(
  city: string
): CityDefaultLocation | null {
  const key = city.trim().toLowerCase();
  return CITY_DEFAULTS[key] ?? null;
}
