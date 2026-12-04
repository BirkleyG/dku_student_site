import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/session-user";
import { prisma } from "@/lib/prisma";
import { awardPoints, revokePoints } from "@/lib/points";
import { noteBodySchema } from "@/lib/places";

type Params = { params: Promise<{ id: string }> };

/** Add or edit your own note on a place. */
export async function PUT(request: Request, { params }: Params) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in to add your take" }, { status: 401 });
  const { id: placeId } = await params;
  const parsed = z.object({ body: noteBodySchema }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const place = await prisma.place.findUnique({ where: { id: placeId }, select: { id: true } });
  if (!place) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const note = await prisma.placeNote.upsert({
    where: { placeId_authorId: { placeId, authorId: user.id } },
    update: { body: parsed.data.body },
    create: { placeId, authorId: user.id, body: parsed.data.body },
  });
  await awardPoints(user.id, "WISDOM_REC", note.id);
  return NextResponse.json({ ok: true, noteId: note.id });
}

/** Remove your note. The last note on a place takes the place off the map too, since a pin needs a reason. */
export async function DELETE(_request: Request, { params }: Params) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in" }, { status: 401 });
  const { id: placeId } = await params;
  const note = await prisma.placeNote.findUnique({ where: { placeId_authorId: { placeId, authorId: user.id } }, select: { id: true } });
  if (!note) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await prisma.placeNote.delete({ where: { id: note.id } });
  await revokePoints(user.id, "WISDOM_REC", note.id);
  const left = await prisma.placeNote.count({ where: { placeId } });
  if (left === 0) {
    const place = await prisma.place.delete({ where: { id: placeId }, select: { createdById: true } });
    await revokePoints(place.createdById, "WISDOM_TOPIC", placeId);
  }
  return NextResponse.json({ ok: true, placeRemoved: left === 0 });
}
