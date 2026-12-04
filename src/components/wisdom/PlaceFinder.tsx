"use client";

import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, Crosshair, Link2, Loader2, LocateFixed, Search } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import type { PlaceDraft } from "@/lib/places";

type GeoResult = { name: string; altName: string | null; address: string; lat: number; lng: number; km: number };
type Nearby = { onMap: { id: string; name: string; m: number }[]; suggestions: (PlaceDraft & { m: number })[] };
export type Existing = { id: string; name: string } | null;

export const inputCls =
  "focus-ring w-full rounded-sm border border-ink/20 bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink/35 focus:border-ink";
const sectionCls = "border-t border-ink/10 pt-4";
const optionCls = "focus-ring block w-full px-3 py-2 text-left hover:bg-paper";

/**
 * The ways to find a place before saying why it's great: paste an AMap link (the easy one), "I'm here"
 * (GPS + places around you), search by name, or drop a pin. Used on the map and on the phone side of
 * "Add from your phone".
 */
export function PlaceFinder({
  onFound,
  onOpenExisting,
  onDropPin,
  initialText,
  initialQuery,
  autoResolve,
}: {
  onFound: (draft: PlaceDraft, existing: Existing) => void;
  /** Tapping a place that's already on DKU Life. */
  onOpenExisting?: (id: string) => void;
  /** Present only where there's a map to tap. */
  onDropPin?: () => void;
  initialText?: string;
  initialQuery?: string;
  /** Read `initialText` straight away (it came from the share menu). */
  autoResolve?: boolean;
}) {
  const t = useT("wisdom");
  const [text, setText] = useState(initialText ?? "");
  const [reading, setReading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const [locating, setLocating] = useState(false);
  const [nearby, setNearby] = useState<Nearby | null>(null);
  const [nearError, setNearError] = useState<string | null>(null);

  const [query, setQuery] = useState(initialQuery ?? "");
  const [results, setResults] = useState<GeoResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const resolve = async (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setReading(true);
    setLinkError(null);
    const res = await fetch("/api/places/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: value }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setReading(false);
    if (!res?.ok || !data.draft) return setLinkError(data.error ?? t("couldntAdd"));
    onFound(data.draft, data.existing ?? null);
  };

  const auto = useRef(autoResolve);
  useEffect(() => {
    if (auto.current && initialText) {
      auto.current = false;
      void resolve(initialText);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for text handed over by the share menu
  }, []);

  const pasteClipboard = async () => {
    setLinkError(null);
    try {
      const clip = await navigator.clipboard.readText();
      setText(clip);
      if (/amap\.com/i.test(clip)) void resolve(clip);
    } catch {
      setLinkError(t("clipboardBlocked"));
    }
  };

  const locate = () => {
    setNearError(null);
    setNearby(null);
    if (!("geolocation" in navigator)) return setNearError(t("locationFailed"));
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const res = await fetch(`/api/places/nearby?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}`).catch(() => null);
        const data = res ? await res.json().catch(() => null) : null;
        setLocating(false);
        if (!res?.ok || !data) return setNearError(t("locationFailed"));
        setNearby(data);
      },
      (err) => {
        setLocating(false);
        setNearError(err.code === err.PERMISSION_DENIED ? t("locationDenied") : t("locationFailed"));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  };

  const search = async () => {
    if (query.trim().length < 2) return;
    setSearching(true);
    setSearchError(null);
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(query.trim())}`).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setSearching(false);
    if (!res?.ok) {
      setSearchError(data.error ?? t("searchFailed"));
      return setResults([]);
    }
    setResults(data.results ?? []);
  };

  return (
    <div className="space-y-4">
      {/* Paste an AMap link */}
      <div>
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Link2 className="h-4 w-4" /> {t("pasteTitle")}
        </p>
        <p className="mt-1 text-xs text-ink/55">{t("pasteHint")}</p>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void resolve(text);
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (/amap\.com/i.test(pasted)) {
                e.preventDefault();
                setText(pasted);
                void resolve(pasted);
              }
            }}
            placeholder={t("pastePlaceholder")}
            className={inputCls}
            inputMode="url"
            autoComplete="off"
          />
          {text.trim() ? (
            <button type="submit" disabled={reading} className="focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-sm bg-ink px-3 text-sm font-medium text-white disabled:opacity-50">
              {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {reading ? t("reading") : t("readLink")}
            </button>
          ) : (
            <button type="button" onClick={pasteClipboard} className="focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-sm bg-ink px-3 text-sm font-medium text-white">
              <ClipboardPaste className="h-4 w-4" /> {t("pasteFromClipboard")}
            </button>
          )}
        </form>
        {linkError ? <p className="mt-2 text-sm text-danger">{linkError}</p> : null}
      </div>

      {/* I'm here */}
      <div className={sectionCls}>
        <button onClick={locate} disabled={locating} className="focus-ring inline-flex items-center gap-1.5 text-sm font-medium hover:underline disabled:opacity-60">
          {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
          {locating ? t("locating") : t("imHere")}
        </button>
        {!nearby && !nearError ? <p className="mt-1 text-xs text-ink/55">{t("imHereHint")}</p> : null}
        {nearError ? <p className="mt-2 text-sm text-danger">{nearError}</p> : null}
        {nearby ? (
          <div className="mt-2">
            {nearby.onMap.length ? (
              <>
                <p className="text-xs font-medium uppercase tracking-wide text-ink/45">{t("alreadyOnMapNear")}</p>
                <ul className="mt-1 divide-y divide-ink/10 border border-ink/15 bg-canvas">
                  {nearby.onMap.map((p) => (
                    <li key={p.id}>
                      <button onClick={() => onOpenExisting?.(p.id)} className={optionCls}>
                        <Row name={p.name} meta={t("mAway", { m: p.m })} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {nearby.suggestions.length ? (
              <>
                <p className="mt-2 text-xs font-medium uppercase tracking-wide text-ink/45">{t("nearbyTitle")}</p>
                <ul className="mt-1 divide-y divide-ink/10 border border-ink/15 bg-canvas">
                  {nearby.suggestions.map((s, i) => (
                    <li key={`${s.lat},${s.lng},${i}`}>
                      <button onClick={() => onFound(s, null)} className={optionCls}>
                        <Row name={s.name} alt={s.nameZh && s.nameZh !== s.name ? s.nameZh : null} meta={t("mAway", { m: s.m })} sub={s.address} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : !nearby.onMap.length ? (
              <p className="mt-1 text-sm text-ink/55">{t("noneNearby")}</p>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Search */}
      <div className={sectionCls}>
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Search className="h-4 w-4" /> {t("searchAmap")}
        </p>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchAmapPlaceholder")} className={inputCls} />
          <button type="submit" disabled={searching} className="focus-ring shrink-0 rounded-sm border border-ink/25 px-3 text-sm font-medium hover:border-ink disabled:opacity-50">
            {searching ? t("searching") : t("search")}
          </button>
        </form>
        {searchError ? <p className="mt-2 text-sm text-danger">{searchError}</p> : null}
        {results ? (
          results.length === 0 ? (
            !searchError ? <p className="mt-2 text-sm text-ink/55">{t("noResults")}</p> : null
          ) : (
            <ul className="mt-2 divide-y divide-ink/10 border border-ink/15 bg-canvas">
              {results.map((r, i) => (
                <li key={`${r.lat},${r.lng},${i}`}>
                  <button
                    onClick={() => onFound(fromSearch(r), null)}
                    className={optionCls}
                  >
                    <Row name={r.name} alt={r.altName} meta={t("kmAway", { km: r.km })} sub={r.address} />
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : null}
        {onDropPin ? (
          <button onClick={onDropPin} className="focus-ring mt-3 inline-flex items-center gap-1.5 text-sm text-ink/70 underline-offset-2 hover:underline">
            <Crosshair className="h-4 w-4" /> {t("dropPin")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const HAN = /\p{Script=Han}/u;

/** A search hit named only in Chinese gets its pinyin as the name (editable before saving), the Chinese kept alongside. */
function fromSearch(r: GeoResult): PlaceDraft {
  if (HAN.test(r.name)) return { name: r.altName ?? r.name, nameZh: r.name, address: r.address, lat: r.lat, lng: r.lng };
  return { name: r.name, nameZh: r.altName && HAN.test(r.altName) ? r.altName : null, address: r.address, lat: r.lat, lng: r.lng };
}

function Row({ name, alt, meta, sub }: { name: string; alt?: string | null; meta: string; sub?: string | null }) {
  return (
    <>
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-sm font-medium">
          {name}
          {alt ? <span className="ml-2 font-normal text-ink/50">{alt}</span> : null}
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink/45">{meta}</span>
      </span>
      {sub ? <span className="block truncate text-xs text-ink/55">{sub}</span> : null}
    </>
  );
}
