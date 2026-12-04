/* Run: npx tsx scripts/test-dku-calendar-import.ts         (exits 1 on failure)
 *      npx tsx scripts/test-dku-calendar-import.ts --live  (also reads the real calendar.dukekunshan.edu.cn, no DB writes) */
import assert from "node:assert/strict";
import { categoryFor, fetchDkuCalendar, htmlToText, parseEventPage, parseListing, toOccurrences } from "../src/lib/dku-calendar-import";

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log("ok -", name); };

// Trimmed from the real markup of a featured event page (Drupal 11, theme dku_calendar).
const occurrenceRow = (day: string, from: string, to: string | null, extra = "") => `
    <div  class="views-row row-0 odd">
    <div class="views-field views-field-field-date"><div class="field-content"><time datetime="${day}T${from}+08:00" class="datetime"><span class="icon date">Some day</span> | 7:30</time>
${to ? ` - <time datetime="${day}T${to}+08:00" class="datetime">8:30pm</time>` : ""}${extra}
</div></div><div class="views-field views-field-field-presenter-speaker"><div class="field-content"><span class="icon speaker">SLB</span></div></div><div class="views-field views-field-field-location"><div class="field-content">  <span class="icon locale"><a href="https://maps.app.goo.gl/x">LIB 2001</a></span>
</div></div>
    </div>`;

const page = (opts: { rows: string; audiences?: string[]; status?: string; body?: string; types?: string[] }) => `
<html><head><title>Board Meeting | Event Calendar</title></head><body><main>
<div class="view view-eva view-events view-id-events view-display-id-entity_view_1"><div  class="views-row row-0 first odd">
<div class="views-field views-field-title"><h1 class="field-content">Duke Kunshan Student Leaders Board &amp; Friends</h1></div></div></div>
<div class="view view-eva view-events view-id-events view-display-id-entity_view_2 js-view-dom-id-abc">${opts.rows}
</div>
<div class="view view-eva view-events view-id-events view-display-id-entity_view_4">contact</div>
${opts.body ? `<div class="clearfix text-formatted field field--name-body field--type-text-with-summary field--label-hidden field__item"><p>${opts.body}</p><div><ul><li>One</li><li>Two</li></ul></div></div>` : ""}
<div class="field field--name-field-additional-links field--type-link field--label-hidden field__item"><a href="https://campus-life.dukekunshan.edu.cn/slb/">SLB Overview</a></div>
<div class="field field--name-field-featured-image field--type-image field--label-hidden field__item">  <img loading="lazy" src="/sites/default/files/styles/image_feature/public/2026-08/SLB.png?h=dd&amp;itok=no" alt="SLB" />
</div>
<div class="views-field views-field-field-event-type"><div class="field-content"><p><strong>Event Type:</strong> ${(opts.types ?? ["Student"]).map((t) => `<a href="/events?x=1">${t}</a>`).join(", ")}</p></div></div>
${opts.status ? `<p ><strong  class="field__label">Status: </strong>\n            ${opts.status}\n    </p>` : ""}
<p ><strong  class="field-label-audience field__label">Open To: </strong>
${(opts.audiences ?? ["Faculty", "Students"]).map((a) => `<span class="field-audience">${a}</span>`).join("\n")}
</p>
</main></body></html>`;

test("listing: finds featured event links once each", () => {
  const html = `<a href="/featured/event/slb-meeting"><img/></a><h2><a href="/featured/event/slb-meeting">SLB</a></h2><a href="/featured/event/fair">Fair</a><a href="/events">All</a>`;
  assert.deepEqual(parseListing(html).eventPaths, ["/featured/event/slb-meeting", "/featured/event/fair"]);
  assert.equal(parseListing(html).nextPagePath, null);
  assert.equal(parseListing(`<a href="/featured?page=1" rel="next">›</a>`).nextPagePath, "/featured?page=1");
});

test("event page: one occurrence per row, exact times, location, presenter, poster", () => {
  const parsed = parseEventPage(page({ rows: occurrenceRow("2026-12-07", "19:30:00", "20:30:00") + occurrenceRow("2026-12-21", "19:30:00", "20:30:00"), body: "Come &amp; join." }));
  assert.equal(parsed.title, "Duke Kunshan Student Leaders Board & Friends");
  assert.equal(parsed.occurrences.length, 2);
  assert.equal(parsed.occurrences[0].startsAt.toISOString(), "2026-12-07T11:30:00.000Z");
  assert.equal(parsed.occurrences[0].endsAt.toISOString(), "2026-12-07T12:30:00.000Z");
  assert.equal(parsed.occurrences[0].allDay, false);
  assert.equal(parsed.occurrences[1].location, "LIB 2001");
  assert.equal(parsed.occurrences[1].presenter, "SLB");
  assert.equal(parsed.posterUrl, "https://calendar.dukekunshan.edu.cn/sites/default/files/styles/image_feature/public/2026-08/SLB.png?h=dd&itok=no");
  assert.deepEqual(parsed.audiences, ["Faculty", "Students"]);
  assert.match(parsed.description, /Come & join\./);
  assert.match(parsed.description, /• One\n• Two/);
  assert.match(parsed.description, /SLB Overview: https:\/\/campus-life\.dukekunshan\.edu\.cn\/slb\//);
});

test("event page: missing end time gets the default hour", () => {
  const [o] = parseEventPage(page({ rows: occurrenceRow("2026-12-07", "14:00:00", null) })).occurrences;
  assert.equal(o.endsAt.getTime() - o.startsAt.getTime(), 60 * 60_000);
});

test("event page: all-day rows follow our 00:00 -> +24h convention", () => {
  const [single] = parseEventPage(page({ rows: occurrenceRow("2026-12-07", "00:00:00", "23:59:00") })).occurrences;
  assert.equal(single.allDay, true);
  assert.equal(single.startsAt.toISOString(), "2026-12-06T16:00:00.000Z");
  assert.equal(single.endsAt.toISOString(), "2026-12-07T16:00:00.000Z");
  const [labelled] = parseEventPage(page({ rows: occurrenceRow("2026-12-07", "00:00:00", null, " All day") })).occurrences;
  assert.equal(labelled.allDay, true);
});

test("occurrences: stable ids, source link, description footer", () => {
  const rows = toOccurrences("/featured/event/slb-meeting", parseEventPage(page({ rows: occurrenceRow("2026-12-07", "19:30:00", "20:30:00") })));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sourceId, "slb-meeting@2026-12-07T11:30:00.000Z");
  assert.equal(rows[0].sourceUrl, "https://calendar.dukekunshan.edu.cn/featured/event/slb-meeting");
  assert.match(rows[0].description, /^Presented by SLB\./);
  assert.match(rows[0].description, /From the DKU Event Calendar: https:\/\/calendar\.dukekunshan\.edu\.cn\/featured\/event\/slb-meeting$/);
  assert.equal(rows[0].category, "ADMINISTRATIVE");
});

test("occurrences: skips cancelled and staff-only events, keeps public ones", () => {
  const row = occurrenceRow("2026-12-07", "19:30:00", "20:30:00");
  assert.equal(toOccurrences("/featured/event/a", parseEventPage(page({ rows: row, status: "Cancelled" }))).length, 0);
  assert.equal(toOccurrences("/featured/event/a", parseEventPage(page({ rows: row, audiences: ["Faculty", "Staff"] }))).length, 0);
  assert.equal(toOccurrences("/featured/event/a", parseEventPage(page({ rows: row, audiences: ["Public"], status: "Confirmed" }))).length, 1);
});

test("categories: DKU event types map onto ours", () => {
  assert.equal(categoryFor(["-Athletics"]), "SPORTS_TOURNAMENTS");
  assert.equal(categoryFor(["Student", "-ResLife"]), "RA_EVENTS");
  assert.equal(categoryFor(["-CampusEngagement"]), "SOCIAL_EVENTS");
  assert.equal(categoryFor(["Academic", "-Guest Speaker"]), "ADMINISTRATIVE");
});

test("htmlToText: entities and whitespace", () => {
  assert.equal(htmlToText("<p>A&nbsp;&nbsp;B&#39;s</p><p></p><p>C</p>"), "A B's\n\nC");
});

async function main() {
  if (process.argv.includes("--live")) {
    const live = await fetchDkuCalendar();
    console.log(`live: ${live.occurrences.length} occurrences, complete=${live.complete}`, live.errors);
    for (const o of live.occurrences) console.log(" ", o.startsAt.toISOString(), o.allDay ? "(all day)" : "", "|", o.title, "|", o.location, "|", o.category);
    assert.ok(live.complete, "every page read");
    assert.ok(live.occurrences.length > 0, "found at least one featured event");
    passed++;
  }
  console.log(`\n${passed} passed`);
}

main().catch((err) => { console.error(err); process.exit(1); });
