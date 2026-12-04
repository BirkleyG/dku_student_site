import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session-user";
import { prisma } from "@/lib/prisma";
import { awardPoints } from "@/lib/points";
import { createPlaceSchema } from "@/lib/places";
import { findExistingPlace, loadMap, resolveCategory } from "@/lib/places-server";

/** The whole map: categories and every place with its notes. */
export async function GET() {
  const user = await getSessionUser();
  return NextResponse.json(await loadMap(user?.id ?? null));
}

/**
 * Put a place on the map with your note on why it's great. If the place is already on the map (same AMap
 * place, or a similar name a few metres away), your note is added to that one instead of making a second pin.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in to add a place" }, { status: 401 });

  const parsed = createPlaceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const d = parsed.data;

  const existing = await findExistingPlace(d);
  if (existing) {
    const note = await prisma.placeNote.upsert({
      where: { placeId_authorId: { placeId: existing.id, authorId: user.id } },
      update: { body: d.note },
      create: { placeId: existing.id, authorId: user.id, body: d.note },
    });
    await awardPoints(user.id, "WISDOM_REC", note.id);
    return NextResponse.json({ placeId: existing.id, merged: true, name: existing.name }, { status: 200 });
  }

  const categoryId = await resolveCategory(d, user.id);
  if (!categoryId) return NextResponse.json({ error: "Pick a category" }, { status: 400 });

  const place = await prisma.place.create({
    data: {
      name: d.name,
      nameZh: d.nameZh || null,
      address: d.address || null,
      lat: d.lat,
      lng: d.lng,
      amapId: d.amapId || null,
      categoryId,
      createdById: user.id,
      notes: { create: { authorId: user.id, body: d.note } },
    },
    include: { notes: { select: { id: true } } },
  });
  await awardPoints(user.id, "WISDOM_TOPIC", place.id);
  await awardPoints(user.id, "WISDOM_REC", place.notes[0].id);
  return NextResponse.json({ placeId: place.id, merged: false, name: place.name }, { status: 201 });
}
