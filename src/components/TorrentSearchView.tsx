import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Download,
  Film,
  FolderOpen,
  Layers,
  Search,
  Smile,
  Star,
  Tv,
  X,
} from 'lucide-react';
import type { TorrentSearchItem, TorrentSearchResponse } from '../types';
import { apiFetch, readJsonSafe } from '../utils/auth';
import { formatBytes } from '../utils/format';

interface TorrentSearchViewProps {
  initialQuery?: string;
  initialSearchSeq?: number;
  defaultDownloadDir: string;
  mediaDirs: string[];
  filelistConfigured?: boolean;
  onOpenSettings?: () => void;
  onAddedTorrent: () => void;
  onGoToTorrents: () => void;
}

type SearchCategory = 'all' | 'movies' | 'animation' | 'series';

const CATEGORY_OPTIONS: Array<{
  id: SearchCategory;
  label: string;
  icon: typeof Layers;
}> = [
  { id: 'all', label: 'Toate', icon: Layers },
  { id: 'movies', label: 'Film', icon: Clapperboard },
  { id: 'animation', label: 'Desen animat', icon: Smile },
  { id: 'series', label: 'Serial', icon: Tv },
];

const QUICK_PICKS: Array<{
  label: string;
  query: string;
  category: SearchCategory;
  roOnly?: boolean;
}> = [
  { label: 'Desene dublate RO', query: 'dublat', category: 'animation', roOnly: true },
  { label: 'Desene animate populare', query: '', category: 'animation' },
  { label: 'Filme populare', query: '', category: 'movies' },
  { label: 'Frozen', query: 'Frozen', category: 'animation' },
  { label: 'Tom and Jerry', query: 'Tom and Jerry', category: 'animation' },
  { label: 'Dune Part Two', query: 'Dune Part Two', category: 'movies' },
];

export function TorrentSearchView({
  initialQuery = '',
  initialSearchSeq = 0,
  defaultDownloadDir,
  mediaDirs,
  filelistConfigured = false,
  onOpenSettings,
  onAddedTorrent,
  onGoToTorrents,
}: TorrentSearchViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState<SearchCategory>('all');
  const [roAudioOnly, setRoAudioOnly] = useState(false);
  const [targetDir, setTargetDir] = useState(defaultDownloadDir);
  const [showFolderEditor, setShowFolderEditor] = useState(false);
  const [organizeByGenre, setOrganizeByGenre] = useState(true);
  const [qualityFilter, setQualityFilter] = useState<'ALL' | '2160P' | '1080P' | '720P'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');

  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [results, setResults] = useState<TorrentSearchItem[]>([]);
  const [sourcesChecked, setSourcesChecked] = useState<string[]>([]);
  const [filelistWarning, setFilelistWarning] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [addingId, setAddingId] = useState<string | null>(null);
  const [addedDirs, setAddedDirs] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setTargetDir(defaultDownloadDir);
  }, [defaultDownloadDir]);

  const executeSearch = useCallback(
    async (searchText: string, cat: SearchCategory, onlyRoAudio?: boolean) => {
      const trimmed = searchText.trim();
      const useRoOnly = onlyRoAudio ?? roAudioOnly;
      if (!trimmed && cat !== 'movies' && cat !== 'animation' && !(filelistConfigured && useRoOnly)) {
        return;
      }
      setSearching(true);
      setHasSearched(true);
      setSearchError(null);
      setActionError(null);
      setFilelistWarning(null);
      setQualityFilter('ALL');
      setSourceFilter('ALL');
      try {
        const roParam = useRoOnly ? '&roAudioOnly=1' : '';
        const res = await apiFetch(
          `/api/torrents/search?q=${encodeURIComponent(trimmed)}&category=${encodeURIComponent(cat)}${roParam}`,
          { timeoutMs: 18000 },
        );
        const json = await readJsonSafe<TorrentSearchResponse>(res);
        if (!res.ok) throw new Error(json.error || 'Eroare la căutarea pe torrent');
        setResults(json.results || []);
        setSourcesChecked(json.sourcesChecked || []);
        setFilelistWarning(json.filelistWarning || null);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.name === 'AbortError'
              ? 'Căutarea a durat prea mult (timeout). Verifică conexiunea NAS-ului și reîncearcă.'
              : err.message
            : 'Nu s-a putut efectua căutarea';
        setSearchError(msg);
        setResults([]);
      } finally {
        setSearching(false);
      }
    },
    [roAudioOnly, filelistConfigured],
  );

  useEffect(() => {
    if (initialSearchSeq > 0 && initialQuery.trim()) {
      setQuery(initialQuery);
      void executeSearch(initialQuery, category);
    }
  }, [initialQuery, initialSearchSeq, category, executeSearch]);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch(query, category);
  };

  const handleCategoryChange = (nextCat: SearchCategory) => {
    setCategory(nextCat);
    if (query.trim() || nextCat === 'movies' || nextCat === 'animation') {
      void executeSearch(query, nextCat);
    }
  };

  const handleQuickPick = (pickQuery: string, pickCat: SearchCategory, roOnly = false) => {
    setQuery(pickQuery);
    setCategory(pickCat);
    setRoAudioOnly(roOnly);
    void executeSearch(pickQuery, pickCat, roOnly);
  };

  const handleToggleRoAudio = (checked: boolean) => {
    setRoAudioOnly(checked);
    if (hasSearched && (query.trim() || category === 'movies' || category === 'animation' || (filelistConfigured && checked))) {
      void executeSearch(query, category, checked);
    }
  };

  const handleSaveToNas = async (item: TorrentSearchItem) => {
    setAddingId(item.id);
    setActionError(null);
    try {
      const res = await apiFetch('/api/torrents/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          magnet: item.magnet || undefined,
          filelistId: item.filelistId || undefined,
          downloadDir: targetDir.trim() || defaultDownloadDir,
          organizeByGenre,
          genres: item.genres || [],
          coverImage: item.coverImage,
          movieTitle: item.movieTitle || item.title,
          year: item.year,
          rating: item.rating,
          imdb: item.imdb,
        }),
      });
      const json = await readJsonSafe<{ ok?: boolean; savedDir?: string; error?: string }>(res);
      if (!res.ok) throw new Error(json.error || 'Transmission nu a putut porni descărcarea');
      setAddedDirs((prev) => ({
        ...prev,
        [item.id]: json.savedDir || targetDir,
      }));
      onAddedTorrent();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? item.filelistId
            ? err.message
            : `${err.message} (pe NAS326 rulează automat prin Transmission; în previzualizare poți folosi „Magnet”).`
          : 'Eroare Transmission',
      );
    } finally {
      setAddingId(null);
    }
  };

  const handleCopyMagnet = async (item: TorrentSearchItem) => {
    await navigator.clipboard.writeText(item.magnet);
    setCopiedId(item.id);
    setTimeout(() => setCopiedId((curr) => (curr === item.id ? null : curr)), 2000);
  };

  const availableSources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of results) {
      counts.set(r.source, (counts.get(r.source) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
  }, [results]);

  const filteredResults = useMemo(() => {
    return results.filter((r) => {
      if (sourceFilter !== 'ALL' && r.source !== sourceFilter) return false;
      if (qualityFilter !== 'ALL') {
        const text = `${r.quality || ''} ${r.title}`.toUpperCase();
        if (qualityFilter === '2160P') {
          if (!text.includes('2160P') && !text.includes('4K')) return false;
        } else if (!text.includes(qualityFilter)) {
          return false;
        }
      }
      return true;
    });
  }, [results, qualityFilter, sourceFilter]);

  const folderShortcuts = useMemo(() => {
    const list = new Set<string>([defaultDownloadDir, ...mediaDirs]);
    return Array.from(list).filter(Boolean);
  }, [defaultDownloadDir, mediaDirs]);

  const shortTargetName = targetDir.split('/').filter(Boolean).pop() || targetDir;

  const leadPoster = query.trim() ? results[0]?.coverImage : undefined;
  const leadGenres = query.trim() ? results[0]?.genres : undefined;
  const leadMovieTitle = query.trim() ? results[0]?.movieTitle : undefined;
  const leadYear = query.trim() ? results[0]?.year : undefined;
  const leadRating = query.trim() ? results[0]?.rating : undefined;

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="border-b border-white/10 pb-4 sm:pb-5">
        <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-slate-100">
          Caută Filme & Desene Animate
        </h1>
        <p className="mt-1 text-xs sm:text-sm text-slate-400">
          Alege categoria și salvează direct pe NAS, cu copertă și organizare automată pe gen.
        </p>
      </div>

      {/* Friendly Search & 1-Tap Category Form */}
      <form
        onSubmit={handleFormSubmit}
        className="space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-5"
      >
        {/* 1-tap Category Selector */}
        <div>
          <span className="mb-2 block text-xs font-medium text-slate-400">
            Ce cauți?
          </span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {CATEGORY_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = category === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleCategoryChange(opt.id)}
                  className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg px-3 py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'border border-white/10 bg-[#0b0f17] text-slate-300 hover:bg-white/5 hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Search Input + Submit */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ex. Frozen, Dune Part Two, Tom and Jerry..."
              className="min-h-[46px] sm:min-h-[42px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] py-2.5 pl-10 pr-10 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Golește căutarea"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={
              searching ||
              (!query.trim() &&
                category !== 'movies' &&
                category !== 'animation' &&
                !(filelistConfigured && roAudioOnly))
            }
            className="inline-flex min-h-[46px] sm:min-h-[42px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap sm:w-auto"
          >
            <Search className="h-4 w-4" />
            {searching ? 'Se caută...' : 'Caută acum'}
          </button>
        </div>

        {/* Compact NAS Save Preferences */}
        <div className="space-y-3 border-t border-white/10 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-slate-300 min-w-0">
              <FolderOpen className="h-4 w-4 text-amber-400 shrink-0" />
              <span className="truncate">
                Salvare în <strong className="text-slate-100">{shortTargetName}</strong>
                {organizeByGenre ? ' · așezate pe gen' : ''}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowFolderEditor((v) => !v)}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap"
            >
              <span>Schimbă folder</span>
              {showFolderEditor ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          {showFolderEditor && (
            <div className="space-y-2.5 rounded-xl bg-[#0b0f17] p-3 border border-white/10">
              <div className="flex flex-wrap items-center gap-2">
                {folderShortcuts.map((dir) => {
                  const shortName = dir.split('/').filter(Boolean).pop() || dir;
                  const isSelected = targetDir === dir;
                  return (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setTargetDir(dir)}
                      className={`min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
                        isSelected
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'border border-white/10 bg-[#121824] text-slate-300 hover:text-slate-100'
                      }`}
                    >
                      {shortName}
                    </button>
                  );
                })}
              </div>
              <input
                type="text"
                value={targetDir}
                onChange={(e) => setTargetDir(e.target.value)}
                className="font-mono-tabular min-h-[44px] sm:min-h-[40px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-h-[44px] sm:min-h-[36px] cursor-pointer items-center gap-2.5 text-xs text-slate-300 select-none">
              <input
                type="checkbox"
                checked={organizeByGenre}
                onChange={(e) => setOrganizeByGenre(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-[#0b0f17] accent-amber-500 shrink-0"
              />
              <span>
                Așază automat pe gen (ex. <code className="font-mono-tabular text-amber-400">Cinema/Animație</code>) cu copertă lângă film
              </span>
            </label>

            <label className="flex min-h-[40px] sm:min-h-[34px] cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-1.5 text-xs text-slate-200 select-none">
              <input
                type="checkbox"
                checked={roAudioOnly}
                onChange={(e) => handleToggleRoAudio(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-[#121824] accent-emerald-500 shrink-0"
              />
              <span>Doar dublat / audio RO</span>
            </label>
          </div>
        </div>
      </form>

      {!filelistConfigured && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#121824] px-4 py-2.5 text-xs text-slate-300">
          <span>
            Pentru <strong className="text-slate-100">desene animate dublate în română</strong> de pe <strong className="text-amber-300">FileList.io</strong>, adaugă Username și Passkey (nu parola) în Setări.
          </span>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 whitespace-nowrap"
            >
              Configurează FileList
            </button>
          )}
        </div>
      )}

      {filelistWarning && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          {filelistWarning}
        </div>
      )}

      {actionError && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          {actionError}
        </div>
      )}

      {searchError && (
        <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          {searchError}
        </div>
      )}

      {/* Matched movie banner with poster & genres */}
      {hasSearched && !searching && (leadPoster || leadMovieTitle) && results.length > 0 && (
        <div className="flex items-center gap-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4">
          {leadPoster ? (
            <img
              src={leadPoster}
              alt={leadMovieTitle || query}
              className="h-24 w-16 shrink-0 rounded-lg border border-white/10 object-cover bg-[#0b0f17]"
            />
          ) : (
            <div className="flex h-24 w-16 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#0b0f17] text-slate-500">
              <Film className="h-6 w-6" />
            </div>
          )}
          <div className="min-w-0 space-y-1">
            <div className="font-display text-base sm:text-lg font-semibold text-slate-100">
              {leadMovieTitle || query}
              {leadYear ? ` (${leadYear})` : ''}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
              {leadGenres && leadGenres.length > 0 && (
                <span className="text-amber-300 font-medium">{leadGenres.join(' · ')}</span>
              )}
              {typeof leadRating === 'number' && leadRating > 0 && (
                <span className="font-mono-tabular inline-flex items-center gap-1 text-slate-300">
                  · <Star className="h-3 w-3 fill-amber-400 text-amber-400" /> {leadRating.toFixed(1)}
                </span>
              )}
            </div>
            {organizeByGenre && leadGenres && leadGenres[0] && (
              <div className="font-mono-tabular truncate text-xs text-slate-500">
                Salvare: {shortTargetName}/{leadGenres[0]}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Results Header + Site & Quality Filters */}
      {hasSearched && !searching && (
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="text-xs text-slate-400">
            <span className="font-mono-tabular font-semibold text-slate-200">
              {filteredResults.length}
            </span>{' '}
            rezultate
            {sourcesChecked.length > 0 ? ` din ${sourcesChecked.join(', ')}` : ''}
          </div>

          {results.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {availableSources.length > 1 && (
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  className="min-h-[44px] sm:min-h-[36px] w-full sm:w-auto rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3 py-1.5 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                >
                  <option value="ALL">Toate site-urile ({results.length})</option>
                  {availableSources.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {(['ALL', '2160P', '1080P', '720P'] as const).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setQualityFilter(q)}
                    className={`min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      qualityFilter === q
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'border border-white/10 bg-[#121824] text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    {q === 'ALL' ? 'Toate' : q === '2160P' ? '4K' : q.toLowerCase()}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Results list */}
      {searching ? (
        <div className="space-y-3">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-28 animate-pulse rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824]"
            />
          ))}
        </div>
      ) : hasSearched && filteredResults.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-8 sm:p-10 text-center">
          <p className="text-sm text-slate-300">
            Nu am găsit rezultate pentru filtrele alese.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {roAudioOnly
              ? 'Debifează „Doar dublat / audio RO” pentru a vedea și rezultatele din sursele internaționale (cu subtitrare RO).'
              : 'Încearcă titlul original în engleză sau selectează „Toate site-urile”.'}
          </p>
        </div>
      ) : !hasSearched ? (
        <div className="space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-5 sm:p-7">
          <div>
            <p className="text-sm font-medium text-slate-200">
              Începe rapid cu o categorie sau scrie un titlu mai sus:
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Căutăm simultan pe FileList.io (dacă e configurat), YTS, Knaben (1337x, TorrentGalaxy, RARBG), Torrents-CSV și The Pirate Bay.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {QUICK_PICKS.map((pick) => (
              <button
                key={pick.label}
                type="button"
                onClick={() => handleQuickPick(pick.query, pick.category, Boolean(pick.roOnly))}
                className="min-h-[44px] sm:min-h-[38px] rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-amber-300 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10"
              >
                {pick.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="divide-y divide-white/10 overflow-hidden rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824]">
          {filteredResults.map((item) => {
            const savedFolder = addedDirs[item.id];
            const isAdded = Boolean(savedFolder);
            const isAdding = addingId === item.id;
            const isCopied = copiedId === item.id;
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between gap-3.5 p-4 transition-colors hover:bg-white/[0.02] sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="flex min-w-0 items-start sm:items-center gap-3.5 sm:gap-4">
                  {item.coverImage ? (
                    <img
                      src={item.coverImage}
                      alt={item.movieTitle || item.title}
                      loading="lazy"
                      className="h-20 w-14 sm:h-16 sm:w-11 shrink-0 rounded-lg sm:rounded-md border border-white/10 object-cover bg-[#0b0f17]"
                    />
                  ) : (
                    <div className="flex h-20 w-14 sm:h-16 sm:w-11 shrink-0 items-center justify-center rounded-lg sm:rounded-md border border-white/10 bg-[#0b0f17] text-slate-500">
                      <Film className="h-5 w-5" />
                    </div>
                  )}

                  <div className="min-w-0 space-y-1">
                    <div
                      className="line-clamp-2 sm:line-clamp-1 break-words text-sm font-semibold leading-snug text-slate-100"
                      title={item.title}
                    >
                      {item.title}
                    </div>
                    <div className="font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                      <span className={item.source === 'FileList' ? 'text-amber-300 font-semibold' : 'text-slate-200'}>
                        {item.source}
                      </span>
                      {item.audioRo && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          Audio RO
                        </span>
                      )}
                      {item.freeleech && (
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                          FreeLeech
                        </span>
                      )}
                      {item.quality && <span>· {item.quality}</span>}
                      {item.genres && item.genres.length > 0 && (
                        <span>· {item.genres.slice(0, 2).join(', ')}</span>
                      )}
                      <span>· {item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : 'Dimensiune necunoscută'}</span>
                      <span className={item.seeders > 10 ? 'text-emerald-400' : 'text-amber-400'}>
                        · {item.seeders} seed
                      </span>
                      <span className="hidden sm:inline">· {item.leechers} peer</span>
                    </div>
                  </div>
                </div>

                <div className="flex w-full sm:w-auto shrink-0 items-center gap-2">
                  {item.magnet ? (
                    <button
                      type="button"
                      onClick={() => void handleCopyMagnet(item)}
                      title="Copiază link Magnet"
                      className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-white/5 whitespace-nowrap"
                    >
                      {isCopied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {isCopied ? 'Copiat' : 'Magnet'}
                    </button>
                  ) : (
                    <span className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-[11px] text-slate-400 whitespace-nowrap">
                      Tracker privat
                    </span>
                  )}

                  {isAdded ? (
                    <button
                      type="button"
                      onClick={onGoToTorrents}
                      title={`Salvat în ${savedFolder}`}
                      className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 whitespace-nowrap"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Salvat · Vezi în Torrente
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isAdding}
                      onClick={() => void handleSaveToNas(item)}
                      className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {isAdding ? 'Se trimite...' : 'Salvează pe NAS'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
