import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session-user";
import { prisma } from "@/lib/prisma";
import { awardPoints } from "@/lib/points";

type Params = { params: Promise<{ noteId: string }> };

/** Toggle your 👍 on someone's note. Your own notes can't be thumbed. */
export async function POST(_request: Request, { params }: Params) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in to give a thumbs-up" }, { status: 401 });
  const { noteId } = await params;
  const note = await prisma.placeNote.findUnique({ where: { id: noteId }, select: { authorId: true } });
  if (!note) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (note.authorId === user.id) return NextResponse.json({ error: "That's your own note" }, { status: 400 });

  const existing = await prisma.placeNoteVote.findUnique({ where: { noteId_userId: { noteId, userId: user.id } } });
  if (existing) await prisma.placeNoteVote.delete({ where: { id: existing.id } });
  else {
    await prisma.placeNoteVote.create({ data: { noteId, userId: user.id } });
    // Keyed on (user, note), so un-thumbing and re-thumbing can't pay twice.
    await awardPoints(user.id, "WISDOM_VOTE", noteId);
  }
  const thumbs = await prisma.placeNoteVote.count({ where: { noteId } });
  return NextResponse.json({ thumbs, thumbedByMe: !existing });
}
