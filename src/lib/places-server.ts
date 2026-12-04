import { prisma } from "@/lib/prisma";
import { distanceKm, gcj02ToWgs84, wgs84ToGcj02, type LatLng } from "@/lib/geo";
import { hasHan, romanize } from "@/lib/romanize";
import {
  AMAP_HOSTS,
  CATEGORY_COLORS,
  categoryKey,
  findAmapUrl,
  guessCategory,
  normalizeSearch,
  parseAmapUrl,
  type CategoryView,
  type PlaceDraft,
  type PlaceView,
} from "@/lib/places";

// ---------------------------------------------------------------------------------------------------------
// Reading the map
// ---------------------------------------------------------------------------------------------------------

const name = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();

/** Every category and every place with its notes, shaped for the map page. */
export async function loadMap(viewerId: string | null): Promise<{ categories: CategoryView[]; places: PlaceView[] }> {
  const [categories, places] = await Promise.all([
    prisma.placeCategory.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, emoji: true, color: true } }),
    prisma.place.findMany({
      orderBy: { createdAt: "desc" },
      take: 3000,
      include: {
        category: { select: { name: true } },
        notes: {
          include: {
            author: { select: { firstName: true, lastName: true } },
            votes: { select: { userId: true } },
          },
        },
      },
    }),
  ]);
  return {
    categories,
    places: places.map((p) => {
      const notes = p.notes
        .map((n) => ({
          id: n.id,
          authorId: n.authorId,
          authorName: name(n.author),
          body: n.body,
          createdAt: n.createdAt.toISOString(),
          thumbs: n.votes.length,
          thumbedByMe: viewerId ? n.votes.some((v) => v.userId === viewerId) : false,
        }))
        .sort((a, b) => b.thumbs - a.thumbs || b.createdAt.localeCompare(a.createdAt));
      return {
        id: p.id,
        name: p.name,
        nameZh: p.nameZh,
        address: p.address,
        lat: p.lat,
        lng: p.lng,
        amapId: p.amapId,
        categoryId: p.categoryId,
        createdById: p.createdById,
        createdAt: p.createdAt.toISOString(),
        notes,
        haystack: haystack(p.name, p.nameZh, p.address, p.category.name, notes),
      };
    }),
  };
}

/** Everything the search box should find a place by, including pinyin for its Chinese name and address. */
function haystack(placeName: string, nameZh: string | null, address: string | null, category: string, notes: { body: string; authorName: string }[]) {
  const parts = [placeName, nameZh ?? "", address ?? "", category];
  for (const s of [placeName, nameZh, address]) if (s && hasHan(s)) parts.push(romanize(s));
  for (const n of notes) parts.push(n.body, n.authorName);
  return normalizeSearch(parts.join(" "));
}

// ---------------------------------------------------------------------------------------------------------
// Categories and duplicates
// ---------------------------------------------------------------------------------------------------------

/** The id of the chosen category, creating it (or reusing one with the same name) for a new one. */
export async function resolveCategory(
  input: { categoryId?: string | null; newCategory?: { name: string; emoji?: string | null } | null },
  userId: string,
): Promise<string | null> {
  if (input.categoryId) {
    const found = await prisma.placeCategory.findUnique({ where: { id: input.categoryId }, select: { id: true } });
    return found?.id ?? null;
  }
  if (!input.newCategory) return null;
  const key = categoryKey(input.newCategory.name);
  const existing = await prisma.placeCategory.findUnique({ where: { key }, select: { id: true } });
  if (existing) return existing.id;
  const count = await prisma.placeCategory.count();
  const created = await prisma.placeCategory.upsert({
    where: { key },
    update: {},
    create: {
      key,
      name: input.newCategory.name.trim().replace(/\s+/g, " "),
      emoji: input.newCategory.emoji?.trim() || null,
      color: CATEGORY_COLORS[count % CATEGORY_COLORS.length],
      createdById: userId,
    },
    select: { id: true },
  });
  return created.id;
}

/** A place already on the map that is the same as `d`: same AMap id, or a similar name within ~60 m. */
export async function findExistingPlace(d: { name: string; nameZh?: string | null; lat: number; lng: number; amapId?: string | null }) {
  if (d.amapId) {
    const byId = await prisma.place.findUnique({ where: { amapId: d.amapId }, select: { id: true, name: true } });
    if (byId) return byId;
  }
  const box = 0.001; // ~100 m
  const near = await prisma.place.findMany({
    where: { lat: { gte: d.lat - box, lte: d.lat + box }, lng: { gte: d.lng - box, lte: d.lng + box } },
    select: { id: true, name: true, nameZh: true, lat: true, lng: true },
  });
  const mine = [d.name, d.nameZh].filter(Boolean).map((s) => normalizeSearch(s!));
  return (
    near.find((p) => {
      if (distanceKm(p, d) > 0.06) return false;
      const theirs = [p.name, p.nameZh].filter(Boolean).map((s) => normalizeSearch(s!));
      return mine.some((a) => theirs.some((b) => a === b || (a.length >= 4 && b.includes(a)) || (b.length >= 4 && a.includes(b))));
    }) ?? null
  );
}

// ---------------------------------------------------------------------------------------------------------
// AMap: share links and "I'm here"
// ---------------------------------------------------------------------------------------------------------

/**
 * Turn pasted AMap share text into a place. AMap's share text is the place's name, a line or two of details
 * and a short link (https://surl.amap.com/…). The short link redirects to www.amap.com/?p=<id>,<lat>,<lng>,<name>,<address>,
 * so the place is read from the redirect without needing an API key. With AMAP_KEY set, AMap's place details
 * add the Chinese name and the kind of place.
 */
export async function resolveAmapText(text: string): Promise<{ draft: PlaceDraft | null; error?: string }> {
  const start = findAmapUrl(text);
  if (!start) return { draft: null, error: "That doesn't look like an AMap link. In AMap, tap Share, then Copy link." };

  let url: URL | null = start;
  let draft: PlaceDraft | null = null;
  let amapId: string | null = null;
  for (let hop = 0; url && hop < 5; hop++) {
    const parsed = parseAmapUrl(url);
    amapId = parsed.amapId ?? amapId;
    if (parsed.draft) {
      draft = parsed.draft;
      break;
    }
    url = await nextHop(url);
  }

  const key = process.env.AMAP_KEY;
  const id = draft?.amapId ?? amapId;
  const detail = key && id ? await amapDetail(id, key).catch((e) => (console.error("[places] AMap detail failed:", e), null)) : null;
  if (!draft && detail) draft = detail;
  if (!draft) {
    return {
      draft: null,
      error: key
        ? "Couldn't read a place from that link. Try copying it again from AMap."
        : "That link doesn't include the place's location. In AMap, open the place and use Share → Copy link.",
    };
  }
  if (detail) {
    if (hasHan(detail.name) && detail.name !== draft.name) draft.nameZh = detail.name;
    draft.categoryHint = detail.categoryHint ?? null;
  }
  // The share text's own words ("¥78/person·Creative Dishes") say what kind of place it is.
  draft.categoryHint ??= guessCategory(`${draft.name} ${draft.nameZh ?? ""} ${text.replace(/https?:\/\/\S+/g, "")}`);
  draft.amapId ??= id;
  return { draft };
}

/** Follow one redirect, but only between AMap hosts. */
async function nextHop(url: URL): Promise<URL | null> {
  if (!AMAP_HOSTS.test(url.hostname)) return null;
  const res = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(6000),
    headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
  }).catch(() => null);
  const location = res?.headers.get("location");
  if (!location) return null;
  try {
    const next = new URL(location, url);
    return AMAP_HOSTS.test(next.hostname) ? next : null;
  } catch {
    return null;
  }
}

type AmapPoi = { id: string; name: string; type?: string; address?: string | string[]; cityname?: string; adname?: string; location?: string; distance?: string };

function poiToDraft(p: AmapPoi): PlaceDraft | null {
  const [lng, lat] = (p.location ?? "").split(",").map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const street = Array.isArray(p.address) ? "" : (p.address ?? "");
  const address = [p.cityname, p.adname, street].filter(Boolean).join(" ");
  return {
    name: p.name,
    nameZh: hasHan(p.name) ? p.name : null,
    address: address ? (hasHan(address) ? `${address} (${romanize(address)})` : address) : null,
    lat,
    lng,
    amapId: p.id,
    categoryHint: guessCategory(`${p.type ?? ""} ${p.name}`),
  };
}

async function amapDetail(id: string, key: string): Promise<PlaceDraft | null> {
  const url = new URL("https://restapi.amap.com/v3/place/detail");
  url.search = new URLSearchParams({ key, id }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  const data = (await res.json()) as { status: string; info?: string; pois?: AmapPoi[] };
  if (data.status !== "1") throw new Error(`AMap ${data.info ?? "error"}`);
  const poi = data.pois?.[0];
  return poi ? poiToDraft(poi) : null;
}

/**
 * Places around a point, nearest first: places already on DKU Life, then AMap's points of interest (with
 * AMAP_KEY) or OpenStreetMap's nearest address (without). The point is a phone's GPS position (WGS-84) or a
 * pin dropped on the map (`datum` "gcj", already GCJ-02). Results are GCJ-02.
 */
export async function placesNear(
  point: LatLng,
  datum: "wgs" | "gcj" = "wgs",
): Promise<{ onMap: { id: string; name: string; m: number }[]; suggestions: (PlaceDraft & { m: number })[] }> {
  const here = datum === "gcj" ? point : wgs84ToGcj02(point);
  const gps = datum === "gcj" ? gcj02ToWgs84(point) : point;
  const box = 0.004; // ~400 m
  const [mapped, found] = await Promise.all([
    prisma.place.findMany({
      where: { lat: { gte: here.lat - box, lte: here.lat + box }, lng: { gte: here.lng - box, lte: here.lng + box } },
      select: { id: true, name: true, lat: true, lng: true },
    }),
    process.env.AMAP_KEY
      ? amapAround(here, process.env.AMAP_KEY).catch((e) => (console.error("[places] AMap around failed:", e), [] as PlaceDraft[]))
      : osmReverse(gps).catch((e) => (console.error("[places] Nominatim reverse failed:", e), [] as PlaceDraft[])),
  ]);
  const m = (p: LatLng) => Math.round(distanceKm(p, here) * 1000);
  return {
    onMap: mapped.map((p) => ({ id: p.id, name: p.name, m: m(p) })).filter((p) => p.m <= 250).sort((a, b) => a.m - b.m).slice(0, 3),
    suggestions: found.map((d) => ({ ...d, m: m(d) })).sort((a, b) => a.m - b.m).slice(0, 8),
  };
}

async function amapAround(here: LatLng, key: string): Promise<PlaceDraft[]> {
  const url = new URL("https://restapi.amap.com/v3/place/around");
  url.search = new URLSearchParams({
    key,
    location: `${here.lng.toFixed(6)},${here.lat.toFixed(6)}`,
    radius: "300",
    sortrule: "distance",
    offset: "10",
    page: "1",
    // Food, shopping, leisure, sports, scenery, culture, hotels, transport hubs.
    types: "050000|060000|070000|080000|110000|140000|100000|150000",
    extensions: "base",
  }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  const data = (await res.json()) as { status: string; info?: string; pois?: AmapPoi[] };
  if (data.status !== "1") throw new Error(`AMap ${data.info ?? "error"}`);
  return (data.pois ?? []).flatMap((p) => poiToDraft(p) ?? []);
}

async function osmReverse(gps: LatLng): Promise<PlaceDraft[]> {
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.search = new URLSearchParams({
    format: "jsonv2", lat: String(gps.lat), lon: String(gps.lng), zoom: "18", namedetails: "1", "accept-language": "en",
  }).toString();
  const site = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const res = await fetch(url, {
    headers: { "User-Agent": `DKU-Life/1.0 (DKU student site${site ? `; https://${site}` : ""})` },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const r = (await res.json()) as { name?: string; display_name?: string; lat: string; lon: string; category?: string; namedetails?: Record<string, string> };
  // Roads, districts and land use aren't spots anyone would recommend.
  if (!r.lat || ["highway", "boundary", "place", "landuse", "railway", "waterway"].includes(r.category ?? "")) return [];
  const g = wgs84ToGcj02({ lat: Number(r.lat), lng: Number(r.lon) });
  const local = r.namedetails?.name || r.name || "";
  const nameEn = r.namedetails?.["name:en"] || local;
  if (!nameEn) return [];
  return [{ name: nameEn, nameZh: hasHan(local) && local !== nameEn ? local : null, address: r.display_name?.split(",").slice(0, 3).join(",") ?? null, lat: g.lat, lng: g.lng }];
}
