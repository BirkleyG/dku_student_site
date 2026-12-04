"use client";

import { useState } from "react";
import { Link as LinkIcon, Navigation, ThumbsUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import type { CategoryView, PlaceView } from "@/lib/places";
import { CategoryPicker, type CategoryChoice } from "./AddPlacePanel";
import { inputCls } from "./PlaceFinder";

/** AMap's own "show this point" link: opens the AMap app on phones, the website elsewhere. Coordinates are GCJ-02. */
export function amapLink(p: { name: string; lat: number; lng: number }) {
  const q = new URLSearchParams({
    position: `${p.lng},${p.lat}`,
    name: p.name,
    src: "dkulife",
    coordinate: "gaode",
    callnative: "1",
  });
  return `https://uri.amap.com/marker?${q}`;
}

/** One place: what it is, everyone's notes (best first, with 👍), your own take, and a way to get there. */
export function PlaceSheet({
  place,
  category,
  categories,
  categoryUse,
  viewerId,
  canModerate,
  onThumb,
  onChanged,
  onRemoved,
}: {
  place: PlaceView;
  category: CategoryView | undefined;
  categories: CategoryView[];
  categoryUse: Record<string, number>;
  viewerId: string | null;
  canModerate: boolean;
  onThumb: (noteId: string) => void;
  /** Something was saved: reload the map data. */
  onChanged: () => void;
  onRemoved: () => void;
}) {
  const t = useT("wisdom");
  const mine = viewerId ? place.notes.find((n) => n.authorId === viewerId) : undefined;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(mine?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [changingCategory, setChangingCategory] = useState(false);
  const canEditPlace = viewerId === place.createdById || canModerate;
  // Once someone else has a note on it, only a Wisdom admin can take the place down.
  const canRemovePlace = canModerate || (viewerId === place.createdById && place.notes.every((n) => n.authorId === viewerId));

  const postTake = async () => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/places/${place.id}/note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: draft }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return setError(data.error ?? t("couldntAdd"));
    setEditing(false);
    onChanged();
  };

  const deleteTake = async () => {
    if (!confirm(t("confirmDeleteTake"))) return;
    setBusy(true);
    const res = await fetch(`/api/places/${place.id}/note`, { method: "DELETE" }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    setDraft("");
    if (data.placeRemoved) onRemoved();
    else onChanged();
  };

  const removePlace = async () => {
    if (!confirm(t("confirmRemovePlace", { name: place.name }))) return;
    setBusy(true);
    const res = await fetch(`/api/places/${place.id}`, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (res?.ok) onRemoved();
  };

  const recategorize = async (choice: CategoryChoice) => {
    if (!choice) return;
    setChangingCategory(false);
    await fetch(`/api/places/${place.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(choice),
    }).catch(() => null);
    onChanged();
  };

  const copy = async () => {
    await navigator.clipboard.writeText(`${window.location.origin}/wisdom?place=${place.id}`).catch(() => null);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div>
      <div className="flex items-start gap-3">
        <span
          className="mt-1.5 grid h-7 w-7 shrink-0 place-items-center rounded-full"
          style={{ background: `${category?.color ?? "#475569"}26` }}
          aria-hidden
        >
          <span className="h-3.5 w-3.5 rounded-full" style={{ background: category?.color ?? "#475569" }} />
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-2xl leading-tight">{place.name}</h2>
          {place.nameZh && place.nameZh !== place.name ? <p className="text-sm text-ink/60">{place.nameZh}</p> : null}
          <p className="mt-0.5 text-xs text-ink/50">
            {canEditPlace ? (
              <button onClick={() => setChangingCategory((v) => !v)} className="focus-ring font-medium underline decoration-dotted underline-offset-2" style={{ color: category?.color }} title={t("changeCategory")}>
                {category?.name}
              </button>
            ) : (
              <span className="font-medium" style={{ color: category?.color }}>{category?.name}</span>
            )}
            {place.address ? <> · {place.address}</> : null}
          </p>
        </div>
      </div>

      {changingCategory ? (
        <div className="mt-3 rounded-sm border border-ink/10 p-3">
          <CategoryPicker categories={categories} categoryUse={categoryUse} value={{ categoryId: place.categoryId }} onChange={recategorize} />
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <a href={amapLink(place)} target="_blank" rel="noreferrer" className="focus-ring inline-flex items-center gap-1.5 rounded-sm bg-ink px-3 py-2 text-sm font-medium text-white hover:bg-ink/85">
          <Navigation className="h-4 w-4" /> {t("openInAmap")}
        </a>
        <button onClick={copy} className="focus-ring inline-flex items-center gap-1.5 rounded-sm border border-ink/20 px-3 py-2 text-sm hover:border-ink">
          <LinkIcon className="h-4 w-4" /> {copied ? t("linkCopied") : t("copyLink")}
        </button>
      </div>

      <ul className="mt-5 space-y-4">
        {place.notes.map((n) => {
          const own = n.authorId === viewerId;
          return (
            <li key={n.id} className="border-l-2 border-ink/10 pl-3">
              <p className="whitespace-pre-line text-sm leading-relaxed text-ink/85">{n.body}</p>
              <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-ink/50">
                <span>— {own ? t("you") : n.authorName}</span>
                <button
                  onClick={() => onThumb(n.id)}
                  disabled={!viewerId || own}
                  aria-pressed={n.thumbedByMe}
                  aria-label={t("thumbsUp")}
                  className={`focus-ring inline-flex items-center gap-1 rounded-full border px-2 py-0.5 tabular-nums transition-colors disabled:cursor-default ${
                    n.thumbedByMe ? "border-ink bg-ink text-white" : "border-ink/15 hover:border-ink/50 disabled:hover:border-ink/15"
                  }`}
                >
                  <ThumbsUp className="h-3.5 w-3.5" /> {n.thumbs}
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {viewerId ? (
        <div className="mt-5 border-t border-ink/10 pt-4">
          {editing ? (
            <>
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} maxLength={2000} placeholder={t("yourTakePlaceholder")} className={inputCls} autoFocus />
              {error ? <p className="mt-1 text-sm text-danger">{error}</p> : null}
              <div className="mt-2 flex items-center gap-3">
                <Button onClick={postTake} disabled={busy || draft.trim().length < 5}>
                  {busy ? t("posting") : t("postTake")}
                </Button>
                <button onClick={() => setEditing(false)} className="focus-ring text-sm text-ink/55 hover:text-ink">
                  {t("cancel")}
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <button
                onClick={() => {
                  setDraft(mine?.body ?? "");
                  setEditing(true);
                }}
                className="focus-ring font-medium underline-offset-2 hover:underline"
              >
                {mine ? t("editYourTake") : t("addYourTake")}
              </button>
              {mine ? (
                <button onClick={deleteTake} disabled={busy} className="focus-ring text-ink/50 hover:text-danger">
                  {t("deleteTake")}
                </button>
              ) : null}
            </div>
          )}
          {canRemovePlace ? (
            <button onClick={removePlace} disabled={busy} className="focus-ring mt-4 inline-flex items-center gap-1 text-xs text-ink/40 hover:text-danger">
              <Trash2 className="h-3.5 w-3.5" /> {t("removePlace")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
