import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/session-user";
import { findExistingPlace, resolveAmapText } from "@/lib/places-server";

/** Pasted AMap share text or link -> a place draft, plus the matching place if it's already on the map. */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in to add a place" }, { status: 401 });
  const parsed = z.object({ text: z.string().trim().min(1).max(4000) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Paste an AMap link" }, { status: 400 });

  const { draft, error } = await resolveAmapText(parsed.data.text);
  if (!draft) return NextResponse.json({ error }, { status: 422 });
  const existing = await findExistingPlace(draft);
  return NextResponse.json({ draft, existing });
}
