import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { hasScope } from "@/lib/permissions";
import { loadMap } from "@/lib/places-server";
import { WisdomMap } from "@/components/wisdom/WisdomMap";

/**
 * Wisdom is one shared map of the places DKU students love. Search everything at the top, tap a pin to read
 * why people recommend it, and add places by pasting an AMap link (or "I'm here", search, a pin, your phone).
 *
 * ?place=<id> opens a place. ?add=1 opens "Add a place"; ?add=1&text=<share text> (from the share menu or the
 * iPhone Shortcut, via /wisdom/share) reads that link straight away.
 */
export default async function WisdomPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const session = await auth();
  const viewer = session?.user?.email
    ? await prisma.user.findUnique({ where: { email: session.user.email }, select: { id: true, role: true, adminScopes: true } })
    : null;
  const { places, categories } = await loadMap(viewer?.id ?? null);
  const text = one(params.text)?.slice(0, 4000);

  return (
    <WisdomMap
      places={places}
      categories={categories}
      viewerId={viewer?.id ?? null}
      canModerate={viewer ? hasScope(viewer, "WISDOM") : false}
      initialPlaceId={one(params.place) ?? null}
      initialAdd={one(params.add) || text ? { text } : null}
    />
  );
}
