// Copies events from the official DKU Event Calendar (calendar.dukekunshan.edu.cn) into our Event table.
//
// Only the "Featured Events" list (/featured) is public; "All Events" (/events) sits behind Duke NetID
// login and there is no iCal or JSON feed, so this reads the public HTML. Each featured event's page
// lists every occurrence with an exact start and end (<time datetime="2026-12-07T19:30:00+08:00">),
// and each occurrence becomes its own Event row, keyed by source + sourceId so re-runs update in place.
//
// The parsing below is plain string/regex work on a Drupal theme we don't control. If DKU changes the
// markup the parser will find nothing, and the sync then leaves existing imported events alone rather
// than deleting them (see `syncDkuCalendar`).
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { EventCategory } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_DURATION_MINUTES, MS_PER_DAY, campusStartOfDay, formatCampus } from "@/lib/datetime";

export const DKU_CALENDAR_SOURCE = "dku-calendar";
export const DKU_CALENDAR_ORIGIN = "https://calendar.dukekunshan.edu.cn";
const LISTING_PATH = "/featured";
const MAX_LISTING_PAGES = 10;
const FETCH_TIMEOUT_MS = 15_000;

/** The account imported events are hosted by, so the event page reads "Hosted by DKU Calendar". */
export const IMPORT_HOST_EMAIL = "dku-calendar@system.dkulife.invalid";

/** Audiences that mean a student can go. Events open only to e.g. Faculty/Staff are skipped. */
const STUDENT_AUDIENCES = ["students", "public"];

export type ImportedOccurrence = {
  sourceId: string;
  sourceUrl: string;
  title: string;
  description: string;
  location: string;
  posterUrl: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  category: EventCategory;
};

export type ParsedEventPage = {
  title: string;
  description: string;
  posterUrl: string | null;
  eventTypes: string[];
  audiences: string[];
  status: string | null;
  occurrences: { startsAt: Date; endsAt: Date; allDay: boolean; location: string; presenter: string }[];
};

// ---------------------------------------------------------------- HTML helpers

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** Rich HTML -> readable plain text, keeping paragraph and list breaks. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|h[1-6]|ul|ol|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inlineText(html: string): string {
  return htmlToText(html).replace(/\s+/g, " ").trim();
}

/**
 * The inner HTML of the first element that carries `marker` in its opening tag, found by counting
 * nested <div>s. Good enough for Drupal's field wrappers, which are always divs.
 */
function divContaining(html: string, marker: string): string | null {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const open = html.lastIndexOf("<div", at);
  if (open < 0) return null;
  const startInner = html.indexOf(">", at) + 1;
  const tag = /<div\b|<\/div>/gi;
  tag.lastIndex = startInner;
  let depth = 1;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[0][1] === "/" ? -1 : 1;
    if (depth === 0) return html.slice(startInner, m.index);
  }
  return null;
}

/** Each Drupal views row (`<div class="views-row ...">`) inside a block of HTML. */
function viewsRows(html: string): string[] {
  return html.split(/<div\s+class="views-row\b/).slice(1);
}

function absoluteUrl(href: string): string {
  return new URL(decodeEntities(href), DKU_CALENDAR_ORIGIN).toString();
}

// ---------------------------------------------------------------- parsing

/** Event page links (`/featured/event/<slug>`) on a listing page, in page order, de-duplicated. */
export function parseListing(html: string): { eventPaths: string[]; nextPagePath: string | null } {
  const eventPaths = [...new Set([...html.matchAll(/href="(\/featured\/event\/[^"?#]+)"/g)].map((m) => m[1]))];
  const next = html.match(/<a[^>]+href="([^"]*[?&]page=\d+[^"]*)"[^>]*rel="next"/) ?? html.match(/rel="next"[^>]*href="([^"]*[?&]page=\d+[^"]*)"/);
  return { eventPaths, nextPagePath: next ? decodeEntities(next[1]) : null };
}

function campusMinutesOfDay(d: Date): number {
  const [h, m] = formatCampus(d, "H:m").split(":").map(Number);
  return h * 60 + m;
}

/** One occurrence row: its <time datetime> pair, location and presenter. */
function parseOccurrence(row: string): ParsedEventPage["occurrences"][number] | null {
  const times = [...row.matchAll(/<time[^>]*datetime="([^"]+)"/g)].map((m) => new Date(m[1]));
  const start = times[0];
  if (!start || Number.isNaN(start.getTime())) return null;
  const rawEnd = times[1] && !Number.isNaN(times[1].getTime()) && times[1] > start ? times[1] : null;

  const locationHtml = row.match(/<span class="icon locale">([\s\S]*?)<\/span>/)?.[1] ?? "";
  const presenterHtml = row.match(/<span class="icon speaker">([\s\S]*?)<\/span>/)?.[1] ?? "";

  // Smart Date renders all-day items as midnight-to-23:59 (or no end at all) and says "All day".
  const startsAtMidnight = campusMinutesOfDay(start) === 0;
  const endsAtDayEdge = !rawEnd || [0, 23 * 60 + 59].includes(campusMinutesOfDay(rawEnd));
  const allDay = /all day/i.test(inlineText(row)) || (startsAtMidnight && endsAtDayEdge);

  let startsAt = start;
  let endsAt = rawEnd ?? new Date(start.getTime() + DEFAULT_DURATION_MINUTES * 60_000);
  if (allDay) {
    // Our convention for all-day items: 00:00 campus time on the first day, ending 00:00 after the last.
    startsAt = campusStartOfDay(start);
    const lastDay = campusStartOfDay(rawEnd ? new Date(rawEnd.getTime() - 1) : start);
    endsAt = new Date(Math.max(lastDay.getTime(), startsAt.getTime()) + MS_PER_DAY);
  }

  return { startsAt, endsAt, allDay, location: inlineText(locationHtml), presenter: inlineText(presenterHtml) };
}

export function parseEventPage(html: string): ParsedEventPage {
  const title = inlineText(html.match(/<h1[^>]*class="field-content"[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? html.match(/<title>([\s\S]*?)(\s*\|[^<]*)?<\/title>/)?.[1] ?? "");

  // The occurrence list is the "field-date" view; every row repeats the same event with its own date.
  const dateViewStart = html.indexOf("views-field-field-date");
  const dateViewEnd = html.indexOf("view-display-id-", dateViewStart);
  const dateView =
    dateViewStart >= 0 ? html.slice(Math.max(0, html.lastIndexOf("view-display-id-", dateViewStart)), dateViewEnd >= 0 ? dateViewEnd : undefined) : "";
  const occurrences = viewsRows(dateView)
    .map(parseOccurrence)
    .filter((o): o is NonNullable<typeof o> => o !== null);

  const bodyHtml = divContaining(html, "field--name-body") ?? "";
  const linksHtml = divContaining(html, "field--name-field-additional-links") ?? "";
  const links = [...linksHtml.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => `${inlineText(m[2])}: ${absoluteUrl(m[1])}`);
  const description = [htmlToText(bodyHtml), links.length ? `Links:\n${links.join("\n")}` : ""].filter(Boolean).join("\n\n");

  const imageHtml = divContaining(html, "field--name-field-featured-image") ?? "";
  const imageSrc = imageHtml.match(/<img[^>]*src="([^"]+)"/)?.[1];

  // "Event Type:" appears once per occurrence row; the first is enough.
  const typeHtml = html.match(/<strong>Event Type:<\/strong>([\s\S]*?)<\/p>/)?.[1] ?? "";
  const eventTypes = [...typeHtml.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)].map((m) => inlineText(m[1]));
  const audiences = [...html.matchAll(/<span class="field-audience">([\s\S]*?)<\/span>/g)].map((m) => inlineText(m[1]));
  const status = html.match(/Status:\s*<\/strong>([\s\S]*?)<\/p>/)?.[1];

  return {
    title,
    description,
    posterUrl: imageSrc ? absoluteUrl(imageSrc) : null,
    eventTypes,
    audiences,
    status: status ? inlineText(status) : null,
    occurrences,
  };
}

/** DKU's "Event Type" taxonomy -> our categories. Anything official without a better fit is Administrative. */
export function categoryFor(eventTypes: string[]): EventCategory {
  const types = eventTypes.map((t) => t.replace(/^-+/, "").trim().toLowerCase());
  if (types.some((t) => t.includes("athletic"))) return "SPORTS_TOURNAMENTS";
  if (types.some((t) => t.includes("reslife") || t.includes("residence"))) return "RA_EVENTS";
  if (types.some((t) => t.includes("campusengagement") || t.includes("campus engagement"))) return "SOCIAL_EVENTS";
  return "ADMINISTRATIVE";
}

function slugFromPath(path: string): string {
  return path.replace(/^\/featured\/event\//, "").replace(/\/+$/, "");
}

/** Turn one parsed event page into the rows we store, dropping ones students can't attend. */
export function toOccurrences(path: string, page: ParsedEventPage): ImportedOccurrence[] {
  if (!page.title) return [];
  if (page.status && /cancel/i.test(page.status)) return [];
  const audiences = page.audiences.map((a) => a.toLowerCase());
  if (audiences.length > 0 && !audiences.some((a) => STUDENT_AUDIENCES.includes(a))) return [];

  const sourceUrl = `${DKU_CALENDAR_ORIGIN}${path}`;
  const category = categoryFor(page.eventTypes);
  return page.occurrences.map((o) => {
    const intro = o.presenter ? `Presented by ${o.presenter}.` : "";
    const description = [intro, page.description, `From the DKU Event Calendar: ${sourceUrl}`].filter(Boolean).join("\n\n");
    return {
      sourceId: `${slugFromPath(path)}@${o.startsAt.toISOString()}`,
      sourceUrl,
      title: page.title.slice(0, 120),
      description: description.slice(0, 4000),
      location: (o.location || "See event details").slice(0, 200),
      posterUrl: page.posterUrl,
      startsAt: o.startsAt,
      endsAt: o.endsAt,
      allDay: o.allDay,
      category,
    };
  });
}

// ---------------------------------------------------------------- fetching + syncing

async function fetchHtml(path: string): Promise<string> {
  const res = await fetch(new URL(path, DKU_CALENDAR_ORIGIN), {
    headers: { "User-Agent": "DKU-Life-calendar-import/1.0", Accept: "text/html" },
    redirect: "manual", // a redirect here means Duke SSO: treat it as a failure, don't follow it.
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });
  if (res.status !== 200) throw new Error(`${path}: HTTP ${res.status}`);
  return res.text();
}

/** Every featured event currently listed, flattened into occurrences. `complete` is false if any page failed. */
export async function fetchDkuCalendar(): Promise<{ occurrences: ImportedOccurrence[]; complete: boolean; errors: string[] }> {
  const errors: string[] = [];
  const eventPaths: string[] = [];
  let pagePath: string | null = LISTING_PATH;
  for (let i = 0; pagePath && i < MAX_LISTING_PAGES; i++) {
    const listing = parseListing(await fetchHtml(pagePath));
    const fresh = listing.eventPaths.filter((p) => !eventPaths.includes(p));
    if (fresh.length === 0) break;
    eventPaths.push(...fresh);
    const next: URL | null = listing.nextPagePath ? new URL(listing.nextPagePath, `${DKU_CALENDAR_ORIGIN}${LISTING_PATH}`) : null;
    pagePath = next && next.origin === DKU_CALENDAR_ORIGIN ? next.pathname + next.search : null;
  }

  const occurrences: ImportedOccurrence[] = [];
  for (const path of eventPaths) {
    try {
      occurrences.push(...toOccurrences(path, parseEventPage(await fetchHtml(path))));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { occurrences, complete: errors.length === 0, errors };
}

async function importHostId(): Promise<string> {
  const existing = await prisma.user.findUnique({ where: { email: IMPORT_HOST_EMAIL }, select: { id: true } });
  if (existing) return existing.id;
  // Nobody can sign in as this account: the password is random and thrown away, and it has no NetID.
  const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);
  const created = await prisma.user.upsert({
    where: { email: IMPORT_HOST_EMAIL },
    update: {},
    create: {
      email: IMPORT_HOST_EMAIL,
      firstName: "DKU",
      lastName: "Calendar",
      passwordHash,
      showOnLeaderboard: false,
      shareActivity: false,
      showOnlineStatus: false,
    },
    select: { id: true },
  });
  return created.id;
}

export type SyncResult = { found: number; created: number; updated: number; removed: number; errors: string[] };

/**
 * Bring our copy of the DKU calendar up to date. Upcoming occurrences are created or updated; upcoming
 * ones that have vanished from DKU's list are removed, but only after a fully successful read that found
 * at least one event, so an outage or a markup change never wipes the imported events. Past events are
 * never touched. Category is set on create only, so an admin's re-categorisation sticks.
 */
export async function syncDkuCalendar(now: Date = new Date()): Promise<SyncResult> {
  const { occurrences, complete, errors } = await fetchDkuCalendar();
  const upcoming = occurrences.filter((o) => o.endsAt > now);
  const hostId = await importHostId();

  let created = 0;
  let updated = 0;
  for (const o of upcoming) {
    const fields = {
      title: o.title,
      description: o.description,
      location: o.location,
      posterUrl: o.posterUrl,
      startsAt: o.startsAt,
      endsAt: o.endsAt,
      allDay: o.allDay,
      sourceUrl: o.sourceUrl,
    };
    const existing = await prisma.event.findUnique({
      where: { source_sourceId: { source: DKU_CALENDAR_SOURCE, sourceId: o.sourceId } },
      select: { id: true },
    });
    if (existing) {
      await prisma.event.update({ where: { id: existing.id }, data: fields });
      updated++;
    } else {
      await prisma.event.create({
        data: { ...fields, category: o.category, source: DKU_CALENDAR_SOURCE, sourceId: o.sourceId, hostId },
      });
      created++;
    }
  }

  let removed = 0;
  if (complete && occurrences.length > 0) {
    const result = await prisma.event.deleteMany({
      where: {
        source: DKU_CALENDAR_SOURCE,
        startsAt: { gt: now },
        sourceId: { notIn: upcoming.map((o) => o.sourceId) },
      },
    });
    removed = result.count;
  }

  return { found: upcoming.length, created, updated, removed, errors };
}
