import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/session-user";
import { prisma } from "@/lib/prisma";
import { hasScope } from "@/lib/permissions";
import { revokePoints } from "@/lib/points";
import { newCategorySchema } from "@/lib/places";
import { resolveCategory } from "@/lib/places-server";

type Params = { params: Promise<{ id: string }> };

const editSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  address: z.string().trim().max(300).optional().nullable(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  categoryId: z.string().optional().nullable(),
  newCategory: newCategorySchema.optional().nullable(),
});

async function guard(id: string) {
  const user = await getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "Log in" }, { status: 401 }) };
  const place = await prisma.place.findUnique({ where: { id }, select: { id: true, createdById: true } });
  if (!place) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  const admin = hasScope(user, "WISDOM");
  if (place.createdById !== user.id && !admin) {
    return { error: NextResponse.json({ error: "Only the person who added this place can change it" }, { status: 403 }) };
  }
  return { user, place, admin };
}

/** Fix a place's name, address, pin position or category (whoever added it, or a Wisdom admin). */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  const g = await guard(id);
  if ("error" in g) return g.error;
  const parsed = editSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const d = parsed.data;
  const categoryId = d.categoryId || d.newCategory ? await resolveCategory(d, g.user.id) : undefined;
  await prisma.place.update({
    where: { id },
    data: {
      name: d.name,
      address: d.address === undefined ? undefined : d.address || null,
      lat: d.lat,
      lng: d.lng,
      categoryId: categoryId ?? undefined,
    },
  });
  return NextResponse.json({ ok: true });
}

/** Take a place off the map, with all its notes (whoever added it, or a Wisdom admin). */
export async function DELETE(_request: Request, { params }: Params) {
  const { id } = await params;
  const g = await guard(id);
  if ("error" in g) return g.error;
  // Other people's notes aren't yours to delete: once someone else has weighed in, only a Wisdom admin can remove it.
  if (!g.admin && (await prisma.placeNote.count({ where: { placeId: id, authorId: { not: g.user.id } } })) > 0) {
    return NextResponse.json({ error: "Other people have notes on this place, so it stays. Delete your own note instead." }, { status: 403 });
  }
  await prisma.place.delete({ where: { id } });
  await revokePoints(g.place.createdById, "WISDOM_TOPIC", id);
  return NextResponse.json({ ok: true });
}
