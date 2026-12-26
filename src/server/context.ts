import { getAuthService, type AuthService } from "./auth";
import { isValidCoordinates } from "./eta";
import { IST_TIMEZONE, getKolkataMinutesOfDay } from "./opening";
import {
  getSearchService,
  type SearchDishResult,
  type SearchDishesResponse,
} from "./search";

export type MealSlot =
  | "breakfast"
  | "lunch"
  | "snack"
  | "dinner"
  | "late night";

export interface WeatherReading {
  temperatureC: number;
  rainMm: number;
}

export interface SuggestionHints {
  mealSlot: MealSlot;
  hints: string[];
  slotKeywords: string[];
  weatherKeywords: string[];
  weather: WeatherReading | null;
}

export interface SuggestionsResponse {
  mealSlot: MealSlot;
  hints: string[];
  weather: WeatherReading | null;
  suggestions: SearchDishResult[];
  totalCandidates: number;
  checkedAt: string;
  timezone: typeof IST_TIMEZONE;
}

export const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000;
const WEATHER_TIMEOUT_MS = 3000;
const COLD_THRESHOLD_C = 18;
const HOT_THRESHOLD_C = 32;
const SUGGESTION_POOL_LIMIT = 50;
const DEFAULT_SUGGESTION_LIMIT = 5;
const MAX_SUGGESTION_LIMIT = 10;

const SLOT_KEYWORDS: Record<MealSlot, string[]> = {
  breakfast: [
    "dosa",
    "idli",
    "poha",
    "upma",
    "paratha",
    "uttapam",
    "chai",
    "coffee",
    "sandwich",
    "omelette",
    "vada",
  ],
  lunch: [
    "thali",
    "biryani",
    "rice",
    "dal",
    "roti",
    "pulao",
    "rajma",
    "chole",
    "curry",
    "paneer",
    "bowl",
  ],
  snack: [
    "chaat",
    "samosa",
    "pakora",
    "dabeli",
    "bhel",
    "momos",
    "fries",
    "tikka",
    "roll",
    "puff",
    "vada",
  ],
  dinner: [
    "biryani",
    "naan",
    "kulcha",
    "korma",
    "tandoori",
    "butter",
    "masala",
    "pasta",
    "noodles",
    "curry",
    "dal",
  ],
  "late night": [
    "roll",
    "burger",
    "pizza",
    "fries",
    "brownie",
    "ice cream",
    "gulab jamun",
    "rasmalai",
    "noodles",
    "momos",
    "sandwich",
  ],
};

const HOT_FOOD_KEYWORDS = [
  "soup",
  "hot",
  "chai",
  "coffee",
  "pakora",
  "noodles",
  "rasam",
  "sambar",
  "masala",
  "curry",
];

const COLD_LIGHT_KEYWORDS = [
  "cold",
  "lassi",
  "shake",
  "juice",
  "ice",
  "raita",
  "salad",
  "curd",
  "lemon",
  "chaat",
  "poha",
  "upma",
  "falooda",
  "smoothie",
];

/**
 * Returns the meal slot for the given instant in Asia/Kolkata:
 * - breakfast:  06:00–10:59
 * - lunch:      11:00–15:59
 * - snack:      16:00–18:59
 * - dinner:     19:00–22:59
 * - late night: 23:00–05:59
 */
export function getMealSlot(clock: Date = new Date()): MealSlot {
  const minutes = getKolkataMinutesOfDay(clock);
  if (minutes === null) {
    throw new Error("Invalid clock date");
  }
  if (minutes >= 6 * 60 && minutes < 11 * 60) return "breakfast";
  if (minutes >= 11 * 60 && minutes < 16 * 60) return "lunch";
  if (minutes >= 16 * 60 && minutes < 19 * 60) return "snack";
  if (minutes >= 19 * 60 && minutes < 23 * 60) return "dinner";
  return "late night";
}

interface WeatherCacheEntry {
  reading: WeatherReading;
  expiresAtMs: number;
}

export interface WeatherFetcherOptions {
  fetchFn?: typeof fetch;
  nowFn?: () => Date;
  cacheTtlMs?: number;
}

export function createWeatherFetcher(options: WeatherFetcherOptions = {}) {
  const fetchFn = options.fetchFn ?? fetch;
  const nowFn = options.nowFn ?? (() => new Date());
  const cacheTtlMs = options.cacheTtlMs ?? WEATHER_CACHE_TTL_MS;
  const cache = new Map<string, WeatherCacheEntry>();

  return {
    async getWeather(
      lat: number,
      lng: number
    ): Promise<WeatherReading | null> {
      if (!isValidCoordinates({ lat, lng })) {
        return null;
      }
      const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
      const nowMs = nowFn().getTime();
      const cached = cache.get(key);
      if (cached && cached.expiresAtMs > nowMs) {
        return cached.reading;
      }

      const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
        String(lat)
      )}&longitude=${encodeURIComponent(
        String(lng)
      )}&current=temperature_2m,rain`;

      try {
        const res = await fetchFn(url, {
          signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          current?: {
            temperature_2m?: unknown;
            rain?: unknown;
          };
        };
        const temperatureC = data?.current?.temperature_2m;
        const rainMm = data?.current?.rain;
        if (
          typeof temperatureC !== "number" ||
          !Number.isFinite(temperatureC) ||
          typeof rainMm !== "number" ||
          !Number.isFinite(rainMm)
        ) {
          return null;
        }
        const reading: WeatherReading = {
          temperatureC,
          rainMm: Math.max(0, rainMm),
        };
        cache.set(key, { reading, expiresAtMs: nowMs + cacheTtlMs });
        return reading;
      } catch {
        // Silently skip weather if Open-Meteo is unreachable or malformed.
        return null;
      }
    },

    clearCache(): void {
      cache.clear();
    },
  };
}

/**
 * Maps meal slot and optional weather into soft search hints (never hard rules).
 */
export function buildSuggestionHints(
  mealSlot: MealSlot,
  weather: WeatherReading | null
): SuggestionHints {
  const hints: string[] = [mealSlot];
  const weatherKeywords: string[] = [];

  if (weather) {
    const isRainOrCold =
      weather.rainMm > 0 || weather.temperatureC <= COLD_THRESHOLD_C;
    const isHot = weather.temperatureC >= HOT_THRESHOLD_C;

    if (isRainOrCold) {
      hints.push("hot food", "soup");
      weatherKeywords.push(...HOT_FOOD_KEYWORDS);
    } else if (isHot) {
      hints.push("cold drinks", "light food");
      weatherKeywords.push(...COLD_LIGHT_KEYWORDS);
    }
  }

  return {
    mealSlot,
    hints,
    slotKeywords: SLOT_KEYWORDS[mealSlot],
    weatherKeywords,
    weather,
  };
}

function countKeywordMatches(name: string, keywords: string[]): number {
  const lowered = name.toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    if (lowered.includes(kw)) score += 1;
  }
  return score;
}

/**
 * Soft-ranks already-validated (safe, open, in-budget) search results using
 * meal-slot and weather hints. Never removes dishes when hints do not match.
 */
export function rankBySuggestionHints(
  candidates: SearchDishResult[],
  hints: SuggestionHints
): SearchDishResult[] {
  return candidates
    .map((item, index) => {
      const slotScore = countKeywordMatches(
        item.dish.name,
        hints.slotKeywords
      );
      const weatherScore = countKeywordMatches(
        item.dish.name,
        hints.weatherKeywords
      );
      return {
        item,
        index,
        score:
          (weatherScore > 0 ? 10 + weatherScore * 2 : 0) +
          Math.min(slotScore, 2) * 2 +
          slotScore * 0.1,
      };
    })
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

export interface ContextServiceDependencies {
  authService?: Pick<AuthService, "getProfile">;
  searchService?: {
    searchDishes(
      userId: string,
      rawInput: unknown
    ): Promise<SearchDishesResponse>;
  };
  weatherFetcher?: ReturnType<typeof createWeatherFetcher>;
  nowFn?: () => Date;
}

export function createContextService(deps: ContextServiceDependencies = {}) {
  const authService = deps.authService ?? getAuthService();
  const searchService = deps.searchService ?? getSearchService();
  const nowFn = deps.nowFn ?? (() => new Date());
  const weatherFetcher =
    deps.weatherFetcher ?? createWeatherFetcher({ nowFn });

  return {
    async getSuggestions(
      userId: string,
      options: { limit?: number } = {}
    ): Promise<SuggestionsResponse> {
      const limit = Math.min(
        MAX_SUGGESTION_LIMIT,
        Math.max(1, Math.floor(options.limit ?? DEFAULT_SUGGESTION_LIMIT))
      );
      const profile = await authService.getProfile(userId);
      const now = nowFn();
      const mealSlot = getMealSlot(now);

      const weather =
        profile.lat !== null && profile.lng !== null
          ? await weatherFetcher.getWeather(profile.lat, profile.lng)
          : null;

      const hintInfo = buildSuggestionHints(mealSlot, weather);

      // Run a normal search with the user's profile budget, safety, and open-hours checks.
      const searchResult = await searchService.searchDishes(userId, {
        limit: SUGGESTION_POOL_LIMIT,
        ...(profile.budgetPaise !== null
          ? { maxPricePaise: profile.budgetPaise }
          : {}),
      });

      const ranked = rankBySuggestionHints(searchResult.results, hintInfo);

      return {
        mealSlot,
        hints: hintInfo.hints,
        weather,
        suggestions: ranked.slice(0, limit),
        totalCandidates: searchResult.total,
        checkedAt: searchResult.checkedAt,
        timezone: IST_TIMEZONE,
      };
    },
  };
}

export type ContextService = ReturnType<typeof createContextService>;

let defaultContextService: ContextService | undefined;

export function getContextService(): ContextService {
  if (!defaultContextService) {
    defaultContextService = createContextService();
  }
  return defaultContextService;
}
