import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session-user";
import { isValidLatLng } from "@/lib/geo";
import { placesNear } from "@/lib/places-server";

/** Places around a point: a phone's GPS position (WGS-84, as browsers report it), or a dropped pin with ?datum=gcj. */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Log in to add a place" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const lat = Number(q.get("lat"));
  const lng = Number(q.get("lng"));
  if (!isValidLatLng(lat, lng)) return NextResponse.json({ error: "Bad location" }, { status: 400 });
  return NextResponse.json(await placesNear({ lat, lng }, q.get("datum") === "gcj" ? "gcj" : "wgs"));
}
