import { z } from "zod";

/**
 * The Wisdom map: shared types, validation and AMap share-link parsing. Safe to import on the client.
 * All coordinates are GCJ-02 (the AMap datum; see src/lib/geo.ts).
 */

export type PlaceNoteView = {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
  thumbs: number;
  thumbedByMe: boolean;
};

export type PlaceView = {
  id: string;
  name: string;
  nameZh: string | null;
  address: string | null;
  lat: number;
  lng: number;
  amapId: string | null;
  categoryId: string;
  createdById: string;
  createdAt: string;
  /** Best first (most thumbs, then newest). */
  notes: PlaceNoteView[];
  /** Lower-cased text the search box matches against: names, pinyin, address, category, every note, every author. */
  haystack: string;
};

export type CategoryView = { id: string; name: string; emoji: string | null; color: string };

/** A place found from a link, a search or "I'm here", before it's saved. */
export type PlaceDraft = {
  name: string;
  nameZh?: string | null;
  address?: string | null;
  lat: number;
  lng: number;
  amapId?: string | null;
  /** Name of a category this looks like ("Food"), when the source said what kind of place it is. */
  categoryHint?: string | null;
  /** Dropped by hand on the map: offer the named places around the pin. */
  fromPin?: boolean;
};

export const DEFAULT_CATEGORY_ID = "cat_other";

/** Colors handed out to new categories, in turn. Saturated so pins read on the light street map. */
export const CATEGORY_COLORS = ["#c2410c", "#7c3aed", "#0369a1", "#be185d", "#15803d", "#a16207", "#0f766e", "#b91c1c", "#4338ca", "#52525b"];

export const categoryKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

const latLng = {
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
};

export const newCategorySchema = z.object({
  name: z.string().trim().min(2, "Give the category a name").max(32, "Keep the category name short"),
  emoji: z.string().trim().max(8).optional().nullable(),
});

export const noteBodySchema = z.string().trim().min(5, "Say a bit more about why it's great").max(2000);

export const createPlaceSchema = z
  .object({
    name: z.string().trim().min(2, "Give the place a name").max(140),
    nameZh: z.string().trim().max(140).optional().nullable(),
    address: z.string().trim().max(300).optional().nullable(),
    amapId: z.string().trim().regex(/^[A-Za-z0-9]{6,20}$/).optional().nullable(),
    categoryId: z.string().optional().nullable(),
    newCategory: newCategorySchema.optional().nullable(),
    note: noteBodySchema,
    ...latLng,
  })
  .refine((d) => Boolean(d.categoryId) !== Boolean(d.newCategory), { message: "Pick a category", path: ["categoryId"] });

export type CreatePlaceInput = z.infer<typeof createPlaceSchema>;

/** What the phone sends back to the computer during "Add from your phone". */
export const handoffPayloadSchema = z.object({
  name: z.string().trim().min(1).max(140),
  nameZh: z.string().trim().max(140).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  amapId: z.string().trim().max(20).optional().nullable(),
  categoryHint: z.string().trim().max(40).optional().nullable(),
  ...latLng,
});

// ---------------------------------------------------------------------------------------------------------
// AMap share links
// ---------------------------------------------------------------------------------------------------------

/** Hosts we follow redirects through and read places from. Anything else is ignored. */
export const AMAP_HOSTS = /(^|\.)amap\.com$|(^|\.)autonavi\.com$/;

/** The first AMap URL in pasted text, e.g. AMap's share text "Guiheyuan … https://surl.amap.com/zrZVzM15djx". */
export function findAmapUrl(text: string): URL | null {
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>，。）)]+/gi)) {
    try {
      const url = new URL(m[0]);
      if (AMAP_HOSTS.test(url.hostname)) return url;
    } catch {
      // not a URL after all
    }
  }
  return null;
}

/**
 * Read a place straight out of an AMap URL, without calling AMap. Handles the forms the app and website use:
 *  - www.amap.com/?p=<poiId>,<lat>,<lng>,<name>,<address>   (where surl.amap.com share links redirect to)
 *  - uri.amap.com/marker?position=<lng>,<lat>&name=<name>
 *  - www.amap.com/place/<poiId>                             (id only: needs the AMap API for coordinates)
 * Returns null when the URL holds nothing usable.
 */
export function parseAmapUrl(url: URL): { draft: PlaceDraft | null; amapId: string | null } {
  const q = url.searchParams;
  const p = q.get("p");
  if (p) {
    const [id, lat, lng, name, ...address] = p.split(",");
    const la = Number(lat);
    const ln = Number(lng);
    const amapId = /^[A-Za-z0-9]{6,20}$/.test(id ?? "") ? id : null;
    if (Number.isFinite(la) && Number.isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180 && name) {
      return { draft: { name: name.trim(), address: address.join(",").trim() || null, lat: la, lng: ln, amapId }, amapId };
    }
    if (amapId) return { draft: null, amapId };
  }
  const position = q.get("position");
  if (position) {
    const [lng, lat] = position.split(",").map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { draft: { name: (q.get("name") ?? "").trim(), address: q.get("address"), lat, lng, amapId: null }, amapId: null };
    }
  }
  const poi = url.pathname.match(/\/(?:place|detail)\/([A-Za-z0-9]{6,20})/)?.[1] ?? q.get("poiid") ?? q.get("id");
  if (poi && /^[A-Za-z0-9]{6,20}$/.test(poi)) return { draft: null, amapId: poi };
  // share_bizParams carries the POI id even on links whose ?p= got lost.
  const biz = q.get("commonBizInfo") ?? "";
  const fromBiz = decodeURIComponent(decodeURIComponent(biz)).match(/"poiid"\s*:\s*"([A-Za-z0-9]{6,20})"/)?.[1];
  return { draft: null, amapId: fromBiz ?? null };
}

/**
 * Guess a category from AMap's share text ("¥78/person·Creative Dishes") or a POI type ("餐饮服务;咖啡厅").
 * Returns a starter category name, matched against existing categories by the caller.
 */
export function guessCategory(text: string): string | null {
  const s = text.toLowerCase();
  if (/咖啡|coffee|café|cafe|starbucks|luckin|瑞幸|茶饮|奶茶|bubble tea|milk tea/.test(s)) return "Coffee";
  if (/酒吧|\bbar\b|\bpub\b|nightclub|\bktv\b|夜店|livehouse|清吧/.test(s)) return "Nightlife";
  if (/餐饮|餐厅|美食|火锅|烧烤|小吃|\/person|\/人|restaurant|dishes|cuisine|noodle|hotpot|bbq|bistro|taco|pizza|burger/.test(s)) return "Food";
  if (/公园|风景|景区|湿地|\bpark\b|\blake\b|\bgarden|scenic|wetland/.test(s)) return "Nature";
  if (/购物|商场|超市|\bmall\b|supermarket|shopping/.test(s)) return "Shopping";
  if (/图书馆|书店|library|bookstore|自习/.test(s)) return "Study spots";
  if (/火车站|高铁|机场|railway|airport|hotel|酒店|宾馆/.test(s)) return "Travel";
  if (/体育|健身|游泳|球馆|\bgym\b|sport|cinema|电影|bowling|保龄|攀岩|climbing|escape room|密室|剧本杀|游乐|arcade/.test(s)) return "Activities";
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------------------

/** Lower-case, accents off, full-width to half-width, collapsed spaces. Applied to both the haystack and the query. */
export function normalizeSearch(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Score a place against a query, or return 0 when it doesn't match. Every word of the query has to appear
 * somewhere (names, pinyin, address, category, notes, authors); words in the name count for more, and
 * well-liked places rank higher among equal matches.
 */
export function scorePlace(place: PlaceView, categoryName: string, query: string): number {
  const words = normalizeSearch(query).split(" ").filter(Boolean);
  if (!words.length) return 0;
  const name = normalizeSearch(`${place.name} ${place.nameZh ?? ""}`);
  const hay = place.haystack;
  const squashed = hay.replace(/ /g, "");
  let score = 0;
  for (const w of words) {
    if (name.startsWith(w) || name.includes(` ${w}`)) score += 10;
    else if (name.includes(w)) score += 6;
    else if (normalizeSearch(categoryName).includes(w)) score += 4;
    else if (hay.includes(w) || squashed.includes(w)) score += 2;
    else if (w.length >= 5 && fuzzyIncludes(hay, w)) score += 1;
    else return 0;
  }
  const thumbs = place.notes.reduce((n, x) => n + x.thumbs, 0);
  return score + Math.min(thumbs, 20) / 10 + Math.min(place.notes.length, 10) / 10;
}

/** One typo allowed: some word in the haystack is within edit distance 1 of `w`. */
function fuzzyIncludes(hay: string, w: string): boolean {
  for (const word of hay.split(" ")) {
    if (Math.abs(word.length - w.length) > 1) continue;
    if (editDistanceAtMostOne(word, w)) return true;
  }
  return false;
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// ---------------------------------------------------------------------------------------------------------
// Widgets
// ---------------------------------------------------------------------------------------------------------

/** The categories the 20261204090000_wisdom_places migration creates, in the order widget settings list them. */
export const STARTER_CATEGORY_IDS = ["cat_food", "cat_coffee", "cat_nightlife", "cat_activities", "cat_shopping", "cat_study", "cat_nature", "cat_travel", "cat_other"] as const;

/** Widget settings saved before the map stored the old category names (FOOD, STUDY…). */
const LEGACY_CATEGORY_IDS: Record<string, string> = {
  FOOD: "cat_food",
  NIGHTLIFE: "cat_nightlife",
  ACTIVITIES: "cat_activities",
  TRAVEL: "cat_travel",
  STUDY: "cat_study",
  BEAUTY_NATURE: "cat_nature",
  OTHER: "cat_other",
};

/** The category a Wisdom widget is set to, reading old settings too. */
export function widgetCategoryId(config: unknown): string {
  const v = typeof config === "string" && config ? config : "cat_food";
  return LEGACY_CATEGORY_IDS[v] ?? v;
}

// ---------------------------------------------------------------------------------------------------------
// Map colors
// ---------------------------------------------------------------------------------------------------------

/** Pin colors for the starter categories, picked to read apart from each other and from the map's blue water and green parks. */
const STARTER_COLORS: Record<string, string> = {
  cat_food: "#e11d48",
  cat_coffee: "#92400e",
  cat_nightlife: "#7c3aed",
  cat_activities: "#2563eb",
  cat_shopping: "#db2777",
  cat_study: "#d97706",
  cat_nature: "#16a34a",
  cat_travel: "#0891b2",
  cat_other: "#475569",
};

/** Handed to categories people add, in the order they were added. */
const EXTRA_COLORS = ["#ea580c", "#4338ca", "#0d9488", "#be123c", "#65a30d", "#a21caf", "#0369a1", "#854d0e", "#c026d3", "#1e293b"];

/**
 * Give every category its own pin color. Starter categories keep fixed colors; added ones take the next unused
 * extra color in the order they were created (the list comes oldest first), so colors stay put as categories grow.
 */
export function withMapColors(categories: CategoryView[]): CategoryView[] {
  let next = 0;
  return categories.map((c) => ({ ...c, color: STARTER_COLORS[c.id] ?? EXTRA_COLORS[next++ % EXTRA_COLORS.length] }));
}
