"use client";

import "leaflet/dist/leaflet.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { LayerGroup, Map as LeafletMap, Marker } from "leaflet";
import { Plus, Search, X } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { DKU_CENTER, DKU_DEFAULT_ZOOM } from "@/lib/geo";
import { scorePlace, type CategoryView, type PlaceDraft, type PlaceView } from "@/lib/places";
import { AddPlacePanel } from "./AddPlacePanel";
import { PlaceSheet } from "./PlaceSheet";
import type { Existing } from "./PlaceFinder";

// AMap road tiles: GCJ-02, fast inside mainland China, no key needed for tiles.
const TILE_URL = "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}";

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function pinHtml(color: string, emoji: string | null, size: number) {
  const inner = emoji
    ? `<span style="transform:rotate(45deg);font-size:${Math.round(size * 0.5)}px;line-height:1">${esc(emoji)}</span>`
    : `<span style="width:${Math.round(size * 0.3)}px;height:${Math.round(size * 0.3)}px;border-radius:50%;background:#fff"></span>`;
  return `<span style="display:flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;background:${color};border:2px solid #fff;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.4)">${inner}</span>`;
}

type Mode = { kind: "browse" } | { kind: "place"; id: string } | { kind: "add"; text?: string; query?: string; auto?: boolean };

export function WisdomMap({
  places,
  categories,
  viewerId,
  canModerate,
  initialPlaceId,
  initialAdd,
}: {
  places: PlaceView[];
  categories: CategoryView[];
  viewerId: string | null;
  canModerate: boolean;
  initialPlaceId: string | null;
  /** Opened from the share menu, the iPhone Shortcut or a "?add=" link. */
  initialAdd: { text?: string } | null;
}) {
  const t = useT("wisdom");
  const router = useRouter();
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const layerRef = useRef<LayerGroup | null>(null);
  const draftMarkerRef = useRef<Marker | null>(null);
  const LRef = useRef<typeof import("leaflet") | null>(null);
  const dropModeRef = useRef(false);

  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(() =>
    initialAdd && viewerId
      ? { kind: "add", text: initialAdd.text, auto: Boolean(initialAdd.text) }
      : initialPlaceId
        ? { kind: "place", id: initialPlaceId }
        : { kind: "browse" },
  );
  const [draft, setDraft] = useState<PlaceDraft | null>(null);
  const [existing, setExisting] = useState<Existing>(null);
  const [dropMode, setDropMode] = useState(false);
  const [thumbs, setThumbs] = useState<Record<string, { thumbs: number; thumbedByMe: boolean }>>({});

  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const categoryUse = useMemo(() => {
    const use: Record<string, number> = {};
    for (const p of places) use[p.categoryId] = (use[p.categoryId] ?? 0) + 1;
    return use;
  }, [places]);

  // Places with this session's 👍 changes applied on top of the server's numbers.
  const livePlaces = useMemo(
    () =>
      places.map((p) =>
        p.notes.some((n) => thumbs[n.id])
          ? {
              ...p,
              notes: p.notes
                .map((n) => (thumbs[n.id] ? { ...n, ...thumbs[n.id] } : n))
                .sort((a, b) => b.thumbs - a.thumbs || b.createdAt.localeCompare(a.createdAt)),
            }
          : p,
      ),
    [places, thumbs],
  );

  const q = query.trim();
  const matches = useMemo(() => {
    if (!q) return null;
    return livePlaces
      .map((p) => ({ p, score: scorePlace(p, categoryById.get(p.categoryId)?.name ?? "", q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.p);
  }, [livePlaces, q, categoryById]);

  const visible = useMemo(() => {
    const base = matches ?? livePlaces;
    return activeCategory ? base.filter((p) => p.categoryId === activeCategory) : base;
  }, [matches, livePlaces, activeCategory]);

  const selected = mode.kind === "place" ? livePlaces.find((p) => p.id === mode.id) : undefined;
  const usedCategories = categories.filter((c) => categoryUse[c.id]);

  // Keep ?place=<id> in the address bar so a place can be shared, without a server round trip.
  useEffect(() => {
    const url = new URL(window.location.href);
    const want = mode.kind === "place" ? mode.id : null;
    if (url.searchParams.get("place") === want && !url.searchParams.has("add") && !url.searchParams.has("text")) return;
    url.searchParams.delete("add");
    url.searchParams.delete("text");
    if (want) url.searchParams.set("place", want);
    else url.searchParams.delete("place");
    window.history.replaceState(window.history.state, "", url);
  }, [mode]);

  useEffect(() => {
    dropModeRef.current = dropMode;
    if (el.current) el.current.style.cursor = dropMode ? "crosshair" : "";
  }, [dropMode]);

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !el.current || mapRef.current) return;
      LRef.current = L;
      const map = L.map(el.current, { center: [DKU_CENTER.lat, DKU_CENTER.lng], zoom: DKU_DEFAULT_ZOOM, zoomControl: false });
      // Phones pinch to zoom; on bigger screens the buttons sit top-right, clear of the search and the side panel.
      if (window.matchMedia("(min-width: 640px)").matches) L.control.zoom({ position: "topright" }).addTo(map);
      L.tileLayer(TILE_URL, { subdomains: ["1", "2", "3", "4"], maxZoom: 18, minZoom: 4, attribution: "&copy; AMap" }).addTo(map);
      L.circleMarker([DKU_CENTER.lat, DKU_CENTER.lng], { radius: 6, color: "#15221b", weight: 2, fillColor: "#fff", fillOpacity: 1 })
        .bindTooltip("DKU", { permanent: true, direction: "right", offset: [6, 0], className: "dku-map-label" })
        .addTo(map);
      layerRef.current = L.layerGroup().addTo(map);
      map.on("click", (e) => {
        if (!dropModeRef.current) return;
        setDropMode(false);
        setExisting(null);
        setDraft((d) => ({ name: d?.name ?? "", address: d?.address ?? "", ...d, lat: e.latlng.lat, lng: e.latlng.lng }));
      });
      mapRef.current = map;
      setReady(true);
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  const select = useCallback((id: string) => {
    setMode({ kind: "place", id });
    setSearchFocused(false);
  }, []);

  // Pins.
  useEffect(() => {
    const L = LRef.current;
    const layer = layerRef.current;
    if (!ready || !L || !layer) return;
    layer.clearLayers();
    const selectedId = mode.kind === "place" ? mode.id : null;
    for (const p of visible) {
      const c = categoryById.get(p.categoryId);
      const on = p.id === selectedId;
      const size = on ? 38 : 28;
      const icon = L.divIcon({ className: "", html: pinHtml(c?.color ?? "#52525b", c?.emoji ?? null, size), iconSize: [size, size], iconAnchor: [size / 2, size] });
      L.marker([p.lat, p.lng], { icon, title: p.name, zIndexOffset: on ? 1000 : 0, riseOnHover: true })
        .bindTooltip(esc(p.name), { direction: "top", offset: [0, -size], className: "dku-map-label" })
        .on("click", () => select(p.id))
        .addTo(layer);
    }
  }, [ready, visible, categoryById, mode, select]);

  // A new search or category zooms to what's left.
  const lastFit = useRef("");
  useEffect(() => {
    const L = LRef.current;
    const map = mapRef.current;
    const key = `${q}|${activeCategory ?? ""}`;
    if (!ready || !L || !map || key === lastFit.current || (!q && !activeCategory)) return;
    const id = setTimeout(() => {
      lastFit.current = key;
      if (!visible.length) return;
      if (visible.length === 1) map.flyTo([visible[0].lat, visible[0].lng], Math.max(map.getZoom(), 16));
      else map.flyToBounds(L.latLngBounds(visible.map((p) => [p.lat, p.lng])), { padding: [60, 60], maxZoom: 16 });
    }, 350);
    return () => clearTimeout(id);
  }, [ready, q, activeCategory, visible]);

  // Fly to the selected place.
  const selectedLatLng = selected ? `${selected.lat},${selected.lng}` : null;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !selected) return;
    const zoom = Math.max(map.getZoom(), 16);
    // On phones the sheet covers the bottom of the map, so aim a bit below the place.
    const mobile = window.matchMedia("(max-width: 639px)").matches;
    const target = map.project([selected.lat, selected.lng], zoom).add([mobile ? 0 : -200, mobile ? map.getSize().y * 0.25 : 0]);
    map.flyTo(map.unproject(target, zoom), zoom, { duration: 0.6 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the selection (or its position) changes
  }, [ready, selectedLatLng]);

  // Draft pin while adding: draggable so it can be nudged onto the right door.
  useEffect(() => {
    const L = LRef.current;
    const map = mapRef.current;
    if (!ready || !L || !map) return;
    draftMarkerRef.current?.remove();
    draftMarkerRef.current = null;
    if (mode.kind !== "add" || !draft) return;
    const icon = L.divIcon({ className: "", html: pinHtml("#15221b", null, 34), iconSize: [34, 34], iconAnchor: [17, 34] });
    const m = L.marker([draft.lat, draft.lng], { icon, draggable: !existing, zIndexOffset: 2000 }).addTo(map);
    m.on("dragend", () => {
      const ll = m.getLatLng();
      setDraft((d) => (d ? { ...d, lat: ll.lat, lng: ll.lng } : d));
    });
    draftMarkerRef.current = m;
    if (!map.getBounds().pad(-0.2).contains([draft.lat, draft.lng])) map.flyTo([draft.lat, draft.lng], Math.max(map.getZoom(), 16));
  }, [ready, draft, mode.kind, existing]);

  const closePanel = () => {
    setMode({ kind: "browse" });
    setDraft(null);
    setExisting(null);
    setDropMode(false);
  };

  const startAdd = (seed?: { query?: string }) => {
    setDraft(null);
    setExisting(null);
    setSearchFocused(false);
    setMode({ kind: "add", query: seed?.query });
  };

  const thumb = async (noteId: string) => {
    const note = livePlaces.flatMap((p) => p.notes).find((n) => n.id === noteId);
    if (!note) return;
    setThumbs((s) => ({ ...s, [noteId]: { thumbs: note.thumbs + (note.thumbedByMe ? -1 : 1), thumbedByMe: !note.thumbedByMe } }));
    const res = await fetch(`/api/places/notes/${noteId}/thumb`, { method: "POST" }).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => null) : null;
    setThumbs((s) => ({ ...s, [noteId]: data ?? { thumbs: note.thumbs, thumbedByMe: note.thumbedByMe } }));
  };

  const refresh = () => {
    setThumbs({});
    router.refresh();
  };

  const panelOpen = mode.kind !== "browse";
  const showResults = searchFocused && q.length > 0 && matches !== null;

  return (
    <div className="relative isolate h-[calc(100svh-var(--header-h)-3.5rem-env(safe-area-inset-bottom))] w-full overflow-hidden sm:h-[calc(100svh-var(--header-h))]">
      <div ref={el} className="absolute inset-0 bg-paper-dim" aria-label={t("mapLabel")} />

      {/* Search and category chips */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-[600] sm:right-auto sm:w-[400px]">
        <div className="pointer-events-auto relative" data-tour="wisdom-search">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/45" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches?.[0]) select(matches[0].id);
              if (e.key === "Escape") setSearchFocused(false);
            }}
            type="text"
            enterKeyHint="search"
            autoComplete="off"
            placeholder={t("searchPlaceholder")}
            className="focus-ring h-12 w-full rounded-full border border-ink/10 bg-canvas pl-10 pr-10 text-[15px] shadow-[0_2px_10px_rgba(0,0,0,.15)] placeholder:text-ink/40"
          />
          {query ? (
            <button
              onClick={() => {
                setQuery("");
                lastFit.current = "";
              }}
              aria-label={t("clearSearch")}
              className="focus-ring absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-ink/50 hover:bg-paper hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        {showResults ? (
          <div className="pointer-events-auto mt-2 max-h-[55svh] overflow-y-auto rounded-xl border border-ink/10 bg-canvas shadow-[0_4px_16px_rgba(0,0,0,.15)]">
            {matches.length ? (
              <ul className="divide-y divide-ink/10">
                {matches.slice(0, 30).map((p) => {
                  const c = categoryById.get(p.categoryId);
                  return (
                    <li key={p.id}>
                      <button onMouseDown={(e) => e.preventDefault()} onClick={() => select(p.id)} className="focus-ring flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-paper">
                        <span className="mt-0.5 text-base leading-none" aria-hidden>{c?.emoji ?? "📍"}</span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {p.name}
                            {p.nameZh && p.nameZh !== p.name ? <span className="ml-2 font-normal text-ink/45">{p.nameZh}</span> : null}
                          </span>
                          <span className="block truncate text-xs text-ink/55">{snippet(p, q) ?? c?.name}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="px-4 py-3 text-sm text-ink/55">{t("noMatches", { q })}</p>
            )}
            {viewerId ? (
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => startAdd({ query: q })}
                className="focus-ring flex w-full items-center gap-2 border-t border-ink/10 px-4 py-2.5 text-left text-sm font-medium hover:bg-paper"
              >
                <Plus className="h-4 w-4" /> {t("addQuery", { q })}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="pointer-events-auto -mx-3 mt-2 flex gap-1.5 overflow-x-auto px-3 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
            {usedCategories.length > 1 ? (
              <>
                <Chip on={!activeCategory} onClick={() => setActiveCategory(null)}>
                  {t("all")}
                </Chip>
                {usedCategories.map((c) => (
                  <Chip key={c.id} on={activeCategory === c.id} onClick={() => setActiveCategory(activeCategory === c.id ? null : c.id)}>
                    <span aria-hidden>{c.emoji ?? "📍"}</span> {c.name}
                  </Chip>
                ))}
              </>
            ) : null}
          </div>
        )}
      </div>

      {dropMode ? (
        <div className="absolute inset-x-0 top-0 z-[700] flex items-center justify-center gap-3 bg-ink px-3 py-3 text-sm text-white">
          {t("tapToDrop")}
          <button onClick={() => setDropMode(false)} className="underline">
            {t("cancel")}
          </button>
        </div>
      ) : null}

      {/* Add button */}
      {!panelOpen ? (
        viewerId ? (
          <button
            data-tour="wisdom-add"
            onClick={() => startAdd()}
            className="focus-ring absolute bottom-5 right-4 z-[600] inline-flex items-center gap-2 rounded-full bg-ink px-5 py-3.5 text-sm font-medium text-white shadow-[0_4px_14px_rgba(0,0,0,.3)] hover:bg-ink/85"
          >
            <Plus className="h-5 w-5" /> {t("addPlace")}
          </button>
        ) : (
          <Link
            href="/login?callbackUrl=/wisdom"
            className="focus-ring absolute bottom-5 right-4 z-[600] inline-flex items-center gap-2 rounded-full bg-ink px-5 py-3.5 text-sm font-medium text-white shadow-[0_4px_14px_rgba(0,0,0,.3)]"
          >
            {t("loginToAdd")}
          </Link>
        )
      ) : null}

      {/* Place or add panel: a bottom sheet on phones, a side panel on bigger screens */}
      {panelOpen && !dropMode ? (
        <aside
          className="absolute inset-x-0 bottom-0 z-[650] max-h-[72%] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-ink/10 bg-canvas p-5 shadow-[0_-4px_20px_rgba(0,0,0,.18)] sm:inset-x-auto sm:bottom-3 sm:left-3 sm:top-[7.5rem] sm:max-h-none sm:w-[400px] sm:rounded-2xl sm:border"
          aria-label={mode.kind === "add" ? t("findTitle") : selected?.name}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wide text-ink/45">
              {mode.kind === "add" ? (draft ? t("detailsTitle") : t("findTitle")) : ""}
            </span>
            <button onClick={closePanel} className="focus-ring -m-1 p-1 text-ink/50 hover:text-ink" aria-label={t("close")}>
              <X className="h-5 w-5" />
            </button>
          </div>
          {mode.kind === "add" ? (
            <AddPlacePanel
              draft={draft}
              existing={existing}
              categories={categories}
              categoryUse={categoryUse}
              initialText={mode.text}
              initialQuery={mode.query}
              autoResolve={mode.auto}
              onFound={(d, ex) => {
                setExisting(ex);
                setDraft(d);
              }}
              onDraftChange={setDraft}
              onClearDraft={() => {
                setDraft(null);
                setExisting(null);
              }}
              onDropPin={() => setDropMode(true)}
              onOpenExisting={select}
              onSaved={(id) => {
                setDraft(null);
                setExisting(null);
                setQuery("");
                setActiveCategory(null);
                setMode({ kind: "place", id });
                refresh();
              }}
            />
          ) : selected ? (
            <PlaceSheet
              key={selected.id}
              place={selected}
              category={categoryById.get(selected.categoryId)}
              categories={categories}
              categoryUse={categoryUse}
              viewerId={viewerId}
              canModerate={canModerate}
              onThumb={thumb}
              onChanged={refresh}
              onRemoved={() => {
                closePanel();
                refresh();
              }}
            />
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`focus-ring inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1.5 text-sm shadow-[0_1px_4px_rgba(0,0,0,.12)] ${
        on ? "border-ink bg-ink text-white" : "border-ink/10 bg-canvas text-ink/80 hover:border-ink/40"
      }`}
    >
      {children}
    </button>
  );
}

/** The bit of a note that matched the search, so "taco" shows why a place came up. */
function snippet(p: PlaceView, q: string): string | null {
  const word = q
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !p.name.toLowerCase().includes(w))
    .sort((a, b) => b.length - a.length)
    .find((w) => p.notes.some((n) => n.body.toLowerCase().includes(w)));
  const note = word ? p.notes.find((n) => n.body.toLowerCase().includes(word)) : p.notes[0];
  if (!note) return null;
  if (!word) return note.body;
  const i = note.body.toLowerCase().indexOf(word);
  const start = Math.max(0, i - 30);
  return `${start > 0 ? "…" : ""}${note.body.slice(start, i + word.length + 60)}`;
}
