import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

/**
 * Where shared links arrive: the installed app's share target (Android, see public/manifest.webmanifest) and the
 * iPhone "Add to DKU Life" Shortcut both open /wisdom/share?text=…&url=…. Everything shared is glued back
 * together and handed to the map's "Add a place", which reads the AMap link out of it.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const text = [q.get("title"), q.get("text"), q.get("url")].filter(Boolean).join(" ").slice(0, 4000);
  const to = new URL("/wisdom", request.url);
  to.searchParams.set("add", "1");
  if (text) to.searchParams.set("text", text);
  const session = await auth();
  if (!session?.user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("callbackUrl", `${to.pathname}${to.search}`);
    return NextResponse.redirect(login, 303);
  }
  return NextResponse.redirect(to, 303);
}
