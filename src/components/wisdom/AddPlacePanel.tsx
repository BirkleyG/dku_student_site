"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Check, Loader2, MapPin, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import { categoryKey, type CategoryView, type PlaceDraft } from "@/lib/places";
import { PlaceFinder, inputCls, type Existing } from "./PlaceFinder";
import { PhoneHandoff } from "./PhoneHandoff";

export type CategoryChoice = { categoryId: string } | { newCategory: { name: string } } | null;

/**
 * Adding a place, in two steps: find it (link, I'm here, search, pin, or from your phone), then name it,
 * pick a category and say why it's great. The draft lives in the parent so the map can show a draggable pin.
 */
export function AddPlacePanel({
  draft,
  existing,
  categories,
  categoryUse,
  initialText,
  initialQuery,
  autoResolve,
  onFound,
  onDraftChange,
  onClearDraft,
  onDropPin,
  onOpenExisting,
  onSaved,
}: {
  draft: PlaceDraft | null;
  existing: Existing;
  categories: CategoryView[];
  /** Places per category, to put popular ones first. */
  categoryUse: Record<string, number>;
  initialText?: string;
  initialQuery?: string;
  autoResolve?: boolean;
  onFound: (draft: PlaceDraft, existing: Existing) => void;
  onDraftChange: (draft: PlaceDraft) => void;
  onClearDraft: () => void;
  onDropPin: () => void;
  onOpenExisting: (id: string) => void;
  onSaved: (placeId: string) => void;
}) {
  const t = useT("wisdom");
  const [category, setCategory] = useState<CategoryChoice>(null);
  const [why, setWhy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!draft) {
    return (
      <div className="space-y-4">
        <PlaceFinder
          onFound={(d, ex) => {
            setCategory(suggest(d, categories));
            onFound(d, ex);
          }}
          onOpenExisting={onOpenExisting}
          onDropPin={onDropPin}
          initialText={initialText}
          initialQuery={initialQuery}
          autoResolve={autoResolve}
        />
        {/* Desktop only: a phone has the link already, a computer usually doesn't. */}
        <div className="hidden border-t border-ink/10 pt-4 sm:block">
          <PhoneHandoff
            onReceived={(d) => {
              setCategory(suggest(d, categories));
              onFound(d, null);
            }}
          />
        </div>
        <ShortcutTip />
      </div>
    );
  }

  const save = async () => {
    setError(null);
    if (draft.name.trim().length < 2 || why.trim().length < 5) return setError(t("giveNameAndReason"));
    if (!existing && !category) return setError(t("pickCategory"));
    setSaving(true);
    const res = await fetch("/api/places", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: draft.name,
        nameZh: draft.nameZh ?? null,
        address: draft.address ?? null,
        amapId: draft.amapId ?? null,
        lat: draft.lat,
        lng: draft.lng,
        note: why,
        // A place that's already on the map keeps its category; this only satisfies validation.
        ...(category ?? { categoryId: categories[0]?.id }),
      }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setSaving(false);
    if (!res?.ok) return setError(data.error ?? t("couldntAdd"));
    setWhy("");
    setCategory(null);
    onSaved(data.placeId);
  };

  return (
    <div className="space-y-3">
      <button onClick={onClearDraft} className="focus-ring inline-flex items-center gap-1 text-xs text-ink/55 hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" /> {t("differentPlace")}
      </button>
      {existing ? (
        <p className="rounded-sm bg-sprout px-3 py-2 text-sm text-sprout-deep">{t("alreadyOnMap", { name: existing.name })}</p>
      ) : (
        <>
          {draft.fromPin ? (
            <PinSuggestions
              lat={draft.lat}
              lng={draft.lng}
              onPick={(d) => {
                setCategory(suggest(d, categories));
                onFound({ ...d, fromPin: false }, null);
              }}
              onOpenExisting={onOpenExisting}
            />
          ) : null}
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-ink/50">{t("name")}</span>
            <input value={draft.name} onChange={(e) => onDraftChange({ ...draft, name: e.target.value })} placeholder={t("namePlaceholder")} className={`${inputCls} mt-1`} />
            {draft.nameZh && draft.nameZh !== draft.name ? <span className="mt-1 block text-xs text-ink/50">{draft.nameZh}</span> : null}
          </label>
          <label className="block">
            <span className="text-xs font-medium uppercase tracking-wide text-ink/50">{t("address")}</span>
            <input value={draft.address ?? ""} onChange={(e) => onDraftChange({ ...draft, address: e.target.value })} placeholder={t("addressPlaceholder")} className={`${inputCls} mt-1`} />
          </label>
          <p className="text-xs text-ink/50">{t("pinHint")}</p>
          <CategoryPicker categories={categories} categoryUse={categoryUse} value={category} onChange={setCategory} />
        </>
      )}
      <label className="block">
        <span className="text-xs font-medium uppercase tracking-wide text-ink/50">{t("why")}</span>
        <textarea value={why} onChange={(e) => setWhy(e.target.value)} rows={4} maxLength={2000} placeholder={t("whyPlaceholder")} className={`${inputCls} mt-1`} />
      </label>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <Button onClick={save} disabled={saving} className="w-full">
        {saving ? t("saving") : t("save")}
      </Button>
    </div>
  );
}

type Nearby = { onMap: { id: string; name: string; m: number }[]; suggestions: (PlaceDraft & { m: number })[] };

/**
 * Under a pin dropped by hand: the named places right around it, so one tap fills in the name and address.
 * Looks again whenever the pin is dragged somewhere else.
 */
function PinSuggestions({
  lat,
  lng,
  onPick,
  onOpenExisting,
}: {
  lat: number;
  lng: number;
  onPick: (d: PlaceDraft) => void;
  onOpenExisting: (id: string) => void;
}) {
  const t = useT("wisdom");
  const [found, setFound] = useState<{ key: string; data: Nearby | null } | null>(null);
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;

  useEffect(() => {
    let stale = false;
    const id = setTimeout(async () => {
      const res = await fetch(`/api/places/nearby?datum=gcj&lat=${lat}&lng=${lng}`).catch(() => null);
      const data = res?.ok ? ((await res.json().catch(() => null)) as Nearby | null) : null;
      if (!stale) setFound({ key, data });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [key, lat, lng]);

  const loading = found?.key !== key;
  const data = loading ? null : found?.data;
  const row = "focus-ring block w-full px-3 py-2 text-left hover:bg-paper";
  return (
    <div>
      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink/50">
        <MapPin className="h-3.5 w-3.5" /> {t("pinNearbyTitle")}
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
      </p>
      {data && (data.onMap.length || data.suggestions.length) ? (
        <ul className="mt-1.5 max-h-56 divide-y divide-ink/10 overflow-y-auto border border-ink/15 bg-canvas">
          {data.onMap.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onOpenExisting(p.id)} className={row}>
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">{p.name}</span>
                  <span className="shrink-0 text-[11px] text-sprout-deep">{t("onMapAlready")}</span>
                </span>
              </button>
            </li>
          ))}
          {data.suggestions.map((s, i) => (
            <li key={`${s.lat},${s.lng},${i}`}>
              <button type="button" onClick={() => onPick(s)} className={row}>
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 text-sm font-medium">
                    {s.name}
                    {s.nameZh && s.nameZh !== s.name ? <span className="ml-2 font-normal text-ink/50">{s.nameZh}</span> : null}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink/45">{t("mAway", { m: s.m })}</span>
                </span>
                {s.address ? <span className="block truncate text-xs text-ink/55">{s.address}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : !loading ? (
        <p className="mt-1 text-xs text-ink/50">{t("pinNearbyNone")}</p>
      ) : null}
    </div>
  );
}

/** Pre-select the category the link or AMap suggested, if one with that name exists. */
function suggest(d: PlaceDraft, categories: CategoryView[]): CategoryChoice {
  if (!d.categoryHint) return null;
  const hit = categories.find((c) => categoryKey(c.name) === categoryKey(d.categoryHint!));
  return hit ? { categoryId: hit.id } : null;
}

export function CategoryPicker({
  categories,
  categoryUse,
  value,
  onChange,
}: {
  categories: CategoryView[];
  categoryUse: Record<string, number>;
  value: CategoryChoice;
  onChange: (v: CategoryChoice) => void;
}) {
  const t = useT("wisdom");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const sorted = useMemo(
    () => [...categories].sort((a, b) => (categoryUse[b.id] ?? 0) - (categoryUse[a.id] ?? 0)),
    [categories, categoryUse],
  );
  // While typing a new one, point at an existing category with the same name instead of making a twin.
  const twin = name.trim() ? categories.find((c) => categoryKey(c.name) === categoryKey(name)) : undefined;
  const selectedId = value && "categoryId" in value ? value.categoryId : null;
  const pending = value && "newCategory" in value ? value.newCategory : null;
  const chip = (on: boolean) =>
    `focus-ring inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-sm ${on ? "border-ink bg-ink text-white" : "border-ink/20 bg-canvas text-ink/80 hover:border-ink/50"}`;

  return (
    <div>
      <span className="text-xs font-medium uppercase tracking-wide text-ink/50">{t("category")}</span>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {sorted.map((c) => (
          <button key={c.id} type="button" onClick={() => onChange({ categoryId: c.id })} className={chip(selectedId === c.id)}>
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: c.color }} />
            {c.name}
          </button>
        ))}
        {pending ? (
          <span className={chip(true)}>
            <span className="h-2.5 w-2.5 rounded-full border border-white" />
            {pending.name}
          </span>
        ) : null}
        {!adding ? (
          <button type="button" onClick={() => setAdding(true)} className={`${chip(false)} border-dashed`}>
            <Plus className="h-3.5 w-3.5" /> {t("newCategory")}
          </button>
        ) : null}
      </div>
      {adding ? (
        <div className="mt-2 flex gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("newCategoryPlaceholder")} className={inputCls} maxLength={32} autoFocus />
          <button
            type="button"
            disabled={name.trim().length < 2}
            onClick={() => {
              onChange(twin ? { categoryId: twin.id } : { newCategory: { name: name.trim() } });
              setAdding(false);
              setName("");
            }}
            className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-sm bg-ink px-3 text-sm font-medium text-white disabled:opacity-40"
          >
            <Check className="h-4 w-4" /> {twin ? `${t("useCategory")} ${twin.name}` : t("useCategory")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

const noop = () => () => {};

/** iPhones can't share straight to a web app, so point them at a Shortcut that can. */
function ShortcutTip() {
  const t = useT("wisdom");
  const [open, setOpen] = useState(false);
  const shortcutUrl = process.env.NEXT_PUBLIC_IOS_SHORTCUT_URL;
  // False while server-rendering, so the first client render matches; then the real answer.
  const isIos = useSyncExternalStore(noop, () => /iPhone|iPad|iPod/.test(navigator.userAgent), () => false);
  if (!isIos) return null;
  const target = `${window.location.origin}/wisdom/share?text=`;
  return (
    <div className="border-t border-ink/10 pt-4 text-xs text-ink/60">
      <p>{t("iphoneTip")}</p>
      <div className="mt-1.5 flex gap-4">
        {shortcutUrl ? (
          <a href={shortcutUrl} className="font-medium text-ink underline">
            {t("getShortcut")}
          </a>
        ) : null}
        <button onClick={() => setOpen((o) => !o)} className="underline">
          {t("shortcutHowTo")}
        </button>
      </div>
      {open ? <p className="mt-2 leading-relaxed">{t("shortcutSteps", { url: target })}</p> : null}
    </div>
  );
}
