import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session-user";
import { hasScope } from "@/lib/permissions";
import { syncDkuCalendar } from "@/lib/dku-calendar-import";

// One request per featured event page, so give it room beyond the default.
export const maxDuration = 60;

/**
 * Pull the public featured events from calendar.dukekunshan.edu.cn into our events.
 *
 * Runs daily from Vercel Cron (see vercel.json), which sends `Authorization: Bearer $CRON_SECRET`.
 * An admin with the Events scope can also open this URL while signed in to run it on demand.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const fromCron = Boolean(secret) && request.headers.get("authorization") === `Bearer ${secret}`;
  if (!fromCron) {
    const user = await getSessionUser();
    if (!user || !hasScope(user, "EVENTS")) {
      return NextResponse.json({ error: "Not allowed" }, { status: 401 });
    }
  }

  try {
    const result = await syncDkuCalendar();
    if (result.errors.length) console.warn("[dku-calendar] some event pages failed:", result.errors);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[dku-calendar] import failed:", err);
    return NextResponse.json({ error: "Import failed" }, { status: 502 });
  }
}
