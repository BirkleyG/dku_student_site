import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session-user";
import { prisma } from "@/lib/prisma";
import { handoffPayloadSchema } from "@/lib/places";

type Params = { params: Promise<{ id: string }> };

/** Only the person who started the handoff, before it expires. Both the computer and the phone are signed in as them. */
async function load(id: string) {
  const user = await getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "Log in to DKU Life on this phone first" }, { status: 401 }) };
  const handoff = await prisma.placeHandoff.findUnique({ where: { id } });
  if (!handoff || handoff.expiresAt < new Date()) {
    return { error: NextResponse.json({ error: "This code has expired. Make a new one on your computer." }, { status: 410 }) };
  }
  if (handoff.userId !== user.id) {
    return { error: NextResponse.json({ error: "This code belongs to a different account. Log in as the same person on both." }, { status: 403 }) };
  }
  return { handoff };
}

/** The computer polls this until the phone has sent a place. */
export async function GET(_request: Request, { params }: Params) {
  const r = await load((await params).id);
  if ("error" in r) return r.error;
  return NextResponse.json({ payload: r.handoff.payload ?? null });
}

/** The phone sends the place it found. */
export async function PUT(request: Request, { params }: Params) {
  const r = await load((await params).id);
  if ("error" in r) return r.error;
  const parsed = handoffPayloadSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "That place is missing its location" }, { status: 400 });
  await prisma.placeHandoff.update({ where: { id: r.handoff.id }, data: { payload: parsed.data } });
  return NextResponse.json({ ok: true });
}
