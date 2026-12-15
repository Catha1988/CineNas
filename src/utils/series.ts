import type { MediaItem } from '../types';
import { getSavedProgress } from './format';

export type LibrarySortMode = 'name-asc' | 'name-desc' | 'newest' | 'size-desc' | 'size-asc';
export type LibraryTypeFilter = 'ALL' | 'MOVIES' | 'SERIES';
export type SeriesSortMode = 'episode-asc' | 'episode-desc' | 'name-asc' | 'name-desc';

export interface ParsedEpisodeInfo {
  isSeries: boolean;
  seriesTitle: string;
  seriesKey: string;
  season: number;
  episode: number;
  episodeCode: string;
  episodeTitle: string;
}

export interface SeriesEpisode {
  item: MediaItem;
  season: number;
  episode: number;
  episodeCode: string;
  episodeTitle: string;
  displayLabel: string;
}

export interface SeriesFolder {
  kind: 'series';
  key: string;
  title: string;
  episodes: SeriesEpisode[];
  seasons: number[];
  totalSize: number;
  latestMtimeMs: number;
  genres: string[];
  year?: number;
  rating?: number;
  posterUrl?: string;
  rootLabels: string[];
  subtitledCount: number;
  resumeEpisode: SeriesEpisode;
  resumePercent: number;
}

export interface MovieEntry {
  kind: 'movie';
  key: string;
  item: MediaItem;
}

export type LibraryEntry = SeriesFolder | MovieEntry;

function trimPunctuation(text: string): string {
  return text
    .replace(/^[\s\-–—:._|]+/, '')
    .replace(/[\s\-–—:._|]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function cleanSeriesTitle(raw: string): string {
  return trimPunctuation(
    raw
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\((?:19|20)\d{2}\)/g, ' ')
      .replace(/\b(?:seasons?|sezoane(?:le)?|sezon(?:ul)?)\s*\d+(?:\s*[-–—to]+\s*\d+)?\b.*$/i, '')
      .replace(/\bS\d{1,2}\s*[-–—]\s*S?\d{1,2}\b.*$/i, '')
      .replace(/\b(?:complete(?:\s+series)?|integral(?:a)?)\b.*$/i, '')
      .replace(/\b(?:19|20)\d{2}\b\s*$/i, ''),
  );
}

function deriveSeriesTitleFromFolder(folder: string): string {
  const parts = folder
    .split(/[\\/]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  // Skip generic season / subs subfolders at the tail
  let idx = parts.length - 1;
  while (
    idx > 0 &&
    /^(?:season|sezon(?:ul)?|s)\s*0*\d{1,2}$/i.test(parts[idx])
  ) {
    idx--;
  }
  return cleanSeriesTitle(parts[idx]);
}

export function formatEpisodeCode(season: number, episode: number): string {
  const s = String(Math.max(1, season)).padStart(2, '0');
  const e = String(Math.max(0, episode)).padStart(2, '0');
  return `S${s}E${e}`;
}

export function parseEpisodeInfo(item: MediaItem): ParsedEpisodeInfo {
  const rawTitle = (item.title || item.filename.replace(/\.[^.]+$/, '')).trim();
  const rawBase = item.filename.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim();

  const tryMatch = (source: string): {
    before: string;
    season: number;
    episode: number;
    after: string;
  } | null => {
    // 1. S01E02 / S1E2 / S01.E02 / S01E02-E03
    const mSxxExx = source.match(
      /^(.*?)\bS(\d{1,2})[\s._-]*E(\d{1,3})(?:[\s._-]*-?[\s._-]*E\d{1,3})?\b(.*)$/i,
    );
    if (mSxxExx) {
      return {
        before: mSxxExx[1],
        season: Number(mSxxExx[2]),
        episode: Number(mSxxExx[3]),
        after: mSxxExx[4],
      };
    }

    // 2. Season 1 Episode 2 / Sezonul 1 Episodul 2
    const mSeasonEp = source.match(
      /^(.*?)\b(?:Season|Sezonul|Sezon)\s*(\d{1,2})\s*[-–—._,\s]*(?:Episode|Episodul|Episod|Ep\.?)\s*(\d{1,3})\b(.*)$/i,
    );
    if (mSeasonEp) {
      return {
        before: mSeasonEp[1],
        season: Number(mSeasonEp[2]),
        episode: Number(mSeasonEp[3]),
        after: mSeasonEp[4],
      };
    }

    // 3. 1x02 / 02x14 (avoid video dimensions like 1920x1080 or 16x9)
    const mNxNN = source.match(/^(.*?)\b(\d{1,2})x(\d{2,3})\b(.*)$/i);
    if (mNxNN) {
      const s = Number(mNxNN[2]);
      const e = Number(mNxNN[3]);
      if (s >= 1 && s <= 40 && e >= 1 && e <= 250) {
        return {
          before: mNxNN[1],
          season: s,
          episode: e,
          after: mNxNN[4],
        };
      }
    }

    // 4. Episode 05 / Episodul 05 / Ep 05
    const mEpOnly = source.match(
      /^(.*?)\b(?:Episode|Episodul|Episod|Ep\.?)\s*(\d{1,3})\b(.*)$/i,
    );
    if (mEpOnly) {
      const ep = Number(mEpOnly[2]);
      if (ep >= 1 && ep <= 500) {
        return {
          before: mEpOnly[1],
          season: 1,
          episode: ep,
          after: mEpOnly[3],
        };
      }
    }

    // 5. Folder ends with "Season X" and filename starts with episode number "01 - Title"
    const folderSeason = item.folder.match(/(?:^|[\\/])(?:season|sezon(?:ul)?|s)\s*0*(\d{1,2})$/i);
    if (folderSeason) {
      const mNumLead = source.match(/^(?:E|Ep\.?\s*)?(\d{1,3})(?:\s*[-–—.]\s*(.*))?$/i);
      if (mNumLead) {
        const ep = Number(mNumLead[1]);
        if (ep >= 1 && ep <= 250) {
          return {
            before: '',
            season: Number(folderSeason[1]),
            episode: ep,
            after: mNumLead[2] || '',
          };
        }
      }
    }

    return null;
  };

  const match = tryMatch(rawTitle) || tryMatch(rawBase);
  if (!match) {
    return {
      isSeries: false,
      seriesTitle: rawTitle,
      seriesKey: rawTitle.toLowerCase(),
      season: 0,
      episode: 0,
      episodeCode: '',
      episodeTitle: '',
    };
  }

  let seriesTitle = cleanSeriesTitle(match.before);
  if (!seriesTitle || seriesTitle.length < 2) {
    seriesTitle = deriveSeriesTitleFromFolder(item.folder) || 'Serial';
  }
  const episodeTitle = trimPunctuation(match.after);
  const season = Math.max(1, match.season || 1);
  const episode = Math.max(0, match.episode || 0);
  const seriesKey =
    seriesTitle
      .toLowerCase()
      .replace(/&/g, ' and ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() || seriesTitle.toLowerCase();

  return {
    isSeries: true,
    seriesTitle,
    seriesKey,
    season,
    episode,
    episodeCode: formatEpisodeCode(season, episode),
    episodeTitle,
  };
}

export function compareNamesRo(a: string, b: string): number {
  return a.localeCompare(b, 'ro', { numeric: true, sensitivity: 'base' });
}

export function buildLibraryEntries(items: MediaItem[]): LibraryEntry[] {
  const seriesMap = new Map<
    string,
    {
      title: string;
      episodes: SeriesEpisode[];
      genreCounts: Map<string, number>;
      posterCounts: Map<string, number>;
      yearCounts: Map<number, number>;
      ratingSum: number;
      ratingCount: number;
      rootLabels: Set<string>;
    }
  >();
  const movies: MovieEntry[] = [];

  for (const item of items) {
    const parsed = parseEpisodeInfo(item);
    if (!parsed.isSeries) {
      movies.push({
        kind: 'movie',
        key: `movie:${item.id}`,
        item,
      });
      continue;
    }

    let bucket = seriesMap.get(parsed.seriesKey);
    if (!bucket) {
      bucket = {
        title: parsed.seriesTitle,
        episodes: [],
        genreCounts: new Map<string, number>(),
        posterCounts: new Map<string, number>(),
        yearCounts: new Map<number, number>(),
        ratingSum: 0,
        ratingCount: 0,
        rootLabels: new Set<string>(),
      };
      seriesMap.set(parsed.seriesKey, bucket);
    }

    const displayLabel = parsed.episodeTitle
      ? `${parsed.episodeCode} · ${parsed.episodeTitle}`
      : parsed.episodeCode;

    bucket.episodes.push({
      item,
      season: parsed.season,
      episode: parsed.episode,
      episodeCode: parsed.episodeCode,
      episodeTitle: parsed.episodeTitle,
      displayLabel,
    });
    bucket.rootLabels.add(item.rootLabel);
    if (item.posterUrl) {
      bucket.posterCounts.set(item.posterUrl, (bucket.posterCounts.get(item.posterUrl) || 0) + 1);
    }
    if (item.year) {
      bucket.yearCounts.set(item.year, (bucket.yearCounts.get(item.year) || 0) + 1);
    }
    if (typeof item.rating === 'number' && item.rating > 0) {
      bucket.ratingSum += item.rating;
      bucket.ratingCount++;
    }
    for (const g of item.genres || []) {
      bucket.genreCounts.set(g, (bucket.genreCounts.get(g) || 0) + 1);
    }
  }

  const seriesEntries: SeriesFolder[] = [];
  for (const [key, bucket] of seriesMap.entries()) {
    const sortedAsc = [...bucket.episodes].sort(
      (a, b) =>
        a.season - b.season ||
        a.episode - b.episode ||
        compareNamesRo(a.item.title, b.item.title),
    );
    const seasons = Array.from(new Set(sortedAsc.map((e) => e.season))).sort((a, b) => a - b);
    const genres = Array.from(bucket.genreCounts.entries())
      .sort((a, b) => b[1] - a[1] || compareNamesRo(a[0], b[0]))
      .map(([g]) => g);
    const posterUrl = Array.from(bucket.posterCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    const year = Array.from(bucket.yearCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    const rating =
      bucket.ratingCount > 0
        ? Math.round((bucket.ratingSum / bucket.ratingCount) * 10) / 10
        : undefined;

    let totalSize = 0;
    let latestMtimeMs = 0;
    let subtitledCount = 0;
    let resumeEpisode = sortedAsc[0];
    let resumePercent = 0;

    for (const ep of sortedAsc) {
      totalSize += ep.item.size || 0;
      if (ep.item.mtimeMs > latestMtimeMs) latestMtimeMs = ep.item.mtimeMs;
      if (ep.item.subtitles.length > 0) subtitledCount++;
      const prog = getSavedProgress(ep.item.id);
      if (prog && prog.duration > 0) {
        const pct = Math.min(100, Math.round((prog.time / prog.duration) * 100));
        if (pct > 2 && pct < 98) {
          resumeEpisode = ep;
          resumePercent = pct;
        }
      }
    }

    seriesEntries.push({
      kind: 'series',
      key: `series:${key}`,
      title: bucket.title,
      episodes: sortedAsc,
      seasons,
      totalSize,
      latestMtimeMs,
      genres,
      year,
      rating,
      posterUrl,
      rootLabels: Array.from(bucket.rootLabels),
      subtitledCount,
      resumeEpisode,
      resumePercent,
    });
  }

  return [...seriesEntries, ...movies];
}

export function getEntryTitle(entry: LibraryEntry): string {
  return entry.kind === 'series' ? entry.title : entry.item.title;
}

export function getEntrySize(entry: LibraryEntry): number {
  return entry.kind === 'series' ? entry.totalSize : entry.item.size;
}

export function getEntryMtime(entry: LibraryEntry): number {
  return entry.kind === 'series' ? entry.latestMtimeMs : entry.item.mtimeMs;
}

export function getEntryGenres(entry: LibraryEntry): string[] {
  return entry.kind === 'series' ? entry.genres : entry.item.genres || [];
}

export function sortLibraryEntries(entries: LibraryEntry[], sortMode: LibrarySortMode): LibraryEntry[] {
  const copy = [...entries];
  copy.sort((a, b) => {
    switch (sortMode) {
      case 'name-asc':
        return compareNamesRo(getEntryTitle(a), getEntryTitle(b));
      case 'name-desc':
        return compareNamesRo(getEntryTitle(b), getEntryTitle(a));
      case 'newest':
        return (
          getEntryMtime(b) - getEntryMtime(a) ||
          compareNamesRo(getEntryTitle(a), getEntryTitle(b))
        );
      case 'size-desc':
        return (
          getEntrySize(b) - getEntrySize(a) ||
          compareNamesRo(getEntryTitle(a), getEntryTitle(b))
        );
      case 'size-asc':
        return (
          getEntrySize(a) - getEntrySize(b) ||
          compareNamesRo(getEntryTitle(a), getEntryTitle(b))
        );
      default:
        return compareNamesRo(getEntryTitle(a), getEntryTitle(b));
    }
  });
  return copy;
}

export function sortSeriesEpisodes(
  episodes: SeriesEpisode[],
  sortMode: SeriesSortMode,
): SeriesEpisode[] {
  const copy = [...episodes];
  copy.sort((a, b) => {
    switch (sortMode) {
      case 'episode-asc':
        return (
          a.season - b.season ||
          a.episode - b.episode ||
          compareNamesRo(a.item.title, b.item.title)
        );
      case 'episode-desc':
        return (
          b.season - a.season ||
          b.episode - a.episode ||
          compareNamesRo(b.item.title, a.item.title)
        );
      case 'name-asc':
        return (
          compareNamesRo(a.episodeTitle || a.item.title, b.episodeTitle || b.item.title) ||
          a.season - b.season ||
          a.episode - b.episode
        );
      case 'name-desc':
        return (
          compareNamesRo(b.episodeTitle || b.item.title, a.episodeTitle || a.item.title) ||
          a.season - b.season ||
          a.episode - b.episode
        );
      default:
        return a.season - b.season || a.episode - b.episode;
    }
  });
  return copy;
}
