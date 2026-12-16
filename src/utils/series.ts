import type { MediaItem } from '../types';
import { getSavedProgress } from './format';

export interface SeriesEpisode {
  item: MediaItem;
  season: number;
  episode: number;
  episodeCode: string;
  episodeTitle: string;
}

export interface SeriesFolder {
  kind: 'series';
  key: string;
  title: string;
  folderLabel: string;
  rootLabel: string;
  posterUrl?: string;
  year?: number;
  rating?: number;
  genres: string[];
  overview?: string;
  seasons: number[];
  episodes: SeriesEpisode[];
  totalSize: number;
  subtitledCount: number;
  resumeEpisode: SeriesEpisode;
  resumePercent: number;
  latestMtimeMs: number;
}

export interface MovieEntry {
  kind: 'movie';
  item: MediaItem;
}

export type LibraryEntry = SeriesFolder | MovieEntry;
export type LibrarySortMode = 'name-asc' | 'name-desc' | 'newest' | 'size-desc' | 'size-asc';
export type LibraryTypeFilter = 'ALL' | 'MOVIES' | 'SERIES';
export type SeriesSortMode = 'episode-asc' | 'episode-desc' | 'name-asc' | 'name-desc';

const roCollator = new Intl.Collator('ro', { sensitivity: 'base', numeric: true });

export function compareNamesRo(a: string, b: string): number {
  return roCollator.compare(a, b);
}

const GENERIC_SERIES_BUCKETS = new Set([
  'cinema',
  'video',
  'videos',
  'filme',
  'film',
  'movies',
  'movie',
  'seriale',
  'series',
  'tv',
  'tv shows',
  'desene',
  'anime',
  'animatie',
  'animație',
  'actiune',
  'acțiune',
  'aventura',
  'aventură',
  'comedie',
  'drama',
  'dramă',
  'thriller',
  'crima',
  'crimă',
  'documentar',
  'fantezie',
  'horror',
  'mister',
  'romantic',
  'sf',
  'istoric',
  'familie',
  'muzical',
  'sport',
  'razboi',
  'război',
  'western',
  'biografie',
  'downloads',
  'torrents',
  'noi',
  'diverse',
  'hd',
  '4k',
]);

function normalizeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&/g, ' and ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\(\d{4}\)/g, '')
    .replace(/\b(19\d\d|20\d\d)\b/g, '')
    .replace(/\b(?:seasons?|sezoane(?:le)?|sezon(?:ul)?)\s*\d+(?:\s*[-–—to]+\s*\d+)?\b/gi, '')
    .replace(/\b(?:complete(?:\s+series)?|integral(?:a)?)\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function cleanSeriesTitle(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19|20)\d{2}\)/g, ' ')
    .replace(/\b(?:seasons?|sezoane(?:le)?|sezon(?:ul)?)\s*\d+(?:\s*[-–—to]+\s*\d+)?\b.*$/i, '')
    .replace(/\bS\d{1,2}\s*[-–—]\s*S?\d{1,2}\b.*$/i, '')
    .replace(/\b(?:complete(?:\s+series)?|integral(?:a)?)\b.*$/i, '')
    .replace(/\b(?:19|20)\d{2}\b\s*$/i, '')
    .replace(/^[\s\-–—:._|]+|[\s\-–—:._|]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatEpisodeCode(season: number, episode: number): string {
  return `S${String(Math.max(1, season)).padStart(2, '0')}E${String(Math.max(1, episode)).padStart(2, '0')}`;
}

function isSeasonSegment(segment: string): number | null {
  const m = segment.trim().match(/^(?:season|sezon(?:ul)?|s)\s*0*(\d{1,2})$/i);
  return m ? Math.max(1, Number(m[1])) : null;
}

function isGenericFolderSegment(segment: string): boolean {
  const clean = segment
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim();
  return !clean || GENERIC_SERIES_BUCKETS.has(clean);
}

function getShowFolderInfo(item: MediaItem): {
  showFolderPath: string;
  showFolderName: string;
  folderSeason?: number;
  hasDedicatedShowFolder: boolean;
} {
  const parts = item.folder.split(/[\\/]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) {
    return { showFolderPath: '', showFolderName: '', hasDedicatedShowFolder: false };
  }

  let idx = parts.length - 1;
  let folderSeason: number | undefined;
  const lastSeason = isSeasonSegment(parts[idx]);
  if (lastSeason !== null && idx > 1) {
    folderSeason = lastSeason;
    idx--;
  }

  const candidate = parts[idx] || '';
  if (!candidate || isGenericFolderSegment(candidate)) {
    return { showFolderPath: '', showFolderName: '', folderSeason, hasDedicatedShowFolder: false };
  }

  return {
    showFolderPath: parts.slice(0, idx + 1).join('/'),
    showFolderName: cleanSeriesTitle(candidate) || candidate,
    folderSeason,
    hasDedicatedShowFolder: true,
  };
}

function extractTrailingEpisodeTitle(rawTail: string): string {
  return rawTail
    .replace(/^[\s\-–—:._|]+/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function parseEpisodeInfo(item: MediaItem): {
  isSeries: boolean;
  seriesTitle: string;
  seriesKey: string;
  season: number;
  episode: number;
  episodeCode: string;
  episodeTitle: string;
} {
  const folderInfo = getShowFolderInfo(item);
  const title = item.title.trim();

  // 1. S01E02 / S01.E02 / S1 E2
  const mSxxExx = title.match(
    /^(.*?)\bS(\d{1,2})[\s._-]*E(\d{1,3})(?:[\s._-]*-?[\s._-]*E\d{1,3})?\b(.*)$/i,
  );
  if (mSxxExx) {
    const season = Math.max(1, Number(mSxxExx[2]));
    const episode = Math.max(1, Number(mSxxExx[3]));
    const rawSeries = cleanSeriesTitle(mSxxExx[1]) || folderInfo.showFolderName || title;
    const epTitle = extractTrailingEpisodeTitle(mSxxExx[4]);
    return {
      isSeries: true,
      seriesTitle: rawSeries,
      seriesKey: normalizeKey(rawSeries) || rawSeries.toLowerCase(),
      season,
      episode,
      episodeCode: formatEpisodeCode(season, episode),
      episodeTitle: epTitle || title,
    };
  }

  // 2. Season 1 Episode 02 / Sezonul 2 Episodul 5
  const mSeasonEp = title.match(
    /^(.*?)\b(?:Season|Sezonul|Sezon)\s*(\d{1,2})\s*[-–—._,\s]*(?:Episode|Episodul|Episod|Ep\.?)\s*(\d{1,3})\b(.*)$/i,
  );
  if (mSeasonEp) {
    const season = Math.max(1, Number(mSeasonEp[2]));
    const episode = Math.max(1, Number(mSeasonEp[3]));
    const rawSeries = cleanSeriesTitle(mSeasonEp[1]) || folderInfo.showFolderName || title;
    const epTitle = extractTrailingEpisodeTitle(mSeasonEp[4]);
    return {
      isSeries: true,
      seriesTitle: rawSeries,
      seriesKey: normalizeKey(rawSeries) || rawSeries.toLowerCase(),
      season,
      episode,
      episodeCode: formatEpisodeCode(season, episode),
      episodeTitle: epTitle || title,
    };
  }

  // 3. 1x02 / 02x14
  const mNxNN = title.match(/^(.*?)\b(\d{1,2})x(\d{2,3})\b(.*)$/i);
  if (mNxNN && Number(mNxNN[2]) <= 40 && Number(mNxNN[3]) <= 250) {
    const season = Math.max(1, Number(mNxNN[2]));
    const episode = Math.max(1, Number(mNxNN[3]));
    const rawSeries = cleanSeriesTitle(mNxNN[1]) || folderInfo.showFolderName || title;
    const epTitle = extractTrailingEpisodeTitle(mNxNN[4]);
    return {
      isSeries: true,
      seriesTitle: rawSeries,
      seriesKey: normalizeKey(rawSeries) || rawSeries.toLowerCase(),
      season,
      episode,
      episodeCode: formatEpisodeCode(season, episode),
      episodeTitle: epTitle || title,
    };
  }

  // 4. Episode 05 / Episodul 5 / Ep. 05 / standalone E05
  const mEp =
    title.match(/^(.*?)\b(?:Episode|Episodul|Episod|Ep\.?)\s*0*(\d{1,3})\b(.*)$/i) ||
    title.match(/^(.*?)\bE0*(\d{1,3})\b(.*)$/i);
  if (mEp && Number(mEp[2]) <= 999) {
    const season = folderInfo.folderSeason || 1;
    const episode = Math.max(1, Number(mEp[2]));
    const rawSeries = cleanSeriesTitle(mEp[1]) || folderInfo.showFolderName || title;
    const epTitle = extractTrailingEpisodeTitle(mEp[3]);
    return {
      isSeries: true,
      seriesTitle: rawSeries,
      seriesKey: normalizeKey(rawSeries) || rawSeries.toLowerCase(),
      season,
      episode,
      episodeCode: formatEpisodeCode(season, episode),
      episodeTitle: epTitle || title,
    };
  }

  // 5. Anime / numbered inside dedicated show folder:
  //    "Show - 01 Title", "Show [01]", "01 - Title", "01. Title", or Part 1 / Partea 1
  if (folderInfo.hasDedicatedShowFolder) {
    const mLeadingNum = title.match(/^(?:Ep\.?\s*)?0*(\d{1,3})(?:\s*[-–—._)\]]+\s*|\s+)(.+)$/i);
    const mTrailingDashNum = title.match(/^(.+?)\s+[-–—]\s+0*(\d{1,3})(?:\s+(.*))?$/);
    const mBracketNum = title.match(/^(.+?)\s*[\[(#]\s*0*(\d{1,3})\s*[\])]?(.*)$/);

    if (mLeadingNum && Number(mLeadingNum[1]) >= 1 && Number(mLeadingNum[1]) <= 999) {
      const season = folderInfo.folderSeason || 1;
      const episode = Number(mLeadingNum[1]);
      return {
        isSeries: true,
        seriesTitle: folderInfo.showFolderName,
        seriesKey: normalizeKey(folderInfo.showFolderName) || folderInfo.showFolderName.toLowerCase(),
        season,
        episode,
        episodeCode: formatEpisodeCode(season, episode),
        episodeTitle: extractTrailingEpisodeTitle(mLeadingNum[2]) || title,
      };
    }

    if (mTrailingDashNum && Number(mTrailingDashNum[2]) >= 1 && Number(mTrailingDashNum[2]) <= 999) {
      const season = folderInfo.folderSeason || 1;
      const episode = Number(mTrailingDashNum[2]);
      const rawSeries = cleanSeriesTitle(mTrailingDashNum[1]) || folderInfo.showFolderName;
      const epTitle = extractTrailingEpisodeTitle(mTrailingDashNum[3] || '');
      return {
        isSeries: true,
        seriesTitle: rawSeries,
        seriesKey: normalizeKey(rawSeries) || rawSeries.toLowerCase(),
        season,
        episode,
        episodeCode: formatEpisodeCode(season, episode),
        episodeTitle: epTitle || title,
      };
    }

    if (
      mBracketNum &&
      Number(mBracketNum[2]) >= 1 &&
      Number(mBracketNum[2]) <= 999 &&
      !/^(?:19|20)\d{2}$/.test(mBracketNum[2])
    ) {
      const season = folderInfo.folderSeason || 1;
      const episode = Number(mBracketNum[2]);
      const rawSeries = cleanSeriesTitle(mBracketNum[1]) || folderInfo.showFolderName;
      return {
        isSeries: true,
        seriesTitle: rawSeries,
        seriesKey: normalizeKey(rawSeries) || rawSeries.toLowerCase(),
        season,
        episode,
        episodeCode: formatEpisodeCode(season, episode),
        episodeTitle: extractTrailingEpisodeTitle(mBracketNum[3] || '') || title,
      };
    }
  }

  return {
    isSeries: false,
    seriesTitle: title,
    seriesKey: normalizeKey(title),
    season: 1,
    episode: 1,
    episodeCode: '',
    episodeTitle: title,
  };
}

export function buildLibraryEntries(items: MediaItem[]): LibraryEntry[] {
  const seriesMap = new Map<
    string,
    {
      key: string;
      titleCounts: Map<string, number>;
      folderLabels: string[];
      rootLabel: string;
      episodes: SeriesEpisode[];
    }
  >();
  const singleMovies: MediaItem[] = [];
  const folderKeySet = new Map<string, string>(); // showFolderPath -> seriesKey

  const addEpisodeToGroup = (
    groupKey: string,
    seriesTitle: string,
    folderLabel: string,
    rootLabel: string,
    ep: SeriesEpisode,
  ) => {
    let group = seriesMap.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        titleCounts: new Map(),
        folderLabels: [],
        rootLabel,
        episodes: [],
      };
      seriesMap.set(groupKey, group);
    }
    group.titleCounts.set(seriesTitle, (group.titleCounts.get(seriesTitle) || 0) + 1);
    group.folderLabels.push(folderLabel);
    group.episodes.push(ep);
  };

  // Pass 1: explicit episode-named items + index show folder keys
  const pass1Remaining: Array<{ item: MediaItem; folderInfo: ReturnType<typeof getShowFolderInfo> }> = [];

  for (const item of items) {
    const info = parseEpisodeInfo(item);
    const folderInfo = getShowFolderInfo(item);
    if (info.isSeries && info.seriesKey) {
      addEpisodeToGroup(info.seriesKey, info.seriesTitle, item.folder, item.rootLabel, {
        item,
        season: info.season,
        episode: info.episode,
        episodeCode: info.episodeCode,
        episodeTitle: info.episodeTitle,
      });
      if (folderInfo.hasDedicatedShowFolder && folderInfo.showFolderPath) {
        folderKeySet.set(folderInfo.showFolderPath.toLowerCase(), info.seriesKey);
      }
    } else {
      pass1Remaining.push({ item, folderInfo });
    }
  }

  // Pass 2: ANY dedicated show folder with >= 2 remaining videos (or Season subfolder,
  // or belonging to an already-detected series folder) groups automatically into ONE series folder!
  const remainingByFolder = new Map<string, typeof pass1Remaining>();
  for (const entry of pass1Remaining) {
    const { item, folderInfo } = entry;
    const folderLower = folderInfo.showFolderPath.toLowerCase();
    const matchedPass1Key = folderLower ? folderKeySet.get(folderLower) : undefined;
    if (matchedPass1Key) {
      const season = folderInfo.folderSeason || 1;
      const fallbackIdx = (seriesMap.get(matchedPass1Key)?.episodes.length || 0) + 1;
      addEpisodeToGroup(
        matchedPass1Key,
        folderInfo.showFolderName || item.title,
        item.folder,
        item.rootLabel,
        {
          item,
          season,
          episode: fallbackIdx,
          episodeCode: formatEpisodeCode(season, fallbackIdx),
          episodeTitle: item.title,
        },
      );
      continue;
    }

    if (folderInfo.hasDedicatedShowFolder && folderLower) {
      const bucket = remainingByFolder.get(folderLower) || [];
      bucket.push(entry);
      remainingByFolder.set(folderLower, bucket);
    } else {
      singleMovies.push(item);
    }
  }

  for (const entries of remainingByFolder.values()) {
    const hasSeasonFolder = entries.some((e) => typeof e.folderInfo.folderSeason === 'number');
    if (entries.length >= 2 || hasSeasonFolder) {
      const sorted = [...entries].sort((a, b) => compareNamesRo(a.item.title, b.item.title));
      const repFolder = sorted[0].folderInfo;
      const seriesTitle = repFolder.showFolderName || sorted[0].item.title;
      const seriesKey = normalizeKey(seriesTitle) || seriesTitle.toLowerCase();
      const seasonCounters = new Map<number, number>();

      for (const { item, folderInfo } of sorted) {
        const season = folderInfo.folderSeason || 1;
        const nextEp = (seasonCounters.get(season) || 0) + 1;
        seasonCounters.set(season, nextEp);
        addEpisodeToGroup(seriesKey, seriesTitle, item.folder, item.rootLabel, {
          item,
          season,
          episode: nextEp,
          episodeCode: formatEpisodeCode(season, nextEp),
          episodeTitle: item.title,
        });
      }
    } else {
      for (const { item } of entries) {
        singleMovies.push(item);
      }
    }
  }

  const out: LibraryEntry[] = [];

  for (const group of seriesMap.values()) {
    // Only collapse to a single movie card if it has 1 file AND isn't inside a Season folder
    if (group.episodes.length === 1 && !/\b(?:season|sezon|s0?\d)/i.test(group.folderLabels[0] || '')) {
      singleMovies.push(group.episodes[0].item);
      continue;
    }

    const sortedEpisodes = [...group.episodes].sort(
      (a, b) =>
        a.season - b.season ||
        a.episode - b.episode ||
        compareNamesRo(a.item.filename, b.item.filename),
    );

    const title =
      Array.from(group.titleCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ||
      sortedEpisodes[0].item.title;

    const seasons = Array.from(new Set(sortedEpisodes.map((e) => e.season))).sort((a, b) => a - b);

    const posterCounts = new Map<string, number>();
    const genresSet = new Set<string>();
    let year: number | undefined;
    let rating: number | undefined;
    let overview: string | undefined;
    let totalSize = 0;
    let subtitledCount = 0;
    let latestMtimeMs = 0;

    let bestResumeEpisode = sortedEpisodes[0];
    let bestResumePercent = 0;
    let bestResumeUpdatedAt = -1;

    for (const ep of sortedEpisodes) {
      const it = ep.item;
      totalSize += it.size;
      if (it.mtimeMs > latestMtimeMs) latestMtimeMs = it.mtimeMs;
      if (it.subtitles.length > 0) subtitledCount++;
      if (it.posterUrl) posterCounts.set(it.posterUrl, (posterCounts.get(it.posterUrl) || 0) + 1);
      for (const g of it.genres || []) genresSet.add(g);
      if (!year && it.year) year = it.year;
      if (!rating && it.rating) rating = it.rating;
      if (!overview && it.overview) overview = it.overview;

      const prog = getSavedProgress(it.id);
      if (prog && prog.duration > 0) {
        const pct = Math.min(100, Math.round((prog.time / prog.duration) * 100));
        if (pct > 1 && pct < 98 && prog.updatedAt > bestResumeUpdatedAt) {
          bestResumeUpdatedAt = prog.updatedAt;
          bestResumeEpisode = ep;
          bestResumePercent = pct;
        }
      }
    }

    const posterUrl = Array.from(posterCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];

    out.push({
      kind: 'series',
      key: group.key,
      title,
      folderLabel: group.folderLabels[0] || group.rootLabel,
      rootLabel: group.rootLabel,
      posterUrl,
      year,
      rating,
      genres: Array.from(genresSet),
      overview,
      seasons,
      episodes: sortedEpisodes,
      totalSize,
      subtitledCount,
      resumeEpisode: bestResumeEpisode,
      resumePercent: bestResumePercent,
      latestMtimeMs,
    });
  }

  for (const movie of singleMovies) {
    out.push({ kind: 'movie', item: movie });
  }

  return out;
}

export function getEntryTitle(entry: LibraryEntry): string {
  return entry.kind === 'series' ? entry.title : entry.item.title;
}

export function getEntryGenres(entry: LibraryEntry): string[] {
  return entry.kind === 'series' ? entry.genres : entry.item.genres || [];
}

export function getEntrySize(entry: LibraryEntry): number {
  return entry.kind === 'series' ? entry.totalSize : entry.item.size;
}

export function getEntryMtime(entry: LibraryEntry): number {
  return entry.kind === 'series' ? entry.latestMtimeMs : entry.item.mtimeMs;
}

export function sortLibraryEntries(entries: LibraryEntry[], mode: LibrarySortMode): LibraryEntry[] {
  return [...entries].sort((a, b) => {
    switch (mode) {
      case 'name-desc':
        return compareNamesRo(getEntryTitle(b), getEntryTitle(a));
      case 'newest':
        return getEntryMtime(b) - getEntryMtime(a) || compareNamesRo(getEntryTitle(a), getEntryTitle(b));
      case 'size-desc':
        return getEntrySize(b) - getEntrySize(a) || compareNamesRo(getEntryTitle(a), getEntryTitle(b));
      case 'size-asc':
        return getEntrySize(a) - getEntrySize(b) || compareNamesRo(getEntryTitle(a), getEntryTitle(b));
      case 'name-asc':
      default:
        return compareNamesRo(getEntryTitle(a), getEntryTitle(b));
    }
  });
}

export function sortSeriesEpisodes(episodes: SeriesEpisode[], mode: SeriesSortMode): SeriesEpisode[] {
  return [...episodes].sort((a, b) => {
    switch (mode) {
      case 'episode-desc':
        return b.season - a.season || b.episode - a.episode || compareNamesRo(b.episodeTitle, a.episodeTitle);
      case 'name-asc':
        return compareNamesRo(a.episodeTitle, b.episodeTitle);
      case 'name-desc':
        return compareNamesRo(b.episodeTitle, a.episodeTitle);
      case 'episode-asc':
      default:
        return a.season - b.season || a.episode - b.episode || compareNamesRo(a.episodeTitle, b.episodeTitle);
    }
  });
}
