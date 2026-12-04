"use client";

import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import type { PlaceDraft } from "@/lib/places";
import { PlaceFinder } from "@/components/wisdom/PlaceFinder";

/** Find the place on the phone (paste the AMap link, or "I'm here"), then send it to the waiting computer. */
export function HandoffPhone({ id }: { id: string }) {
  const t = useT("wisdom");
  const router = useRouter();
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (d: PlaceDraft) => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/places/handoff/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: d.name || "Pinned place",
        nameZh: d.nameZh ?? null,
        address: d.address ?? null,
        amapId: d.amapId ?? null,
        categoryHint: d.categoryHint ?? null,
        lat: d.lat,
        lng: d.lng,
      }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return setError(data.error ?? t("couldntAdd"));
    setSent(d.name);
  };

  if (sent) {
    return (
      <div className="rounded-sm bg-sprout p-4 text-sprout-deep">
        <p className="flex items-center gap-2 font-medium">
          <CheckCircle2 className="h-5 w-5" /> {t("handoffSent", { name: sent })}
        </p>
        <p className="mt-1 text-sm">{t("handoffSentHint")}</p>
        <button onClick={() => setSent(null)} className="focus-ring mt-3 text-sm underline">
          {t("differentPlace")}
        </button>
      </div>
    );
  }

  return (
    <div className={busy ? "pointer-events-none opacity-60" : undefined}>
      {error ? <p className="mb-3 text-sm text-danger">{error}</p> : null}
      <PlaceFinder onFound={(d) => void send(d)} onOpenExisting={(placeId) => router.push(`/wisdom?place=${placeId}`)} />
      <p className="mt-6 text-center text-xs text-ink/50">
        <Link href="/wisdom" className="underline">
          {t("openMapInstead")}
        </Link>
      </p>
    </div>
  );
}
