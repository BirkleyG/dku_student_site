"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { useT } from "@/lib/i18n/client";
import type { PlaceDraft } from "@/lib/places";

/**
 * Computer side of "Add from your phone": shows a QR code for /wisdom/handoff/<id> and polls until the phone
 * (signed in as the same person) sends back the place it found.
 */
export function PhoneHandoff({ onReceived }: { onReceived: (draft: PlaceDraft) => void }) {
  const t = useT("wisdom");
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<{ id: string; svg: string; expiresAt: number } | null>(null);
  const [state, setState] = useState<"idle" | "making" | "waiting" | "expired" | "error">("idle");

  const make = useCallback(async () => {
    setState("making");
    const res = await fetch("/api/places/handoff", { method: "POST" }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (!res?.ok || !data?.id) return setState("error");
    const url = `${window.location.origin}/wisdom/handoff/${data.id}`;
    const svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#15221b", light: "#ffffff" } });
    setCode({ id: data.id, svg, expiresAt: new Date(data.expiresAt).getTime() });
    setState("waiting");
  }, []);

  useEffect(() => {
    if (state !== "waiting" || !code) return;
    const timer = setInterval(async () => {
      if (Date.now() > code.expiresAt) {
        setState("expired");
        return;
      }
      if (document.hidden) return;
      const res = await fetch(`/api/places/handoff/${code.id}`).catch(() => null);
      if (!res) return;
      if (res.status === 410) return setState("expired");
      const data = await res.json().catch(() => null);
      if (data?.payload) {
        setState("idle");
        setOpen(false);
        setCode(null);
        onReceived(data.payload as PlaceDraft);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [state, code, onReceived]);

  if (!open) {
    return (
      <button
        onClick={() => {
          setOpen(true);
          void make();
        }}
        className="focus-ring inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
      >
        <Smartphone className="h-4 w-4" /> {t("fromPhone")}
      </button>
    );
  }

  return (
    <div>
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Smartphone className="h-4 w-4" /> {t("fromPhone")}
      </p>
      <p className="mt-1 text-xs text-ink/55">{t("fromPhoneHint")}</p>
      <div className="mt-3 flex items-center gap-4">
        <div className="grid h-36 w-36 shrink-0 place-items-center border border-ink/15 bg-white">
          {code && state === "waiting" ? (
            <div className="h-full w-full p-1 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: code.svg }} />
          ) : state === "making" ? (
            <Loader2 className="h-5 w-5 animate-spin text-ink/40" />
          ) : null}
        </div>
        <div className="text-sm text-ink/65">
          {state === "waiting" ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("waitingForPhone")}
            </span>
          ) : state === "making" ? (
            t("makingCode")
          ) : (
            <>
              <p>{state === "expired" ? t("codeExpired") : t("couldntAdd")}</p>
              <button onClick={() => void make()} className="focus-ring mt-1 underline">
                {t("newCode")}
              </button>
            </>
          )}
          <button onClick={() => setOpen(false)} className="focus-ring mt-2 block text-xs text-ink/50 underline">
            {t("cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
