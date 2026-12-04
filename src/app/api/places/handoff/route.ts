import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session-user";
import { prisma } from "@/lib/prisma";

const TTL_MS = 15 * 60 * 1000;

/** Start "Add from your phone": a short-lived id the computer shows as a QR code. */
export async function POST() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in to add a place" }, { status: 401 });
  // Clear this person's stale handoffs while we're here.
  await prisma.placeHandoff.deleteMany({ where: { OR: [{ userId: user.id }, { expiresAt: { lt: new Date() } }] } });
  const handoff = await prisma.placeHandoff.create({
    data: { id: randomBytes(12).toString("base64url"), userId: user.id, expiresAt: new Date(Date.now() + TTL_MS) },
  });
  return NextResponse.json({ id: handoff.id, expiresAt: handoff.expiresAt.toISOString() }, { status: 201 });
}
