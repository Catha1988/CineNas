import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

dotenv.config();

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'cinenas-config.json');
const AUTH_FILE = path.join(DATA_DIR, 'cinenas-auth.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'cinenas-sessions.json');
const BIN_DIR = path.join(DATA_DIR, 'bin');
const METADATA_FILE = path.join(DATA_DIR, 'media-metadata.json');
const POSTER_CACHE_DIR = path.join(DATA_DIR, 'posters');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v']);
const BROWSER_PLAYABLE_EXTS = new Set(['.mp4', '.webm', '.m4v', '.mov']);
const SUB_EXTS = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub']);
const POSTER_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
const IGNORED_DIRS = new Set(['Downloads', '.PKG', '.system', '.media', 'lost+found', 'backup-mtd', 'node_modules', '.git']);

const GENRE_RO_MAP: Record<string, string> = {
  action: 'Acțiune',
  'action & adventure': 'Acțiune',
  adventure: 'Aventură',
  animation: 'Animație',
  anime: 'Animație',
  cartoons: 'Animație',
  children: 'Animație',
  kids: 'Animație',
  biography: 'Biografie',
  comedy: 'Comedie',
  crime: 'Crimă',
  documentary: 'Documentar',
  drama: 'Dramă',
  family: 'Familie',
  fantasy: 'Fantezie',
  history: 'Istoric',
  horror: 'Horror',
  music: 'Muzical',
  musical: 'Muzical',
  mystery: 'Mister',
  romance: 'Romantic',
  'sci-fi': 'SF',
  'sci-fi & fantasy': 'SF',
  'science fiction': 'SF',
  sport: 'Sport',
  thriller: 'Thriller',
  war: 'Război',
  western: 'Western',
};

const KNOWN_RO_GENRES = new Set(Object.values(GENRE_RO_MAP));

function translateGenre(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  const mapped = GENRE_RO_MAP[clean.toLowerCase()];
  if (mapped) return mapped;
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\(\d{4}\)/g, '')
    .replace(/\b(19\d\d|20\d\d)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface StoredMovieMeta {
  title: string;
  year?: number;
  rating?: number;
  genres: string[];
  posterUrl?: string;
  overview?: string;
  imdb?: string;
  updatedAt: number;
}

let metadataStoreCache: { mtimeMs: number; size: number; data: Record<string, StoredMovieMeta> } | null = null;

function loadMetadataStore(): Record<string, StoredMovieMeta> {
  try {
    const stat = fs.statSync(METADATA_FILE);
    if (
      metadataStoreCache &&
      metadataStoreCache.mtimeMs === stat.mtimeMs &&
      metadataStoreCache.size === stat.size
    ) {
      return metadataStoreCache.data;
    }
    const parsed = JSON.parse(fs.readFileSync(METADATA_FILE, 'utf8')) as Record<string, StoredMovieMeta>;
    metadataStoreCache = { mtimeMs: stat.mtimeMs, size: stat.size, data: parsed };
    return parsed;
  } catch {
    metadataStoreCache = null;
  }
  return {};
}

function saveMetadataStore(store: Record<string, StoredMovieMeta>): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(METADATA_FILE, JSON.stringify(store, null, 2), 'utf8');
  metadataStoreCache = null;
  invalidateLibraryCache();
}

function extractYearFromText(text: string): number | undefined {
  const m = text.match(/\b(19\d\d|20\d\d)\b/);
  return m ? Number(m[1]) : undefined;
}

function normalizeSeriesKey(raw: string): string {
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

const GENERIC_SERIES_BUCKETS_SERVER = new Set([
  'cinema', 'video', 'videos', 'filme', 'film', 'movies', 'movie',
  'seriale', 'series', 'tv', 'tv shows', 'desene', 'anime',
  'animatie', 'actiune', 'aventura', 'comedie', 'drama', 'thriller',
  'crima', 'documentar', 'fantezie', 'horror', 'mister', 'romantic',
  'sf', 'istoric', 'familie', 'muzical', 'sport', 'razboi', 'western',
  'biografie', 'downloads', 'torrents', 'noi', 'diverse', 'hd', '4k',
]);

function isGenericFolderServer(segment: string): boolean {
  const clean = segment
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim();
  return !clean || GENERIC_SERIES_BUCKETS_SERVER.has(clean);
}

function getShowFolderInfoServer(folderLabel: string): {
  showFolderPath: string;
  showFolderName: string;
  folderSeason?: number;
  hasDedicatedShowFolder: boolean;
} {
  const parts = folderLabel.split(/[\\/]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) {
    return { showFolderPath: '', showFolderName: '', hasDedicatedShowFolder: false };
  }
  let idx = parts.length - 1;
  let folderSeason: number | undefined;
  const sm = parts[idx].match(/^(?:season|sezon(?:ul)?|s)\s*0*(\d{1,2})$/i);
  if (sm && idx > 1) {
    folderSeason = Math.max(1, Number(sm[1]));
    idx--;
  }
  const candidate = parts[idx] || '';
  if (!candidate || isGenericFolderServer(candidate)) {
    return { showFolderPath: '', showFolderName: '', folderSeason, hasDedicatedShowFolder: false };
  }
  return {
    showFolderPath: parts.slice(0, idx + 1).join('/'),
    showFolderName: cleanSeriesTitleServer(candidate) || candidate,
    folderSeason,
    hasDedicatedShowFolder: true,
  };
}

function cleanSeriesTitleServer(raw: string): string {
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

function extractServerSeriesInfo(title: string, folderLabel: string): {
  isSeries: boolean;
  seriesTitle: string;
  seriesKey: string;
} {
  const folderInfo = getShowFolderInfoServer(folderLabel);
  const mSxxExx = title.match(
    /^(.*?)\bS(\d{1,2})[\s._-]*E(\d{1,3})(?:[\s._-]*-?[\s._-]*E\d{1,3})?\b/i,
  );
  const mSeasonEp = title.match(
    /^(.*?)\b(?:Season|Sezonul|Sezon)\s*(\d{1,2})\s*[-–—._,\s]*(?:Episode|Episodul|Episod|Ep\.?)\s*(\d{1,3})\b/i,
  );
  const mNxNN = title.match(/^(.*?)\b(\d{1,2})x(\d{2,3})\b/i);
  const mEp =
    title.match(/^(.*?)\b(?:Episode|Episodul|Episod|Ep\.?)\s*0*(\d{1,3})\b/i) ||
    title.match(/^(.*?)\bE0*(\d{1,3})\b/i);

  let matchedBefore: string | null = null;
  if (mSxxExx) matchedBefore = mSxxExx[1];
  else if (mSeasonEp) matchedBefore = mSeasonEp[1];
  else if (mNxNN && Number(mNxNN[2]) <= 40 && Number(mNxNN[3]) <= 250) matchedBefore = mNxNN[1];
  else if (mEp && Number(mEp[2]) <= 999) matchedBefore = mEp[1];
  else if (folderInfo.hasDedicatedShowFolder) {
    const mLeadingNum = title.match(/^(?:Ep\.?\s*)?0*(\d{1,3})(?:\s*[-–—._)\]]+\s*|\s+)(.+)$/i);
    const mTrailingDashNum = title.match(/^(.+?)\s+[-–—]\s+0*(\d{1,3})(?:\s+.*)?$/);
    const mBracketNum = title.match(/^(.+?)\s*[\[(#]\s*0*(\d{1,3})\s*[\])]?/);
    if (mLeadingNum && Number(mLeadingNum[1]) >= 1 && Number(mLeadingNum[1]) <= 999) {
      matchedBefore = '';
    } else if (mTrailingDashNum && Number(mTrailingDashNum[2]) >= 1 && Number(mTrailingDashNum[2]) <= 999) {
      matchedBefore = mTrailingDashNum[1];
    } else if (
      mBracketNum &&
      Number(mBracketNum[2]) >= 1 &&
      Number(mBracketNum[2]) <= 999 &&
      !/^(?:19|20)\d{2}$/.test(mBracketNum[2])
    ) {
      matchedBefore = mBracketNum[1];
    }
  }

  if (matchedBefore === null) {
    return {
      isSeries: false,
      seriesTitle: title,
      seriesKey: normalizeSeriesKey(title) || normalizeTitleKey(title),
    };
  }

  let seriesTitle = cleanSeriesTitleServer(matchedBefore);
  if (!seriesTitle || seriesTitle.length < 2) {
    seriesTitle = folderInfo.showFolderName || title;
  }
  const seriesKey = normalizeSeriesKey(seriesTitle) || seriesTitle.toLowerCase();
  return { isSeries: true, seriesTitle, seriesKey };
}

const TITLE_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'season',
  'movie',
  'film',
  'part',
  'of',
  'in',
  'on',
  'to',
  'at',
  'by',
]);

function normalizeTitlePlain(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^the\s+/i, '')
    .trim();
}

function extractTitleTokens(s: string): string[] {
  const raw = s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 || /^\d+$/.test(t));
  const filtered = raw.filter((t) => !TITLE_STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : raw;
}

function scoreTitleMatch(
  query: string,
  candidate: string,
  yearHint?: number,
  candidateYear?: number,
): number {
  const qPlain = normalizeTitlePlain(query);
  const cPlain = normalizeTitlePlain(candidate);
  if (!qPlain || !cPlain) return -1;

  const qTokens = extractTitleTokens(query);
  const cTokensArr = extractTitleTokens(candidate);
  const cTokens = new Set(cTokensArr);
  if (qTokens.length === 0 || cTokens.size === 0) return -1;

  let hits = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) hits++;
  }
  const queryCoverage = hits / qTokens.length;
  const candidateCoverage = hits / cTokens.size;

  // Reject single-word unrelated candidates (e.g. "Steps" for "The Fantastic Four First Steps")
  if (cTokens.size === 1 && qTokens.length >= 2) return -1;
  // Require strong coverage of the query title words
  if (qTokens.length === 1) {
    if (hits !== 1) return -1;
  } else if (queryCoverage < 0.6) {
    return -1;
  }
  // Reject candidates packed with unrelated extra words unless the full query matches
  if (candidateCoverage < 0.5 && queryCoverage < 1) {
    return -1;
  }

  let score = Math.round(queryCoverage * 400 + candidateCoverage * 300);
  if (qPlain === cPlain) {
    score = 1000;
  } else if (cPlain.startsWith(qPlain) || qPlain.startsWith(cPlain)) {
    score += 100;
  }

  if (yearHint && candidateYear) {
    const diff = Math.abs(yearHint - candidateYear);
    if (diff === 0) score += 180;
    else if (diff === 1) score += 80;
    else if (diff >= 2) score -= 220;
  }
  return score;
}

function isReasonableTitleMatch(query: string, candidate: string): boolean {
  return scoreTitleMatch(query, candidate) >= 380;
}

function buildSearchCandidates(rawTitle: string): string[] {
  const base = rawTitle
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/^[A-Z0-9]{2,6}\d[-_]+/i, '')
    .replace(/\(?\b(?:19\d\d|20\d\d)\b\)?/g, ' ')
    .replace(
      /\b(vintage|audio|recording\d*|remastered|uncut|extended|directors?\s*cut|complete|series|hybrid|imax|remux|uhd|dv|dovi|dolby|vision|atmos|hdr10p|hdr10\+|hdr10|hdr|ddp[\d.]*|dd[\d.]*|eac3|truehd|flac)\b/gi,
      ' ',
    )
    .replace(/[._]+/g, ' ')
    .replace(/[()]+/g, ' ')
    .replace(/\s*[-–—]+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const out: string[] = [];
  const push = (val: string) => {
    const clean = val.trim();
    if (clean.length >= 2 && !out.includes(clean)) {
      out.push(clean);
    }
  };

  push(base);
  const noPrefix = base.replace(/^(?:i'm|i am|the)\s+/i, '');
  push(noPrefix);
  if (base.includes(':')) {
    push(base.split(':')[0]);
  }
  const words = base.split(/\s+/).filter(Boolean);
  // Only drop trailing words gradually, never down to a single generic word for multi-word titles
  if (words.length >= 5) {
    push(words.slice(0, 4).join(' '));
  }
  if (words.length >= 4) {
    push(words.slice(0, 3).join(' '));
  }
  return out;
}

async function lookupCinemetaMetadata(
  query: string,
  imdbId?: string,
  category: string = 'all',
  yearHint?: number,
): Promise<StoredMovieMeta | null> {
  const cleanQuery = query
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(?\b(19\d\d|20\d\d)\b\)?.*$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/[()]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim() || query.trim();
  if (!cleanQuery && !imdbId) return null;
  const effectiveYearHint = yearHint || extractYearFromText(query);

  try {
    let targetImdb = imdbId && /^tt\d+$/i.test(imdbId) ? imdbId : '';
    let targetType: 'movie' | 'series' = category === 'series' ? 'series' : 'movie';
    let fallbackPoster = '';
    let fallbackName = cleanQuery;
    let fallbackYear: number | undefined;

    if (!targetImdb) {
      const catalogTypes: Array<'movie' | 'series'> =
        category === 'series'
          ? ['series']
          : category === 'movies'
            ? ['movie']
            : ['movie', 'series'];

      for (const cType of catalogTypes) {
        const searchUrl = `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(cleanQuery)}.json`;
        const sRes = await fetch(searchUrl, { signal: AbortSignal.timeout(4500) });
        if (!sRes.ok) continue;
        const sJson = (await sRes.json()) as {
          metas?: Array<{ imdb_id?: string; id?: string; name?: string; poster?: string; releaseInfo?: string }>;
        };
        const scoredMetas: Array<{
          m: NonNullable<typeof sJson.metas>[number];
          score: number;
          candYear?: number;
        }> = [];
        for (const m of sJson.metas || []) {
          if (!m.name) continue;
          const ym = String(m.releaseInfo || '').match(/\d{4}/);
          const candYear = ym ? Number(ym[0]) : undefined;
          const score = scoreTitleMatch(cleanQuery, m.name, effectiveYearHint, candYear);
          if (score >= 380) {
            scoredMetas.push({ m, score, candYear });
          }
        }
        scoredMetas.sort((a, b) => b.score - a.score);
        const first = scoredMetas[0]?.m;
        if (first) {
          targetImdb = first.imdb_id || first.id || '';
          targetType = cType;
          fallbackPoster = first.poster || '';
          fallbackName = first.name || cleanQuery;
          if (scoredMetas[0]?.candYear) fallbackYear = scoredMetas[0].candYear;
          break;
        }
      }
    }

    if (targetImdb && /^tt\d+$/i.test(targetImdb)) {
      const mRes = await fetch(
        `https://v3-cinemeta.strem.io/meta/${targetType}/${encodeURIComponent(targetImdb)}.json`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (mRes.ok) {
        const mJson = (await mRes.json()) as {
          meta?: {
            name?: string;
            year?: string | number;
            releaseInfo?: string;
            imdbRating?: string | number;
            genre?: string[];
            genres?: string[];
            poster?: string;
            description?: string;
          };
        };
        const m = mJson.meta;
        if (m) {
          const rawGenres = Array.isArray(m.genre) ? m.genre : Array.isArray(m.genres) ? m.genres : [];
          const genres = Array.from(new Set(rawGenres.map(translateGenre).filter(Boolean)));
          const ym = String(m.year || m.releaseInfo || '').match(/\d{4}/);
          const ratingNum = Number(m.imdbRating);
          return {
            title: m.name || fallbackName,
            year: ym ? Number(ym[0]) : fallbackYear,
            rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum : undefined,
            genres,
            posterUrl: m.poster || fallbackPoster || undefined,
            overview: m.description || undefined,
            imdb: targetImdb,
            updatedAt: Date.now(),
          };
        }
      }
    }

    if (fallbackPoster) {
      return {
        title: fallbackName,
        year: fallbackYear,
        genres: [],
        posterUrl: fallbackPoster,
        imdb: targetImdb || undefined,
        updatedAt: Date.now(),
      };
    }
  } catch {
    // metadata lookup is best-effort
  }
  return null;
}

async function lookupImdbSuggestMetadata(
  query: string,
  preferSeries: boolean,
  yearHint?: number,
): Promise<StoredMovieMeta | null> {
  const clean = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!clean) return null;
  const firstChar = clean[0];
  try {
    const res = await fetch(
      `https://v3.sg.media-imdb.com/suggestion/${encodeURIComponent(firstChar)}/${encodeURIComponent(clean)}.json`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 CineNAS/1.0' },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      d?: Array<{
        id?: string;
        l?: string;
        y?: number;
        qid?: string;
        q?: string;
        i?: { imageUrl?: string };
      }>;
    };
    const allowedQids = preferSeries
      ? new Set(['tvSeries', 'tvMiniSeries', 'tvShort', 'tvSpecial', 'movie', 'tvMovie'])
      : new Set(['movie', 'tvMovie', 'video', 'short', 'tvSeries', 'tvMiniSeries', 'tvSpecial']);
    const scored: Array<{ row: NonNullable<typeof json.d>[number]; score: number }> = [];
    for (const row of json.d || []) {
      if (!row.id || !/^tt\d+$/i.test(row.id) || !row.l || !row.i?.imageUrl) continue;
      if (row.qid && !allowedQids.has(row.qid)) continue;
      let score = scoreTitleMatch(query, row.l, yearHint, row.y);
      if (score < 380) continue;
      const isTv = row.qid === 'tvSeries' || row.qid === 'tvMiniSeries';
      if (preferSeries && isTv) score += 60;
      if (!preferSeries && (row.qid === 'movie' || row.qid === 'tvMovie')) score += 60;
      scored.push({ row, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0]?.row;
    if (!best?.i?.imageUrl || !best.l) return null;
    // Upscale Amazon/IMDb poster cleanly (~600px wide) without downloading huge 4K JPEGs on 512MB RAM NAS
    const posterUrl = best.i.imageUrl.replace(/\._V1_.*\.(jpg|jpeg|png)$/i, '._V1_UX600_.$1');
    return {
      title: best.l,
      year: typeof best.y === 'number' && best.y > 1900 ? best.y : undefined,
      genres: [],
      posterUrl,
      imdb: best.id,
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

async function lookupTvMazeMetadata(
  query: string,
  yearHint?: number,
): Promise<StoredMovieMeta | null> {
  try {
    const res = await fetch(
      `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`,
      { signal: AbortSignal.timeout(4500) },
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{
      score?: number;
      show?: {
        name?: string;
        genres?: string[];
        premiered?: string;
        rating?: { average?: number | null };
        image?: { original?: string; medium?: string } | null;
        summary?: string | null;
        externals?: { imdb?: string | null };
      };
    }>;
    const scored = rows
      .map((r) => {
        if (!r.show?.name) return null;
        const ym = String(r.show.premiered || '').match(/\d{4}/);
        const candYear = ym ? Number(ym[0]) : undefined;
        let score = scoreTitleMatch(query, r.show.name, yearHint, candYear);
        if (score < 380) return null;
        if (r.show.image?.original || r.show.image?.medium) score += 40;
        return { show: r.show, score };
      })
      .filter((x): x is { show: NonNullable<(typeof rows)[number]['show']>; score: number } => Boolean(x))
      .sort((a, b) => b.score - a.score);

    const show = scored[0]?.show;
    if (!show || !show.name) return null;

    const genres = Array.from(
      new Set((show.genres || []).map(translateGenre).filter(Boolean)),
    );
    if (genres.length === 0) genres.push('Animație');
    const ym = String(show.premiered || '').match(/\d{4}/);
    const overview = show.summary
      ? show.summary.replace(/<[^>]+>/g, ' ').replace(/\s{2,}/g, ' ').trim()
      : undefined;

    return {
      title: show.name,
      year: ym ? Number(ym[0]) : undefined,
      rating:
        typeof show.rating?.average === 'number' && show.rating.average > 0
          ? show.rating.average
          : undefined,
      genres,
      posterUrl: show.image?.original || show.image?.medium || undefined,
      overview,
      imdb: show.externals?.imdb || undefined,
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

async function lookupItunesMetadata(
  query: string,
  preferSeries: boolean,
  yearHint?: number,
): Promise<StoredMovieMeta | null> {
  const entities = preferSeries ? ['tvShow', 'movie'] : ['movie', 'tvShow'];
  for (const media of entities) {
    try {
      const res = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=${media}&limit=10`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        results?: Array<{
          collectionName?: string;
          trackName?: string;
          artworkUrl100?: string;
          primaryGenreName?: string;
          releaseDate?: string;
          longDescription?: string;
          shortDescription?: string;
        }>;
      };
      const scored = (json.results || [])
        .map((r) => {
          const candidateName = (r.collectionName || r.trackName || '')
            .replace(/,\s*Season\s*\d+.*$/i, '')
            .trim();
          if (!candidateName || !r.artworkUrl100) return null;
          const ym = String(r.releaseDate || '').match(/\d{4}/);
          const candYear = ym ? Number(ym[0]) : undefined;
          const score = scoreTitleMatch(query, candidateName, yearHint, candYear);
          if (score < 380) return null;
          return { row: r, candidateName, candYear, score };
        })
        .filter((x): x is { row: NonNullable<typeof json.results>[number]; candidateName: string; candYear: number | undefined; score: number } => Boolean(x))
        .sort((a, b) => b.score - a.score);
      const best = scored[0];
      if (!best) continue;

      const genre = best.row.primaryGenreName ? translateGenre(best.row.primaryGenreName) : '';
      return {
        title: best.candidateName,
        year: best.candYear,
        genres: genre ? [genre] : [],
        posterUrl: best.row.artworkUrl100?.replace(/100x100bb/i, '600x600bb'),
        overview: best.row.longDescription || best.row.shortDescription || undefined,
        updatedAt: Date.now(),
      };
    } catch {
      // try next entity
    }
  }
  return null;
}

async function lookupWikipediaMetadata(query: string): Promise<StoredMovieMeta | null> {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=6&prop=pageimages|extracts&piprop=thumbnail&pithumbsize=600&exintro=1&explaintext=1&format=json`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'CineNAS/1.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            thumbnail?: { source?: string };
            extract?: string;
            index?: number;
          }
        >;
      };
    };
    const pages = Object.values(json.query?.pages || {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99),
    );
    const match = pages.find(
      (p) => p.title && p.thumbnail?.source && isReasonableTitleMatch(query, p.title),
    );
    if (!match || !match.thumbnail?.source) return null;

    const ym = String(match.extract || '').match(/\b(19\d\d|20\d\d)\b/);
    return {
      title: match.title || query,
      year: ym ? Number(ym[1]) : undefined,
      genres: [],
      posterUrl: match.thumbnail.source,
      overview: match.extract ? match.extract.slice(0, 320) : undefined,
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

async function lookupExpandedMetadata(
  rawTitle: string,
  preferSeries: boolean,
  yearHint?: number,
): Promise<StoredMovieMeta | null> {
  const fullCleanTitle = cleanMovieTitle(rawTitle);
  const candidates = buildSearchCandidates(fullCleanTitle);
  const acceptMeta = (meta: StoredMovieMeta | null): StoredMovieMeta | null => {
    if (!meta?.posterUrl) return null;
    if (meta.title && scoreTitleMatch(fullCleanTitle, meta.title, yearHint, meta.year) < 380) {
      return null;
    }
    return meta;
  };
  for (const q of candidates) {
    if (preferSeries) {
      const tv = acceptMeta(await lookupTvMazeMetadata(q, yearHint));
      if (tv) return tv;
      const cmSeries = acceptMeta(await lookupCinemetaMetadata(q, undefined, 'series', yearHint));
      if (cmSeries) return cmSeries;
      const imdb = acceptMeta(await lookupImdbSuggestMetadata(q, true, yearHint));
      if (imdb) return imdb;
      const itunes = acceptMeta(await lookupItunesMetadata(q, true, yearHint));
      if (itunes) return itunes;
    } else {
      const cm = acceptMeta(await lookupCinemetaMetadata(q, undefined, 'all', yearHint));
      if (cm) return cm;
      const imdb = acceptMeta(await lookupImdbSuggestMetadata(q, false, yearHint));
      if (imdb) return imdb;
      const tv = acceptMeta(await lookupTvMazeMetadata(q, yearHint));
      if (tv) return tv;
      const itunes = acceptMeta(await lookupItunesMetadata(q, false, yearHint));
      if (itunes) return itunes;
    }
    const wiki = acceptMeta(await lookupWikipediaMetadata(q));
    if (wiki) return wiki;
  }
  return null;
}

async function resolveMetadataWithWorkingPoster(
  rawTitle: string,
  preferSeries: boolean,
  yearHint: number | undefined,
  destPath: string,
  forceOverwrite: boolean,
): Promise<{ meta: StoredMovieMeta | null; downloaded: boolean }> {
  const fullCleanTitle = cleanMovieTitle(rawTitle);
  const candidates = buildSearchCandidates(fullCleanTitle);
  const acceptMeta = (meta: StoredMovieMeta | null): StoredMovieMeta | null => {
    if (!meta?.posterUrl) return null;
    if (meta.title && scoreTitleMatch(fullCleanTitle, meta.title, yearHint, meta.year) < 380) {
      return null;
    }
    return meta;
  };

  let bestFallbackMeta: StoredMovieMeta | null = null;
  const triedUrls = new Set<string>();
  const tryMeta = async (
    rawMeta: StoredMovieMeta | null,
  ): Promise<{ meta: StoredMovieMeta; downloaded: boolean } | null> => {
    const meta = acceptMeta(rawMeta);
    if (!meta || !meta.posterUrl) return null;
    if (!bestFallbackMeta) {
      bestFallbackMeta = meta;
    } else {
      // Merge richer fields (genres/rating/overview/imdb) into fallback meta if missing
      if ((!bestFallbackMeta.genres || bestFallbackMeta.genres.length === 0) && meta.genres?.length) {
        bestFallbackMeta = { ...bestFallbackMeta, genres: meta.genres };
      }
      if (!bestFallbackMeta.rating && meta.rating) {
        bestFallbackMeta = { ...bestFallbackMeta, rating: meta.rating };
      }
      if (!bestFallbackMeta.overview && meta.overview) {
        bestFallbackMeta = { ...bestFallbackMeta, overview: meta.overview };
      }
      if (!bestFallbackMeta.imdb && meta.imdb) {
        bestFallbackMeta = { ...bestFallbackMeta, imdb: meta.imdb };
      }
    }
    if (!destPath) {
      return { meta, downloaded: false };
    }
    if (!forceOverwrite && fs.existsSync(destPath)) {
      try {
        if (fs.statSync(destPath).size > 512) {
          return { meta, downloaded: true };
        }
      } catch {
        // re-download
      }
    }
    if (triedUrls.has(meta.posterUrl)) return null;
    triedUrls.add(meta.posterUrl);
    const ok = await downloadPosterToFile(meta.posterUrl, destPath);
    if (ok) {
      const merged: StoredMovieMeta = {
        ...meta,
        genres: meta.genres?.length ? meta.genres : bestFallbackMeta.genres || [],
        rating: meta.rating || bestFallbackMeta.rating,
        overview: meta.overview || bestFallbackMeta.overview,
        imdb: meta.imdb || bestFallbackMeta.imdb,
      };
      return { meta: merged, downloaded: true };
    }
    return null;
  };

  for (const q of candidates) {
    const providers = preferSeries
      ? [
          () => lookupTvMazeMetadata(q, yearHint),
          () => lookupCinemetaMetadata(q, undefined, 'series', yearHint),
          () => lookupImdbSuggestMetadata(q, true, yearHint),
          () => lookupItunesMetadata(q, true, yearHint),
          () => lookupWikipediaMetadata(q),
        ]
      : [
          () => lookupCinemetaMetadata(q, undefined, 'all', yearHint),
          () => lookupImdbSuggestMetadata(q, false, yearHint),
          () => lookupTvMazeMetadata(q, yearHint),
          () => lookupItunesMetadata(q, false, yearHint),
          () => lookupWikipediaMetadata(q),
        ];

    for (const runProvider of providers) {
      const hit = await tryMeta(await runProvider());
      if (hit) return hit;
    }
  }
  return { meta: bestFallbackMeta, downloaded: false };
}

async function downloadPosterToFile(imageUrl: string, destPath: string): Promise<boolean> {
  try {
    const res = await fetch(imageUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 CineNAS/1.0' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return false;
    const cType = (res.headers.get('content-type') || '').toLowerCase();
    if (cType && !cType.startsWith('image/')) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512) return false;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, buf);
    try {
      fs.chmodSync(destPath, 0o666);
    } catch {
      // ignore chmod errors
    }
    return true;
  } catch {
    return false;
  }
}

interface ServerConfig {
  mediaDirs: string[];
  transmissionRpcUrl: string;
  transmissionUsername: string;
  transmissionPassword: string;
  defaultDownloadDir: string;
  openSubtitlesApiKey: string;
  preferredSubLangs: string[];
  filelistUsername?: string;
  filelistPasskey?: string;
  remoteAutoStart?: boolean;
  remoteMode?: 'quick' | 'token';
  remoteTunnelToken?: string;
}

function sanitizePublicConfig(
  cfg: ServerConfig,
): Omit<ServerConfig, 'remoteTunnelToken' | 'remoteAutoStart' | 'remoteMode' | 'filelistPasskey'> & {
  filelistUsername: string;
  hasFilelistPasskey: boolean;
} {
  return {
    mediaDirs: cfg.mediaDirs,
    transmissionRpcUrl: cfg.transmissionRpcUrl,
    transmissionUsername: cfg.transmissionUsername,
    transmissionPassword: cfg.transmissionPassword,
    defaultDownloadDir: cfg.defaultDownloadDir,
    openSubtitlesApiKey: cfg.openSubtitlesApiKey,
    preferredSubLangs: cfg.preferredSubLangs,
    filelistUsername: cfg.filelistUsername || '',
    hasFilelistPasskey: Boolean(cfg.filelistPasskey),
  };
}

function detectNasMediaDirs(): string[] {
  const envDirs = process.env.MEDIA_DIRS
    ? process.env.MEDIA_DIRS.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  if (envDirs.length > 0) return envDirs;

  const detected: string[] = [];
  if (fs.existsSync('/srv')) {
    try {
      const mounts = fs.readdirSync('/srv');
      for (const mount of mounts) {
        if (!mount.startsWith('dev-disk-by-')) continue;
        const base = path.join('/srv', mount);
        for (const sub of ['Cinema', 'video', 'Share']) {
          const full = path.join(base, sub);
          if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
            detected.push(full);
          }
        }
      }
    } catch {
      // ignore permission errors outside NAS
    }
  }
  return detected;
}

function getDefaultConfig(): ServerConfig {
  const detected = detectNasMediaDirs();
  const cinemaDir = detected.find((d) => d.endsWith('/Cinema')) || detected[0] || '/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/Cinema';
  return {
    mediaDirs: detected.length > 0 ? detected : [
      '/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/Cinema',
      '/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/video',
    ],
    transmissionRpcUrl: process.env.TRANSMISSION_RPC || 'http://127.0.0.1:9091/transmission/rpc',
    transmissionUsername: process.env.TRANSMISSION_USER || '',
    transmissionPassword: process.env.TRANSMISSION_PASS || '',
    defaultDownloadDir: process.env.DEFAULT_DOWNLOAD_DIR || cinemaDir,
    openSubtitlesApiKey: process.env.OPENSUBTITLES_API_KEY || '',
    preferredSubLangs: ['ro', 'en'],
    filelistUsername: process.env.FILELIST_USERNAME || '',
    filelistPasskey: process.env.FILELIST_PASSKEY || '',
  };
}

let serverConfigCache: { mtimeMs: number; size: number; data: ServerConfig } | null = null;

function loadConfig(): ServerConfig {
  const defaults = getDefaultConfig();
  try {
    const stat = fs.statSync(CONFIG_FILE);
    if (
      serverConfigCache &&
      serverConfigCache.mtimeMs === stat.mtimeMs &&
      serverConfigCache.size === stat.size
    ) {
      return serverConfigCache.data;
    }
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const cfg: ServerConfig = {
      ...defaults,
      ...raw,
      mediaDirs: Array.isArray(raw.mediaDirs) && raw.mediaDirs.length > 0 ? raw.mediaDirs : defaults.mediaDirs,
      preferredSubLangs: Array.isArray(raw.preferredSubLangs) ? raw.preferredSubLangs : defaults.preferredSubLangs,
    };
    serverConfigCache = { mtimeMs: stat.mtimeMs, size: stat.size, data: cfg };
    return cfg;
  } catch {
    serverConfigCache = null;
  }
  return defaults;
}

function saveConfig(cfg: ServerConfig): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
  serverConfigCache = null;
}

function encodeId(absPath: string): string {
  return Buffer.from(absPath, 'utf8').toString('base64url');
}

function decodeId(id: string): string | null {
  try {
    const decoded = Buffer.from(id, 'base64url').toString('utf8');
    if (!decoded || decoded.includes('\0')) return null;
    return path.resolve(decoded);
  } catch {
    return null;
  }
}

function isInsideAllowedDirs(targetPath: string, allowedDirs: string[]): boolean {
  const resolved = path.resolve(targetPath);
  return allowedDirs.some((dir) => {
    const base = path.resolve(dir);
    return resolved === base || resolved.startsWith(base + path.sep);
  });
}

function detectLanguageTag(filename: string): { lang: string; label: string } {
  const lower = filename.toLowerCase();
  if (/(^|[._-])(ro|ron|rum|romanian)([._-]|$)/.test(lower)) {
    return { lang: 'ro', label: 'Română' };
  }
  if (/(^|[._-])(en|eng|english)([._-]|$)/.test(lower)) {
    return { lang: 'en', label: 'Engleză' };
  }
  if (/(^|[._-])(fr|fre|fra)([._-]|$)/.test(lower)) {
    return { lang: 'fr', label: 'Franceză' };
  }
  if (/(^|[._-])(es|spa)([._-]|$)/.test(lower)) {
    return { lang: 'es', label: 'Spaniolă' };
  }
  if (/(^|[._-])(de|ger|deu)([._-]|$)/.test(lower)) {
    return { lang: 'de', label: 'Germană' };
  }
  return { lang: 'ro', label: 'Subtitrare' };
}

function cleanMovieTitle(filename: string): string {
  const noExt = filename.replace(/\.[^.]+$/, '');
  let cleaned = noExt
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // First cut at a release year when followed by release metadata or end of string
  // (pick the LAST matching release year so titles like "Wonder Woman 1984 2020 1080p" keep "1984")
  const releaseTailRe =
    /\b(19\d\d|20\d\d)\b(?=\s*(?:\)|\]|$|(?:19\d\d|20\d\d|2160p|1080p|720p|480p|4k|uhd|fhd|bluray|bdrip|brrip|dvdrip|webrip|web[- ]?dl|webdl|hdtv|hdrip|h\.?264|x264|h\.?265|x265|hevc|xvid|divx|av1|aac|ac3|eac3|dd\+?|ddp|dts|truehd|flac|atmos|hdr|dovi|dolby|10bit|8bit|remux|repack|proper|imax|extended|unrated|multi|dual|dublat|dubbed|subbed|subtitrat|amzn|nf|dsnp|atvp|hulu|max|ro|eng|en)\b))/gi;
  let lastYearCut = -1;
  let m: RegExpExecArray | null;
  while ((m = releaseTailRe.exec(cleaned)) !== null) {
    if (m.index >= 2) {
      lastYearCut = m.index;
      // Keep scanning in case of "Wonder Woman 1984 2020 1080p" or "2026 2026 1080p"
      const prefix = cleaned.slice(0, m.index).replace(/\(\s*$/, '').trim();
      if (prefix.length < 2) lastYearCut = -1;
    }
  }
  if (lastYearCut > 0) {
    cleaned = cleaned.slice(0, lastYearCut).replace(/\(\s*$/, '').trim();
  }

  // Strip parenthesized years left over (e.g. "Movie (2024)")
  cleaned = cleaned.replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');

  // If no year was present, cut at the first unambiguous quality/source/codec token
  if (lastYearCut <= 0) {
    const techCut = cleaned.match(
      /^(.{2,}?)\s+(?:2160p|1080p|720p|480p|4k|uhd|bluray|bdrip|brrip|dvdrip|webrip|web[- ]?dl|webdl|hdtv|hdrip|remux|imax|h\.?264|x264|h\.?265|x265|hevc|xvid|divx|av1|dd\+[\d.]*|ddp[\d.]*|eac3|ac3|truehd|amzn|dsnp|atvp|hulu|repack|proper|dublat|subtitrat)\b.*$/i,
    );
    if (techCut?.[1]) {
      cleaned = techCut[1].trim();
    }
    // Strip trailing release group only if preceded by whitespace (keeps hyphenated titles like Spider-Man, Ant-Man, X-Men)
    cleaned = cleaned.replace(/\s+-\s*[A-Za-z0-9]{2,14}$/g, ' ');
  }

  // Remove trailing noise words only when they are release/audio tags, preserving title words like "Mad Max" or "Madame Web"
  cleaned = cleaned
    .replace(
      /\b(bluray|bdrip|brrip|dvdrip|webrip|web-dl|webdl|hdtv|hdrip|h264|x264|h265|x265|hevc|xvid|divx|av1|ac3|eac3|ddp[\d.]*|dd[\d.+]*|dts(?:hd)?|truehd|flac|atmos|hdr10p|hdr10\+|hdr10|dovi|dolby|vision|10bit|8bit|remux|repack|proper|dubbed|dublat|romana|yts|yify|rarbg|amzn|dsnp|atvp|hulu|internal|subtitrat)\b/gi,
      ' ',
    )
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s*[-–—]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return cleaned || noExt;
}

function collectSubtitlesForVideo(videoPath: string) {
  const dir = path.dirname(videoPath);
  const videoBase = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
  const candidates: Array<{
    fullPath: string;
    name: string;
    ext: '.srt' | '.vtt' | '.ass' | '.ssa' | '.sub';
    size: number;
  }> = [];

  const scanSubDir = (targetDir: string, includeAll: boolean) => {
    if (!fs.existsSync(targetDir)) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(targetDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUB_EXTS.has(ext)) continue;
      const lower = entry.name.toLowerCase();
      if (includeAll || lower.startsWith(videoBase)) {
        const fullPath = path.join(targetDir, entry.name);
        try {
          const stat = fs.statSync(fullPath);
          // Skip binary DVD VobSub .sub files (>2MB)
          if (ext === '.sub' && stat.size > 2 * 1024 * 1024) continue;
          if (stat.size < 16) continue;
          candidates.push({
            fullPath,
            name: entry.name,
            ext: ext as '.srt' | '.vtt' | '.ass' | '.ssa' | '.sub',
            size: stat.size,
          });
        } catch {
          // skip unreadable file
        }
      }
    }
  };

  scanSubDir(dir, false);
  scanSubDir(path.join(dir, 'Subs'), true);
  scanSubDir(path.join(dir, 'Subtitles'), true);

  const mapped = candidates.map((sub) => {
    const tag = detectLanguageTag(sub.name);
    return {
      id: encodeId(sub.fullPath),
      filename: sub.name,
      label: `${tag.label} (${sub.name})`,
      lang: tag.lang,
      format: sub.ext.slice(1) as 'srt' | 'vtt' | 'ass' | 'ssa' | 'sub',
      size: sub.size,
    };
  });

  const rankSub = (sub: { filename: string; lang: string; size: number }) => {
    const lower = sub.filename.toLowerCase();
    const isAi = /(^|[._-])ai([._-]|$)/.test(lower);
    const hasExplicitRo = /(^|[._-])(ro|ron|rum|romanian|romana)([._-]|$)/.test(lower);
    if (sub.lang === 'ro' && !isAi && hasExplicitRo) return 0;
    if (sub.lang === 'ro' && !isAi) return 1;
    if (sub.lang === 'ro') return 2;
    if (sub.lang === 'en' && !isAi) return 3;
    if (sub.lang === 'en') return 4;
    return 5;
  };

  return mapped.sort((a, b) => rankSub(a) - rankSub(b) || b.size - a.size || a.filename.localeCompare(b.filename));
}

function isDedicatedMovieFolder(dirPath: string, mediaDirs: string[]): boolean {
  const resolved = path.resolve(dirPath);
  if (mediaDirs.some((m) => path.resolve(m) === resolved)) return false;
  const dirBase = path.basename(resolved);
  if (KNOWN_RO_GENRES.has(translateGenre(dirBase))) return false;

  try {
    const entries = fs.readdirSync(resolved, { withFileTypes: true });
    const distinctKeys = new Set<string>();
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTS.has(ext)) continue;
      const cleaned = cleanMovieTitle(entry.name);
      const sInfo = extractServerSeriesInfo(cleaned, dirBase);
      const key = sInfo.isSeries
        ? `series:${sInfo.seriesKey}`
        : normalizeTitleKey(cleaned) || entry.name.toLowerCase();
      distinctKeys.add(key);
      if (distinctKeys.size > 1) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getCachedPosterPathForKey(cacheKey: string): string | null {
  if (!cacheKey) return null;
  const safeName = cacheKey.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  if (!safeName) return null;
  const file = path.join(POSTER_CACHE_DIR, `${safeName}.jpg`);
  if (fs.existsSync(file) && fs.statSync(file).size > 512) {
    return file;
  }
  return null;
}

function findLocalPosterForVideo(
  videoPath: string,
  allowFolderFallback: boolean,
  mediaDirs: string[],
  cacheKeys: string[] = [],
): string | null {
  const dir = path.dirname(videoPath);
  const videoBase = path.basename(videoPath, path.extname(videoPath));
  const candidates: string[] = [];
  for (const ext of POSTER_EXTS) {
    candidates.push(path.join(dir, `${videoBase}${ext}`));
  }
  if (allowFolderFallback) {
    for (const base of ['poster', 'cover', 'folder']) {
      for (const ext of POSTER_EXTS) {
        candidates.push(path.join(dir, `${base}${ext}`));
      }
    }
    const dirName = path.basename(dir);
    if (/^(?:season|sezon(?:ul)?|s)\s*0*\d{1,2}$/i.test(dirName)) {
      const parentDir = path.dirname(dir);
      if (
        !mediaDirs.some((m) => path.resolve(m) === path.resolve(parentDir)) &&
        !KNOWN_RO_GENRES.has(translateGenre(path.basename(parentDir)))
      ) {
        for (const base of ['poster', 'cover', 'folder']) {
          for (const ext of POSTER_EXTS) {
            candidates.push(path.join(parentDir, `${base}${ext}`));
          }
        }
      }
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).size > 512) {
      return candidate;
    }
  }
  for (const ck of cacheKeys) {
    const cached = getCachedPosterPathForKey(ck);
    if (cached) return cached;
  }
  return null;
}

function readLocalVideoMeta(videoPath: string, allowFolderFallback: boolean): Partial<StoredMovieMeta> | null {
  const dir = path.dirname(videoPath);
  const videoBase = path.basename(videoPath, path.extname(videoPath));
  const sidecarPath = path.join(dir, `${videoBase}.cinenas.json`);
  if (fs.existsSync(sidecarPath)) {
    try {
      return JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) as Partial<StoredMovieMeta>;
    } catch {
      // fallback below
    }
  }
  if (!allowFolderFallback) return null;
  const metaPath = path.join(dir, 'cinenas-meta.json');
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<StoredMovieMeta>;
  } catch {
    return null;
  }
}

function inferGenreFromFolder(folderRel: string): string[] {
  const parts = folderRel.split('/').map((s) => s.trim()).filter(Boolean);
  const found: string[] = [];
  for (const part of parts) {
    const mapped = translateGenre(part);
    if (KNOWN_RO_GENRES.has(mapped)) {
      found.push(mapped);
    }
  }
  return Array.from(new Set(found));
}

interface LibraryScanCacheEntry {
  key: string;
  at: number;
  data: {
    items: Array<{
      id: string;
      title: string;
      filename: string;
      relativePath: string;
      folder: string;
      rootLabel: string;
      ext: string;
      size: number;
      mtimeMs: number;
      browserPlayable: boolean;
      subtitles: ReturnType<typeof collectSubtitlesForVideo>;
      genres?: string[];
      year?: number;
      rating?: number;
      posterUrl?: string;
      overview?: string;
    }>;
    storage: Array<{
      path: string;
      label: string;
      exists: boolean;
      totalBytes: number;
      freeBytes: number;
    }>;
  };
}

let libraryScanCache: LibraryScanCacheEntry | null = null;
let libraryResponseCache: {
  key: string;
  at: number;
  raw: Buffer;
  gzip: Buffer | null;
} | null = null;
const LIBRARY_CACHE_TTL_MS = 120_000;

function invalidateLibraryCache(): void {
  libraryScanCache = null;
  libraryResponseCache = null;
}

function scanLibrary(mediaDirs: string[], forceRefresh = false) {
  const cacheKey = mediaDirs.map((d) => path.resolve(d)).join('|');
  if (
    !forceRefresh &&
    libraryScanCache &&
    libraryScanCache.key === cacheKey &&
    Date.now() - libraryScanCache.at < LIBRARY_CACHE_TTL_MS
  ) {
    return libraryScanCache.data;
  }

  const metaStore = loadMetadataStore();
  const dirEntriesCache = new Map<string, fs.Dirent[]>();
  const dedicatedCache = new Map<string, boolean>();
  const folderMetaCache = new Map<string, Partial<StoredMovieMeta> | null>();
  const folderPosterCache = new Map<string, string | null>();
  const subFilesCache = new Map<
    string,
    Array<{
      fullPath: string;
      name: string;
      lower: string;
      ext: '.srt' | '.vtt' | '.ass' | '.ssa' | '.sub';
      size: number;
    }>
  >();
  const cachedPosterKeyMap = new Map<string, string | null>();

  const readDirCached = (dirPath: string): fs.Dirent[] => {
    const cached = dirEntriesCache.get(dirPath);
    if (cached) return cached;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      entries = [];
    }
    dirEntriesCache.set(dirPath, entries);
    return entries;
  };

  const getSubFilesInDir = (targetDir: string) => {
    const cached = subFilesCache.get(targetDir);
    if (cached) return cached;
    const list: Array<{
      fullPath: string;
      name: string;
      lower: string;
      ext: '.srt' | '.vtt' | '.ass' | '.ssa' | '.sub';
      size: number;
    }> = [];
    const entries = readDirCached(targetDir);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUB_EXTS.has(ext)) continue;
      const fullPath = path.join(targetDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (ext === '.sub' && stat.size > 2 * 1024 * 1024) continue;
        if (stat.size < 16) continue;
        list.push({
          fullPath,
          name: entry.name,
          lower: entry.name.toLowerCase(),
          ext: ext as '.srt' | '.vtt' | '.ass' | '.ssa' | '.sub',
          size: stat.size,
        });
      } catch {
        // skip unreadable file
      }
    }
    subFilesCache.set(targetDir, list);
    return list;
  };

  const rankSub = (sub: { filename: string; lang: string; size: number }) => {
    const lower = sub.filename.toLowerCase();
    const isAi = /(^|[._-])ai([._-]|$)/.test(lower);
    const hasExplicitRo = /(^|[._-])(ro|ron|rum|romanian|romana)([._-]|$)/.test(lower);
    if (sub.lang === 'ro' && !isAi && hasExplicitRo) return 0;
    if (sub.lang === 'ro' && !isAi) return 1;
    if (sub.lang === 'ro') return 2;
    if (sub.lang === 'en' && !isAi) return 3;
    if (sub.lang === 'en') return 4;
    return 5;
  };

  const collectSubsFast = (videoPath: string) => {
    const dir = path.dirname(videoPath);
    const videoBase = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
    const matched: Array<{
      fullPath: string;
      name: string;
      ext: '.srt' | '.vtt' | '.ass' | '.ssa' | '.sub';
      size: number;
    }> = [];
    for (const s of getSubFilesInDir(dir)) {
      if (s.lower.startsWith(videoBase)) matched.push(s);
    }
    const entries = readDirCached(dir);
    for (const subName of ['Subs', 'Subtitles']) {
      if (entries.some((e) => e.isDirectory() && e.name === subName)) {
        for (const s of getSubFilesInDir(path.join(dir, subName))) {
          matched.push(s);
        }
      }
    }
    return matched
      .map((sub) => {
        const tag = detectLanguageTag(sub.name);
        return {
          id: encodeId(sub.fullPath),
          filename: sub.name,
          label: `${tag.label} (${sub.name})`,
          lang: tag.lang,
          format: sub.ext.slice(1) as 'srt' | 'vtt' | 'ass' | 'ssa' | 'sub',
          size: sub.size,
        };
      })
      .sort((a, b) => rankSub(a) - rankSub(b) || b.size - a.size || a.filename.localeCompare(b.filename));
  };

  const isDedicatedFast = (dirPath: string): boolean => {
    const cached = dedicatedCache.get(dirPath);
    if (cached !== undefined) return cached;
    const resolved = path.resolve(dirPath);
    if (mediaDirs.some((m) => path.resolve(m) === resolved)) {
      dedicatedCache.set(dirPath, false);
      return false;
    }
    const dirBase = path.basename(resolved);
    if (KNOWN_RO_GENRES.has(translateGenre(dirBase))) {
      dedicatedCache.set(dirPath, false);
      return false;
    }
    const distinctKeys = new Set<string>();
    for (const entry of readDirCached(resolved)) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTS.has(ext)) continue;
      const cleaned = cleanMovieTitle(entry.name);
      const sInfo = extractServerSeriesInfo(cleaned, dirBase);
      const key = sInfo.isSeries
        ? `series:${sInfo.seriesKey}`
        : normalizeTitleKey(cleaned) || entry.name.toLowerCase();
      distinctKeys.add(key);
      if (distinctKeys.size > 1) {
        dedicatedCache.set(dirPath, false);
        return false;
      }
    }
    dedicatedCache.set(dirPath, true);
    return true;
  };

  const findFolderPosterFast = (dir: string): string | null => {
    if (folderPosterCache.has(dir)) return folderPosterCache.get(dir) || null;
    const entries = readDirCached(dir);
    const fileSet = new Set<string>();
    for (const e of entries) {
      if (e.isFile()) fileSet.add(e.name.toLowerCase());
    }
    for (const base of ['poster', 'cover', 'folder']) {
      for (const ext of POSTER_EXTS) {
        const name = `${base}${ext}`;
        if (fileSet.has(name.toLowerCase())) {
          const match = entries.find((e) => e.isFile() && e.name.toLowerCase() === name.toLowerCase());
          if (match) {
            const full = path.join(dir, match.name);
            try {
              if (fs.statSync(full).size > 512) {
                folderPosterCache.set(dir, full);
                return full;
              }
            } catch {
              // ignore
            }
          }
        }
      }
    }
    const dirName = path.basename(dir);
    if (/^(?:season|sezon(?:ul)?|s)\s*0*\d{1,2}$/i.test(dirName)) {
      const parentDir = path.dirname(dir);
      if (
        !mediaDirs.some((m) => path.resolve(m) === path.resolve(parentDir)) &&
        !KNOWN_RO_GENRES.has(translateGenre(path.basename(parentDir)))
      ) {
        const parentPoster = findFolderPosterFast(parentDir);
        folderPosterCache.set(dir, parentPoster);
        return parentPoster;
      }
    }
    folderPosterCache.set(dir, null);
    return null;
  };

  const findPosterFast = (
    videoPath: string,
    allowFolderFallback: boolean,
    cacheKeys: string[],
  ): string | null => {
    const dir = path.dirname(videoPath);
    const videoBase = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
    const entries = readDirCached(dir);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!POSTER_EXTS.includes(ext)) continue;
      const base = path.basename(entry.name, ext).toLowerCase();
      if (base === videoBase) {
        const full = path.join(dir, entry.name);
        try {
          if (fs.statSync(full).size > 512) return full;
        } catch {
          // ignore
        }
      }
    }
    if (allowFolderFallback) {
      const fp = findFolderPosterFast(dir);
      if (fp) return fp;
    }
    for (const ck of cacheKeys) {
      if (cachedPosterKeyMap.has(ck)) {
        const hit = cachedPosterKeyMap.get(ck);
        if (hit) return hit;
        continue;
      }
      const p = getCachedPosterPathForKey(ck);
      cachedPosterKeyMap.set(ck, p);
      if (p) return p;
    }
    return null;
  };

  const readFolderMetaFast = (dir: string): Partial<StoredMovieMeta> | null => {
    if (folderMetaCache.has(dir)) return folderMetaCache.get(dir) || null;
    const entries = readDirCached(dir);
    if (!entries.some((e) => e.isFile() && e.name === 'cinenas-meta.json')) {
      folderMetaCache.set(dir, null);
      return null;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(dir, 'cinenas-meta.json'), 'utf8'),
      ) as Partial<StoredMovieMeta>;
      folderMetaCache.set(dir, parsed);
      return parsed;
    } catch {
      folderMetaCache.set(dir, null);
      return null;
    }
  };

  const readMetaFast = (
    videoPath: string,
    allowFolderFallback: boolean,
  ): Partial<StoredMovieMeta> | null => {
    const dir = path.dirname(videoPath);
    const sidecarName = `${path.basename(videoPath, path.extname(videoPath))}.cinenas.json`;
    const entries = readDirCached(dir);
    if (entries.some((e) => e.isFile() && e.name === sidecarName)) {
      try {
        return JSON.parse(
          fs.readFileSync(path.join(dir, sidecarName), 'utf8'),
        ) as Partial<StoredMovieMeta>;
      } catch {
        // fallback below
      }
    }
    if (!allowFolderFallback) return null;
    return readFolderMetaFast(dir);
  };

  const items: LibraryScanCacheEntry['data']['items'] = [];
  const storage: LibraryScanCacheEntry['data']['storage'] = [];

  for (const rootDir of mediaDirs) {
    const resolvedRoot = path.resolve(rootDir);
    const rootLabel = path.basename(resolvedRoot) || resolvedRoot;
    const exists = fs.existsSync(resolvedRoot);
    let totalBytes = 0;
    let freeBytes = 0;
    if (exists) {
      try {
        const sfs = fs.statfsSync(resolvedRoot);
        totalBytes = Number(sfs.blocks) * Number(sfs.bsize);
        freeBytes = Number(sfs.bavail) * Number(sfs.bsize);
      } catch {
        // ignore statfs unsupported
      }
    }
    storage.push({ path: resolvedRoot, label: rootLabel, exists, totalBytes, freeBytes });
    if (!exists) continue;

    const walk = (currentDir: string, depth: number) => {
      if (depth > 5) return;
      const entries = readDirCached(currentDir);
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!VIDEO_EXTS.has(ext)) continue;
          try {
            const st = fs.statSync(full);
            if (st.size === 0) continue;
            const rel = path.relative(resolvedRoot, full);
            const relDir = path.dirname(rel);
            const folderLabel = relDir === '.' ? rootLabel : `${rootLabel}/${relDir}`;
            const cleanedTitle = cleanMovieTitle(entry.name);
            const titleKey = normalizeTitleKey(cleanedTitle);
            const sInfo = extractServerSeriesInfo(cleanedTitle, folderLabel);

            const id = encodeId(full);
            const allowFolderFallback = isDedicatedFast(path.dirname(full));
            const cacheKeys = sInfo.isSeries
              ? [`series-${sInfo.seriesKey}`, `item-${titleKey}`]
              : [`item-${titleKey}`];
            const localPoster = findPosterFast(full, allowFolderFallback, cacheKeys);
            const localMeta = readMetaFast(full, allowFolderFallback);
            const stored =
              (sInfo.isSeries ? metaStore[`series:${sInfo.seriesKey}`] : null) ||
              metaStore[id] ||
              metaStore[titleKey] ||
              null;

            const matchTarget = sInfo.isSeries ? sInfo.seriesTitle : cleanedTitle;
            const storedMatches =
              !stored?.title || isReasonableTitleMatch(matchTarget, stored.title);
            const validStored = storedMatches ? stored : null;
            const validLocalMeta =
              localMeta && (!localMeta.title || isReasonableTitleMatch(matchTarget, localMeta.title))
                ? localMeta
                : null;

            const folderGenres = inferGenreFromFolder(folderLabel);
            const mergedGenres = Array.from(
              new Set([
                ...(validLocalMeta?.genres || []),
                ...(validStored?.genres || []),
                ...folderGenres,
              ]),
            );

            let localPosterUrl: string | undefined;
            if (localPoster) {
              let ver = 0;
              try {
                ver = Math.floor(fs.statSync(localPoster).mtimeMs);
              } catch {
                ver = 0;
              }
              localPosterUrl = `/api/poster?id=${encodeURIComponent(encodeId(localPoster))}${ver ? `&v=${ver}` : ''}`;
            }

            items.push({
              id,
              title: sInfo.isSeries
                ? cleanedTitle
                : validLocalMeta?.title || validStored?.title || cleanedTitle,
              filename: entry.name,
              relativePath: rel,
              folder: folderLabel,
              rootLabel,
              ext: ext.slice(1).toUpperCase(),
              size: st.size,
              mtimeMs: st.mtimeMs,
              browserPlayable: BROWSER_PLAYABLE_EXTS.has(ext),
              subtitles: collectSubsFast(full),
              genres: mergedGenres.length > 0 ? mergedGenres : undefined,
              year: validLocalMeta?.year || validStored?.year || extractYearFromText(entry.name),
              rating: validLocalMeta?.rating || validStored?.rating,
              posterUrl: localPosterUrl || validStored?.posterUrl,
              overview: validLocalMeta?.overview || validStored?.overview,
            });
          } catch {
            // skip unreadable
          }
        }
      }
    };

    walk(resolvedRoot, 0);
  }

  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const data = { items, storage };
  libraryScanCache = { key: cacheKey, at: Date.now(), data };
  return data;
}

export function decodeSubtitleBuffer(buf: Buffer): string {
  // Strip UTF-8 BOM if present
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  // Check UTF-16 LE / BE BOM
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('windows-1250').decode(buf);
    } catch {
      return buf.toString('latin1');
    }
  }
}

function normalizeRomanianCedillas(text: string): string {
  return text
    .replace(/ş/g, 'ș')
    .replace(/Ş/g, 'Ș')
    .replace(/ţ/g, 'ț')
    .replace(/Ţ/g, 'Ț');
}

function parseTimestampToMs(ts: string): number {
  const m = ts.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return 0;
  const h = Number(m[1] || 0);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4].padStart(3, '0'));
  return ((h * 3600 + min * 60 + sec) * 1000) + ms;
}

function formatMsToVtt(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const rem = clamped % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rem).padStart(3, '0')}`;
}

export interface ParsedSubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

function parseAssTimeToSec(ts: string): number {
  const m = ts.trim().match(/^(\d+):(\d{1,2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const frac = m[4].length === 2 ? Number(m[4]) * 10 : Number(m[4].padEnd(3, '0'));
  return h * 3600 + min * 60 + sec + frac / 1000;
}

export function parseSubtitleToCues(
  rawText: string,
  offsetSeconds = 0,
  fixCedillas = true,
): ParsedSubtitleCue[] {
  let text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/^\s*(?:<!doctype\s+html|<html\b|<head\b)/i.test(text)) {
    return [];
  }
  if (fixCedillas) {
    text = normalizeRomanianCedillas(text);
  }

  const cues: ParsedSubtitleCue[] = [];
  const lines = text.split('\n');
  const srtTimeRegex = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;

  // 1. Check ASS / SSA Dialogue lines
  const assLines = lines.filter((l) => /^Dialogue:\s*/i.test(l.trim()));
  if (assLines.length >= 2) {
    for (const rawLine of assLines) {
      const body = rawLine.trim().replace(/^Dialogue:\s*/i, '');
      const parts = body.split(',');
      if (parts.length < 10) continue;
      const startSec = parseAssTimeToSec(parts[1]) + offsetSeconds;
      const endSec = parseAssTimeToSec(parts[2]) + offsetSeconds;
      const rawDialogue = parts.slice(9).join(',');
      const cleanedText = decodeHtmlEntities(
        rawDialogue
          .replace(/\{[^}]*\}/g, '')
          .replace(/\\N/gi, '\n')
          .replace(/\\n/g, '\n')
          .replace(/\\h/gi, ' '),
      ).trim();
      if (cleanedText && endSec > 0) {
        cues.push({
          startSec: Math.max(0, startSec),
          endSec: Math.max(Math.max(0, startSec) + 0.5, endSec),
          text: cleanedText,
        });
      }
    }
    return cues.sort((a, b) => a.startSec - b.startSec);
  }

  // 2. Check MicroDVD {startFrame}{endFrame}Text format
  const microRegex = /^\{(\d+)\}\{(\d+)\}(.+)$/;
  const microMatches = lines.filter((l) => microRegex.test(l.trim()));
  if (microMatches.length >= 2 && !lines.some((l) => srtTimeRegex.test(l.trim()))) {
    const fps = 23.976;
    for (const rawLine of microMatches) {
      const mm = rawLine.trim().match(microRegex);
      if (!mm) continue;
      const startFrame = Number(mm[1]);
      const endFrame = Number(mm[2]);
      const rawTxt = decodeHtmlEntities(
        mm[3]
          .replace(/\{[^}]*\}/g, '')
          .replace(/\|/g, '\n'),
      ).trim();
      if (!rawTxt) continue;
      const startSec = Math.max(0, startFrame / fps + offsetSeconds);
      const endSec = Math.max(startSec + 0.5, endFrame / fps + offsetSeconds);
      cues.push({ startSec, endSec, text: rawTxt });
    }
    return cues.sort((a, b) => a.startSec - b.startSec);
  }

  // 3. Standard SRT / WebVTT
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const tm = line.match(srtTimeRegex);
    if (!tm) continue;

    const startSec = Math.max(0, parseTimestampToMs(tm[1]) / 1000 + offsetSeconds);
    const endSec = Math.max(startSec + 0.4, parseTimestampToMs(tm[2]) / 1000 + offsetSeconds);

    const textBuf: string[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j].trim();
      if (!next) break;
      if (srtTimeRegex.test(next)) {
        j--;
        break;
      }
      if (/^\d+$/.test(next) && j + 1 < lines.length && srtTimeRegex.test(lines[j + 1].trim())) {
        j--;
        break;
      }
      const cleaned = decodeHtmlEntities(
        next
          .replace(/<\/?(?:font|b|i|u|c)[^>]*>/gi, '')
          .replace(/\{\\[^}]*\}/g, ''),
      ).trim();
      if (cleaned) textBuf.push(cleaned);
      j++;
    }
    i = j;
    if (textBuf.length > 0) {
      cues.push({
        startSec,
        endSec,
        text: textBuf.join('\n'),
      });
    }
  }

  return cues.sort((a, b) => a.startSec - b.startSec);
}

export function convertToWebVtt(rawText: string, offsetSeconds = 0, fixCedillas = true): string {
  const cues = parseSubtitleToCues(rawText, offsetSeconds, fixCedillas);
  if (cues.length > 0) {
    const out: string[] = ['WEBVTT', ''];
    for (const cue of cues) {
      const start = formatMsToVtt(cue.startSec * 1000);
      const end = formatMsToVtt(Math.max(cue.endSec, cue.startSec + 0.4) * 1000);
      out.push(`${start} --> ${end}`, cue.text, '');
    }
    return out.join('\n');
  }

  // Minimal fallback for partial/streaming files
  let text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (fixCedillas) text = normalizeRomanianCedillas(text);
  const offsetMs = Math.round(offsetSeconds * 1000);
  const lines = text.split('\n');
  const out: string[] = ['WEBVTT', ''];
  const timeRegex = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (i === 0 && line.startsWith('WEBVTT')) continue;
    if (/^\d+$/.test(line.trim()) && i + 1 < lines.length && timeRegex.test(lines[i + 1].trim())) continue;
    const tm = line.match(timeRegex);
    if (tm) {
      const start = formatMsToVtt(parseTimestampToMs(tm[1]) + offsetMs);
      const end = formatMsToVtt(parseTimestampToMs(tm[2]) + offsetMs);
      out.push(`${start} --> ${end}${tm[3] || ''}`);
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ');
}

function extractServerEpisodeNumbers(text: string): { season?: number; episode?: number } {
  const mSxxExx = text.match(/\bS(\d{1,2})[\s._-]*E(\d{1,3})\b/i);
  if (mSxxExx) {
    return { season: Number(mSxxExx[1]), episode: Number(mSxxExx[2]) };
  }
  const mSeasonEp = text.match(
    /\b(?:Season|Sezonul|Sezon)\s*(\d{1,2})\s*[-–—._,\s]*(?:Episode|Episodul|Episod|Ep\.?)\s*(\d{1,3})\b/i,
  );
  if (mSeasonEp) {
    return { season: Number(mSeasonEp[1]), episode: Number(mSeasonEp[2]) };
  }
  const mNxNN = text.match(/\b(\d{1,2})x(\d{2,3})\b/i);
  if (mNxNN && Number(mNxNN[1]) <= 40 && Number(mNxNN[2]) <= 250) {
    return { season: Number(mNxNN[1]), episode: Number(mNxNN[2]) };
  }
  const mEp =
    text.match(/\b(?:Episode|Episodul|Episod|Ep\.?)\s*0*(\d{1,3})\b/i) ||
    text.match(/\bE0*(\d{1,3})\b/i);
  if (mEp && Number(mEp[1]) <= 999) {
    return { episode: Number(mEp[1]) };
  }
  return {};
}

function normalizeSrtContent(rawText: string, fixCedillas = true): string {
  const cues = parseSubtitleToCues(rawText, 0, fixCedillas);
  if (cues.length > 0) {
    return cues
      .map((cue, idx) => {
        const start = formatMsToVtt(cue.startSec * 1000).replace('.', ',');
        const end = formatMsToVtt(Math.max(cue.endSec, cue.startSec + 0.4) * 1000).replace('.', ',');
        return `${idx + 1}\n${start} --> ${end}\n${cue.text}\n`;
      })
      .join('\n');
  }
  const unified = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const timeRegex = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;
  const lines = unified.split('\n').map((line) => {
    const trimmed = line.trimEnd();
    const tm = trimmed.match(timeRegex);
    if (tm) {
      const start = formatMsToVtt(parseTimestampToMs(tm[1])).replace('.', ',');
      const end = formatMsToVtt(parseTimestampToMs(tm[2])).replace('.', ',');
      return `${start} --> ${end}${tm[3] || ''}`;
    }
    const cleanLine = decodeHtmlEntities(trimmed);
    return fixCedillas ? normalizeRomanianCedillas(cleanLine) : cleanLine;
  });
  return lines.join('\n');
}

async function extractSubtitleFromZipBuffer(zipBuf: Buffer): Promise<Buffer> {
  // Parse ZIP Central Directory (EOCD signature 0x06054b50) in pure Node.js
  try {
    let eocdOffset = -1;
    const minOff = Math.max(0, zipBuf.length - 65557);
    for (let i = zipBuf.length - 22; i >= minOff; i--) {
      if (zipBuf.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset >= 0) {
      const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
      const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
      let ptr = cdOffset;
      const entries: Array<{
        name: string;
        method: number;
        compSize: number;
        localHeaderOffset: number;
      }> = [];
      for (let i = 0; i < totalEntries && ptr + 46 <= zipBuf.length; i++) {
        if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
        const method = zipBuf.readUInt16LE(ptr + 10);
        const compSize = zipBuf.readUInt32LE(ptr + 20);
        const nameLen = zipBuf.readUInt16LE(ptr + 28);
        const extraLen = zipBuf.readUInt16LE(ptr + 30);
        const commentLen = zipBuf.readUInt16LE(ptr + 32);
        const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);
        const name = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
        entries.push({ name, method, compSize, localHeaderOffset });
        ptr += 46 + nameLen + extraLen + commentLen;
      }
      const subEntry =
        entries.find((e) => /\.srt$/i.test(e.name) && !e.name.startsWith('__MACOSX')) ||
        entries.find((e) => /\.vtt$/i.test(e.name) && !e.name.startsWith('__MACOSX')) ||
        entries.find((e) => /\.sub$/i.test(e.name) && !e.name.startsWith('__MACOSX'));

      if (subEntry && subEntry.localHeaderOffset + 30 <= zipBuf.length) {
        const lh = subEntry.localHeaderOffset;
        if (zipBuf.readUInt32LE(lh) === 0x04034b50) {
          const lhNameLen = zipBuf.readUInt16LE(lh + 26);
          const lhExtraLen = zipBuf.readUInt16LE(lh + 28);
          const dataStart = lh + 30 + lhNameLen + lhExtraLen;
          const compData = zipBuf.subarray(dataStart, dataStart + subEntry.compSize);
          if (subEntry.method === 0) return compData;
          if (subEntry.method === 8) return zlib.inflateRawSync(compData);
        }
      }
    }
  } catch {
    // fallback to unzip CLI below if available
  }

  const tmpZip = path.join(os.tmpdir(), `cinenas-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  try {
    fs.writeFileSync(tmpZip, zipBuf);
    const { stdout: listOut } = await execFileAsync('unzip', ['-Z1', tmpZip], { timeout: 6000 });
    const files = listOut
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const targetFile =
      files.find((f) => /\.srt$/i.test(f)) ||
      files.find((f) => /\.vtt$/i.test(f)) ||
      files.find((f) => /\.sub$/i.test(f));
    if (!targetFile) {
      throw new Error('Arhiva ZIP nu conține un fișier .srt/.vtt');
    }
    const { stdout: extracted } = await execFileAsync('unzip', ['-p', tmpZip, targetFile], {
      encoding: 'buffer',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 8000,
    });
    return extracted;
  } finally {
    try {
      if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
    } catch {
      // ignore tmp zip cleanup
    }
  }
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function translateSingleChunkGoogle(
  text: string,
  targetLang: 'ro' | 'en',
): Promise<string | null> {
  const endpoints = [
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(text)}`,
    `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${targetLang}&q=${encodeURIComponent(text)}`,
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as unknown;
      if (Array.isArray(json)) {
        if (Array.isArray(json[0])) {
          const translated = (json[0] as unknown[])
            .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
            .join('')
            .trim();
          if (translated) return translated;
        } else if (typeof json[0] === 'string' && json[0].trim()) {
          return json[0].trim();
        }
      }
    } catch {
      // try next endpoint
    }
  }
  return null;
}

async function translateBatchLinesFree(
  lines: string[],
  targetLang: 'ro' | 'en',
): Promise<{ lines: string[]; translatedHits: number }> {
  if (lines.length === 0) return { lines: [], translatedHits: 0 };
  const joined = lines.join('\n');
  const batchRes = await translateSingleChunkGoogle(joined, targetLang);
  if (batchRes) {
    const split = batchRes.split('\n').map((s) => s.trim());
    if (split.length === lines.length) {
      return {
        lines: split.map((s) => (targetLang === 'ro' ? normalizeRomanianCedillas(s) : s)),
        translatedHits: split.length,
      };
    }
  }

  // Fallback per-line if batch newline count differed or batch call failed
  const out: string[] = [];
  let hits = 0;
  for (const line of lines) {
    const t = await translateSingleChunkGoogle(line, targetLang);
    if (t) {
      hits++;
      out.push(targetLang === 'ro' ? normalizeRomanianCedillas(t) : t);
    } else {
      out.push(line);
    }
  }
  return { lines: out, translatedHits: hits };
}

async function translateSrtContent(
  rawText: string,
  targetLang: 'ro' | 'en',
  onProgress?: (pct: number) => void,
): Promise<string> {
  const normalized = normalizeSrtContent(rawText, false);
  const rawLines = normalized.split('\n');
  const timeRegex = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;

  const outputLines = [...rawLines];
  const textLineIndices: number[] = [];
  const cleanLineTexts: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    if (i === 0 && trimmed.startsWith('WEBVTT')) continue;
    if (/^\d+$/.test(trimmed) && i + 1 < rawLines.length && timeRegex.test(rawLines[i + 1].trim())) {
      continue;
    }
    if (timeRegex.test(trimmed)) continue;

    const stripped = trimmed
      .replace(/<\/?(?:font|b|i|u)[^>]*>/gi, '')
      .replace(/\{\\[^}]*\}/g, '')
      .replace(/&/g, 'și')
      .trim();
    if (!stripped) continue;
    textLineIndices.push(i);
    cleanLineTexts.push(stripped);
  }

  if (cleanLineTexts.length === 0) {
    return targetLang === 'ro' ? normalizeRomanianCedillas(normalized) : normalized;
  }

  // Group into ~600-char batches just like SubtitleCat
  const batches: Array<{ indices: number[]; texts: string[] }> = [];
  let curIndices: number[] = [];
  let curTexts: string[] = [];
  let curChars = 0;

  for (let i = 0; i < cleanLineTexts.length; i++) {
    const t = cleanLineTexts[i];
    if (curTexts.length > 0 && (curChars + t.length + 1 > 600 || curTexts.length >= 16)) {
      batches.push({ indices: curIndices, texts: curTexts });
      curIndices = [];
      curTexts = [];
      curChars = 0;
    }
    curIndices.push(textLineIndices[i]);
    curTexts.push(t);
    curChars += t.length + 1;
  }
  if (curTexts.length > 0) {
    batches.push({ indices: curIndices, texts: curTexts });
  }

  let totalHits = 0;
  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    const { lines: translated, translatedHits } = await translateBatchLinesFree(batch.texts, targetLang);
    totalHits += translatedHits;
    for (let k = 0; k < batch.indices.length; k++) {
      outputLines[batch.indices[k]] = translated[k] || batch.texts[k];
    }
    onProgress?.(Math.round(((b + 1) / batches.length) * 100));
    if (b + 1 < batches.length) {
      await new Promise((r) => setTimeout(r, 90));
    }
  }

  if (totalHits === 0 && cleanLineTexts.length > 3) {
    throw new Error('Serviciul de traducere automată nu a răspuns momentan (limitare temporară). Încearcă din nou peste câteva secunde.');
  }

  const joined = outputLines.join('\n');
  return targetLang === 'ro' ? normalizeRomanianCedillas(joined) : joined;
}

interface RegieLiveEntry {
  id: string;
  provider: string;
  filename: string;
  language: string;
  release: string;
  downloadUrl: string;
  refererUrl: string;
  season?: number;
  episode?: number;
}

async function fetchRegieLiveHtml(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'ro-RO,ro;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`RegieLive HTTP ${res.status}`);
  }
  return await res.text();
}

function parseRegieLivePageEpisodes(
  html: string,
  pageUrl: string,
  seasonHint?: number,
): RegieLiveEntry[] {
  const entries: RegieLiveEntry[] = [];
  const epSplit = html.split(/<div class="episod">/i);

  if (epSplit.length > 1) {
    for (let i = 1; i < epSplit.length; i++) {
      const chunk = epSplit[i];
      const epMatch = chunk.match(/<h3>\s*Episodul\s+(\d{1,3})\s*<\/h3>/i);
      const epNum = epMatch ? Number(epMatch[1]) : undefined;

      const subRegex = /<span[^>]*id="sub_(\d+)"[^>]*>([^<]+)<\/span>[\s\S]*?<a[^>]*href="(https:\/\/subtitrari\.regielive\.ro\/descarca-[^"]+\.zip)"/gi;
      let m: RegExpExecArray | null;
      while ((m = subRegex.exec(chunk)) !== null) {
        const subId = m[1];
        const releaseName = decodeHtmlEntities(m[2].trim());
        const dlUrl = m[3];
        const parsedNums = extractServerEpisodeNumbers(releaseName);
        const season = parsedNums.season || seasonHint;
        const episode = parsedNums.episode || epNum;
        entries.push({
          id: `rl-${subId}`,
          provider: 'RegieLive (Română)',
          filename: `${releaseName}.srt`,
          language: 'ro',
          release:
            season && episode
              ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')} · ${releaseName}`
              : releaseName,
          downloadUrl: dlUrl,
          refererUrl: pageUrl,
          season,
          episode,
        });
      }
    }
    return entries;
  }

  // Movie page (no episod blocks)
  const subRegex = /<span[^>]*id="sub_(\d+)"[^>]*>([^<]+)<\/span>[\s\S]*?<a[^>]*href="(https:\/\/subtitrari\.regielive\.ro\/descarca-[^"]+\.zip)"/gi;
  let m: RegExpExecArray | null;
  while ((m = subRegex.exec(html)) !== null) {
    const subId = m[1];
    const releaseName = decodeHtmlEntities(m[2].trim());
    entries.push({
      id: `rl-${subId}`,
      provider: 'RegieLive (Română)',
      filename: `${releaseName}.srt`,
      language: 'ro',
      release: releaseName,
      downloadUrl: m[3],
      refererUrl: pageUrl,
    });
  }
  return entries;
}

async function fetchRegieLiveEntriesForShowOrUrl(
  pageOrSeriesUrl: string,
  targetSeason?: number,
): Promise<RegieLiveEntry[]> {
  const cleanUrl = pageOrSeriesUrl.split('#')[0];
  const html = await fetchRegieLiveHtml(cleanUrl);

  // Discover season links if this is a series page
  const baseSeriesMatch = cleanUrl.match(/^(https:\/\/subtitrari\.regielive\.ro\/[a-z0-9-]+-\d+\/)/i);
  const baseSeriesUrl = baseSeriesMatch ? baseSeriesMatch[1] : cleanUrl;
  const seasonUrlMap = new Map<number, string>();
  const seasonRegex = new RegExp(
    `href="(${baseSeriesUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}sezonul-(\\d+)/)"`,
    'gi',
  );
  let sm: RegExpExecArray | null;
  while ((sm = seasonRegex.exec(html)) !== null) {
    seasonUrlMap.set(Number(sm[2]), sm[1]);
  }
  // Check if root URL corresponds to another season (e.g. Sezonul 6 is at the root URL!)
  const rootSeasonMatch = html.match(
    new RegExp(`href="${baseSeriesUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*title="[^"]*sezon(?:ul)?\\s*(\\d+)`, 'i'),
  );
  const rootSeasonNum = rootSeasonMatch ? Number(rootSeasonMatch[1]) : undefined;
  const currentUrlSeasonMatch = cleanUrl.match(/\/sezonul-(\d+)\/?$/i);
  const currentSeasonHint = currentUrlSeasonMatch
    ? Number(currentUrlSeasonMatch[1])
    : rootSeasonNum;

  const results: RegieLiveEntry[] = [];
  if (typeof targetSeason === 'number') {
    if (currentSeasonHint === targetSeason) {
      results.push(...parseRegieLivePageEpisodes(html, cleanUrl, targetSeason));
    } else if (seasonUrlMap.has(targetSeason)) {
      const targetUrl = seasonUrlMap.get(targetSeason)!;
      const targetHtml = await fetchRegieLiveHtml(targetUrl);
      results.push(...parseRegieLivePageEpisodes(targetHtml, targetUrl, targetSeason));
    } else if (rootSeasonNum === targetSeason && cleanUrl !== baseSeriesUrl) {
      const rootHtml = await fetchRegieLiveHtml(baseSeriesUrl);
      results.push(...parseRegieLivePageEpisodes(rootHtml, baseSeriesUrl, targetSeason));
    } else {
      results.push(...parseRegieLivePageEpisodes(html, cleanUrl, currentSeasonHint));
    }
    return results;
  }

  // Fetch all seasons (plus root) when building full series index
  const pagesToFetch: Array<{ url: string; season?: number }> = [
    { url: cleanUrl, season: currentSeasonHint },
  ];
  if (cleanUrl !== baseSeriesUrl) {
    pagesToFetch.push({ url: baseSeriesUrl, season: rootSeasonNum });
  }
  for (const [sNum, sUrl] of seasonUrlMap.entries()) {
    if (sUrl !== cleanUrl) {
      pagesToFetch.push({ url: sUrl, season: sNum });
    }
  }

  for (const p of pagesToFetch) {
    try {
      const pageHtml = p.url === cleanUrl ? html : await fetchRegieLiveHtml(p.url);
      results.push(...parseRegieLivePageEpisodes(pageHtml, p.url, p.season));
    } catch {
      // skip unreachable season
    }
  }
  return results;
}

async function searchRegieLiveCatalog(
  queryOrUrl: string,
): Promise<Array<{ url: string; title: string; isSeries: boolean }>> {
  const trimmed = queryOrUrl.trim();
  if (/^https?:\/\/(?:www\.)?subtitrari\.regielive\.ro\//i.test(trimmed)) {
    return [{ url: trimmed, title: trimmed, isSeries: /sezonul-|-\d+\//i.test(trimmed) }];
  }

  const epNums = extractServerEpisodeNumbers(trimmed);
  const seriesQuery = epNums.season || epNums.episode
    ? cleanSeriesTitleServer(trimmed.replace(/\bS\d{1,2}E\d{1,3}\b.*$/i, '').trim())
    : cleanMovieTitle(trimmed);
  const q = seriesQuery || trimmed;
  if (q.length < 2) return [];

  const searchUrl = `https://subtitrari.regielive.ro/cautare.html?s=${encodeURIComponent(q)}`;
  const html = await fetchRegieLiveHtml(searchUrl);
  const ulIdx = html.indexOf('id="lista-filme"');
  if (ulIdx < 0) return [];
  const ulHtml = html.slice(ulIdx, ulIdx + 45000);
  const items: Array<{ url: string; title: string; isSeries: boolean }> = [];
  const seen = new Set<string>();

  const cardRegex = /<li[^>]*>[\s\S]*?<a href="(https:\/\/subtitrari\.regielive\.ro\/[a-z0-9-]+-\d+\/)"[^>]*>[\s\S]*?<img[^>]*alt="([^"]+)"[\s\S]*?<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = cardRegex.exec(ulHtml)) !== null) {
    const url = m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    const title = decodeHtmlEntities(m[2].trim());
    const isSeries = /tag-serial/i.test(m[0]);
    if (isReasonableTitleMatch(q, title)) {
      items.push({ url, title, isSeries });
    }
  }
  return items;
}

async function downloadRegieLiveZipAsSrtBuffer(
  downloadUrl: string,
  refererUrl: string,
): Promise<Buffer> {
  const res = await fetch(downloadUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Referer: refererUrl || 'https://subtitrari.regielive.ro/',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`RegieLive HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 40) {
    throw new Error('Răspuns invalid de la RegieLive');
  }
  // Check PK zip magic bytes
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    return await extractSubtitleFromZipBuffer(buf);
  }
  return buf;
}

interface SubtitleCatEntry {
  id: string;
  provider: string;
  filename: string;
  language: string;
  release: string;
  detailUrl: string;
  needsTranslation: boolean;
  season?: number;
  episode?: number;
}

async function searchSubtitleCat(
  queryOrUrl: string,
  preferredLang: 'ro' | 'en' = 'ro',
): Promise<SubtitleCatEntry[]> {
  const trimmed = queryOrUrl.trim();
  if (/^https?:\/\/(?:www\.)?subtitlecat\.com\/subs\/.+\.html/i.test(trimmed)) {
    const base = decodeURIComponent(path.basename(trimmed, '.html'));
    const nums = extractServerEpisodeNumbers(base);
    return [
      {
        id: `sc-${Buffer.from(trimmed).toString('base64url').slice(0, 16)}`,
        provider: preferredLang === 'ro' ? 'SubtitleCat (Tradu RO)' : 'SubtitleCat',
        filename: `${base}.srt`,
        language: preferredLang === 'ro' ? 'en→ro' : 'en',
        release: base,
        detailUrl: trimmed,
        needsTranslation: preferredLang === 'ro',
        season: nums.season,
        episode: nums.episode,
      },
    ];
  }

  let searchUrl = '';
  if (/^https?:\/\/(?:www\.)?subtitlecat\.com\//i.test(trimmed)) {
    const u = new URL(trimmed);
    if (!u.searchParams.has('show')) {
      u.searchParams.set('show', '1000');
    }
    searchUrl = u.toString();
  } else {
    const cleanQ = trimmed.replace(/\s+/g, ' ').trim();
    if (cleanQ.length < 2) return [];
    searchUrl = `https://www.subtitlecat.com/index.php?search=${encodeURIComponent(cleanQ)}&show=1000`;
  }

  const res = await fetch(searchUrl, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`SubtitleCat HTTP ${res.status}`);
  }
  const html = await res.text();
  const rows: SubtitleCatEntry[] = [];
  const seen = new Set<string>();
  const rowRegex = /<tr[^>]*>\s*<td>\s*<a[^>]*href="([^"]*subs\/[^"]+\.html)"[^>]*>([^<]+)<\/a>([^<]*)<\/td>/gi;
  let m: RegExpExecArray | null;
  while ((m = rowRegex.exec(html)) !== null) {
    const relHref = m[1].replace(/^\/+/, '');
    const detailUrl = `https://www.subtitlecat.com/${relHref}`;
    if (seen.has(detailUrl)) continue;
    seen.add(detailUrl);
    const title = decodeHtmlEntities(m[2].trim());
    const extraNote = decodeHtmlEntities((m[3] || '').trim());
    const nums = extractServerEpisodeNumbers(title);
    rows.push({
      id: `sc-${rows.length}-${Buffer.from(relHref).toString('base64url').slice(0, 12)}`,
      provider: preferredLang === 'ro' ? 'SubtitleCat (+ Traducere RO)' : 'SubtitleCat',
      filename: `${title}.srt`,
      language: preferredLang === 'ro' ? 'en→ro' : 'en',
      release: extraNote ? `${title} ${extraNote}` : title,
      detailUrl,
      needsTranslation: preferredLang === 'ro',
      season: nums.season,
      episode: nums.episode,
    });
  }
  return rows;
}

async function fetchSubtitleCatSrt(
  detailUrl: string,
  targetLang: 'ro' | 'en',
  autoTranslate: boolean,
): Promise<{ srtText: string; translated: boolean; sourceLang: string }> {
  const res = await fetch(detailUrl, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`SubtitleCat HTTP ${res.status}`);
  }
  const html = await res.text();

  // Check if target language already exists directly on SubtitleCat
  const directLangMatch = html.match(
    new RegExp(`id="download_${targetLang}"[^>]*href="([^"]+\\.srt)"`, 'i'),
  );
  if (directLangMatch?.[1]) {
    const fileUrl = new URL(directLangMatch[1], 'https://www.subtitlecat.com/').toString();
    const srtRes = await fetch(fileUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(10000),
    });
    if (srtRes.ok) {
      const buf = Buffer.from(await srtRes.arrayBuffer());
      if (buf.length > 30) {
        return {
          srtText: normalizeSrtContent(decodeSubtitleBuffer(buf), targetLang === 'ro'),
          translated: false,
          sourceLang: targetLang,
        };
      }
    }
  }

  // Otherwise locate -orig.srt or -en.srt
  let origUrl = '';
  const origBtnMatch = html.match(
    /translate_from_server_folder\(\s*['"][^'"]+['"]\s*,\s*['"]([^'"]+\.srt)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i,
  );
  if (origBtnMatch) {
    const folder = origBtnMatch[2].endsWith('/') ? origBtnMatch[2] : `${origBtnMatch[2]}/`;
    origUrl = new URL(`${folder}${origBtnMatch[1]}`, 'https://www.subtitlecat.com/').toString();
  }
  if (!origUrl) {
    const enMatch = html.match(/id="download_en"[^>]*href="([^"]+\.srt)"/i);
    if (enMatch?.[1]) {
      origUrl = new URL(enMatch[1], 'https://www.subtitlecat.com/').toString();
    }
  }
  if (!origUrl) {
    const anySrtMatch = html.match(/href="(\/subs\/[^"]+\.srt)"/i);
    if (anySrtMatch?.[1]) {
      origUrl = new URL(anySrtMatch[1], 'https://www.subtitlecat.com/').toString();
    }
  }
  if (!origUrl) {
    throw new Error('Nu am găsit fișierul .srt pe pagina SubtitleCat.');
  }

  const srtRes = await fetch(origUrl, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(10000),
  });
  if (!srtRes.ok) {
    throw new Error(`Descărcare SubtitleCat HTTP ${srtRes.status}`);
  }
  const rawBuf = Buffer.from(await srtRes.arrayBuffer());
  const decodedOrig = normalizeSrtContent(decodeSubtitleBuffer(rawBuf), false);

  if (autoTranslate && targetLang === 'ro') {
    const translated = await translateSrtContent(decodedOrig, 'ro');
    return { srtText: translated, translated: true, sourceLang: 'en' };
  }
  return {
    srtText: targetLang === 'ro' ? normalizeRomanianCedillas(decodedOrig) : decodedOrig,
    translated: false,
    sourceLang: 'en',
  };
}

interface GeneratedCue {
  startSec: number;
  endSec: number;
  text: string;
}

let sharedGeminiAi: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Serviciul de transcriere AI nu este configurat pe server.');
  }
  if (!sharedGeminiAi) {
    sharedGeminiAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedGeminiAi;
}

function formatMsToSrt(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const rem = clamped % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

function cuesToSrt(cues: GeneratedCue[]): string {
  const sorted = [...cues].sort((a, b) => a.startSec - b.startSec);
  return sorted
    .map((cue, idx) => {
      const start = formatMsToSrt(cue.startSec * 1000);
      const end = formatMsToSrt(Math.max(cue.endSec, cue.startSec + 0.5) * 1000);
      return `${idx + 1}\n${start} --> ${end}\n${cue.text.trim()}\n`;
    })
    .join('\n');
}

async function transcribeAudioChunkWithGemini(
  base64Audio: string,
  mimeType: string,
  chunkDurationSec: number,
  offsetSec: number,
  lang: 'ro' | 'en',
): Promise<GeneratedCue[]> {
  const ai = getGeminiClient();
  const targetLanguageLabel =
    lang === 'en'
      ? 'natural English (translate accurately if spoken in another language)'
      : 'natural Romanian with proper diacritics (ă, â, î, ș, ț; translate accurately if spoken in another language)';

  const prompt =
    `Listen carefully to this ${chunkDurationSec.toFixed(1)}-second movie audio clip. ` +
    `Transcribe all spoken dialogue and return timed subtitle cues in ${targetLanguageLabel}. ` +
    `Keep each cue concise (1-2 short lines), omit pure music/silence, and align startSec and endSec strictly within 0 to ${chunkDurationSec.toFixed(1)} seconds relative to the start of this clip. ` +
    `If there is no intelligible speech, return [].`;

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Audio,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                startSec: {
                  type: Type.NUMBER,
                  description: 'Cue start time in seconds relative to clip start (0..chunkDuration).',
                },
                endSec: {
                  type: Type.NUMBER,
                  description: 'Cue end time in seconds relative to clip start.',
                },
                text: {
                  type: Type.STRING,
                  description: 'Subtitle text (max 2 short lines).',
                },
              },
              required: ['startSec', 'endSec', 'text'],
            },
          },
        },
      });

      const rawJson = (response.text ?? '[]').trim();
      const parsed = JSON.parse(rawJson) as Array<{
        startSec?: number;
        endSec?: number;
        text?: string;
      }>;
      if (!Array.isArray(parsed)) return [];

      const cues: GeneratedCue[] = [];
      for (const row of parsed) {
        const cleanText = normalizeRomanianCedillas(String(row.text || '').trim());
        if (!cleanText) continue;
        const relStart = Math.max(0, Math.min(chunkDurationSec - 0.2, Number(row.startSec ?? 0)));
        const rawEnd = Number(row.endSec ?? relStart + 2);
        const relEnd = Math.max(relStart + 0.5, Math.min(chunkDurationSec, rawEnd));
        if (!Number.isFinite(relStart) || !Number.isFinite(relEnd)) continue;
        cues.push({
          startSec: offsetSec + relStart,
          endSec: offsetSec + relEnd,
          text: cleanText,
        });
      }
      return cues;
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Eroare la transcrierea audio AI');
}

const TRANSMISSION_STATUS_MAP: Record<number, string> = {
  0: 'Oprit',
  1: 'Verificare în așteptare',
  2: 'Se verifică',
  3: 'În așteptare',
  4: 'Se descarcă',
  5: 'Seed în așteptare',
  6: 'Seeding',
};

let cachedTransmissionSessionId = '';

async function callTransmissionRpc(
  cfg: ServerConfig,
  method: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cachedTransmissionSessionId) {
    headers['X-Transmission-Session-Id'] = cachedTransmissionSessionId;
  }
  if (cfg.transmissionUsername || cfg.transmissionPassword) {
    const auth = Buffer.from(`${cfg.transmissionUsername}:${cfg.transmissionPassword}`).toString('base64');
    headers.Authorization = `Basic ${auth}`;
  }

  const body = JSON.stringify({ method, arguments: args });
  let res = await fetch(cfg.transmissionRpcUrl, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(4000),
  });

  if (res.status === 409) {
    const sessionId = res.headers.get('x-transmission-session-id');
    if (sessionId) {
      cachedTransmissionSessionId = sessionId;
      headers['X-Transmission-Session-Id'] = sessionId;
      res = await fetch(cfg.transmissionRpcUrl, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(4000),
      });
    }
  }

  if (!res.ok) {
    throw new Error(`Transmission RPC HTTP ${res.status}`);
  }

  const json = (await res.json()) as { result: string; arguments?: Record<string, unknown> };
  if (json.result !== 'success') {
    throw new Error(json.result || 'Transmission RPC error');
  }
  return json.arguments || {};
}

// ---- Authentication, Media Tickets & Private Remote Tunnel Access ----

interface StoredAuthRecord {
  username: string;
  salt: string;
  hash: string;
  updatedAt: number;
}

const SESSION_SECRET = process.env.CINENAS_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const MEDIA_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MEDIA_TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_COOKIE_NAME = 'cinenas_sid';
const activeSessions = new Map<string, { username: string; expiresAt: number; persistent?: boolean }>();
const loginFailures = new Map<string, { count: number; lockedUntil: number }>();

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function loadPersistentSessionsFromDisk(): void {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')) as Record<
      string,
      { username?: string; expiresAt?: number }
    >;
    const now = Date.now();
    let pruned = false;
    for (const [hash, rec] of Object.entries(raw || {})) {
      if (
        typeof rec?.username === 'string' &&
        typeof rec?.expiresAt === 'number' &&
        rec.expiresAt > now
      ) {
        activeSessions.set(hash, {
          username: rec.username,
          expiresAt: rec.expiresAt,
          persistent: true,
        });
      } else {
        pruned = true;
      }
    }
    if (pruned) savePersistentSessionsToDisk();
  } catch {
    // ignore corrupt sessions file
  }
}

function savePersistentSessionsToDisk(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const now = Date.now();
    const out: Record<string, { username: string; expiresAt: number }> = {};
    for (const [hash, rec] of activeSessions.entries()) {
      if (rec.persistent && rec.expiresAt > now) {
        out[hash] = { username: rec.username, expiresAt: rec.expiresAt };
      }
    }
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(out, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // ignore write error
  }
}

function clearAllSessions(): void {
  activeSessions.clear();
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      fs.unlinkSync(SESSIONS_FILE);
    }
  } catch {
    // ignore
  }
}

loadPersistentSessionsFromDisk();

function getEnvCredentials(): { username: string; password: string } | null {
  const password = process.env.CINENAS_PASSWORD?.trim() || '';
  if (!password) return null;
  const username = process.env.CINENAS_USERNAME?.trim() || 'admin';
  return { username, password };
}

let authRecordCache: {
  exists: boolean;
  mtimeMs: number;
  size: number;
  record: StoredAuthRecord | null;
} | null = null;

function loadAuthRecord(): StoredAuthRecord | null {
  try {
    if (!fs.existsSync(AUTH_FILE)) {
      authRecordCache = { exists: false, mtimeMs: 0, size: 0, record: null };
      return null;
    }
    const stat = fs.statSync(AUTH_FILE);
    if (
      authRecordCache &&
      authRecordCache.exists &&
      authRecordCache.mtimeMs === stat.mtimeMs &&
      authRecordCache.size === stat.size
    ) {
      return authRecordCache.record;
    }
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) as Partial<StoredAuthRecord>;
    if (
      typeof raw.username === 'string' &&
      raw.username.trim() &&
      typeof raw.salt === 'string' &&
      typeof raw.hash === 'string'
    ) {
      const record: StoredAuthRecord = {
        username: raw.username.trim(),
        salt: raw.salt,
        hash: raw.hash,
        updatedAt: Number(raw.updatedAt) || Date.now(),
      };
      authRecordCache = { exists: true, mtimeMs: stat.mtimeMs, size: stat.size, record };
      return record;
    }
    authRecordCache = { exists: true, mtimeMs: stat.mtimeMs, size: stat.size, record: null };
  } catch {
    authRecordCache = null;
  }
  return null;
}

function saveAuthRecord(username: string, password: string): StoredAuthRecord {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const record: StoredAuthRecord = {
    username: username.trim(),
    salt,
    hash,
    updatedAt: Date.now(),
  };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
  authRecordCache = null;
  return record;
}

function clearAuthRecord(): void {
  if (fs.existsSync(AUTH_FILE)) {
    fs.unlinkSync(AUTH_FILE);
  }
  authRecordCache = null;
  clearAllSessions();
}

function isPasswordConfigured(): boolean {
  return Boolean(getEnvCredentials() || loadAuthRecord());
}

function getConfiguredUsername(): string | undefined {
  const envCreds = getEnvCredentials();
  if (envCreds) return envCreds.username;
  return loadAuthRecord()?.username;
}

function timingSafeEqualText(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function verifyCredentials(usernameInput: string, passwordInput: string): string | null {
  const cleanUser = usernameInput.trim();
  const envCreds = getEnvCredentials();
  if (envCreds) {
    const userOk = timingSafeEqualText(cleanUser.toLowerCase(), envCreds.username.toLowerCase());
    const passOk = timingSafeEqualText(passwordInput, envCreds.password);
    return userOk && passOk ? envCreds.username : null;
  }

  const record = loadAuthRecord();
  if (!record) return null;
  const userOk = timingSafeEqualText(cleanUser.toLowerCase(), record.username.toLowerCase());
  const derived = crypto.scryptSync(passwordInput, record.salt, 64);
  const stored = Buffer.from(record.hash, 'hex');
  const passOk = stored.length === derived.length && crypto.timingSafeEqual(derived, stored);
  return userOk && passOk ? record.username : null;
}

function createSessionToken(username: string, rememberMe = true): string {
  const raw = crypto.randomBytes(32).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(raw).digest('base64url').slice(0, 16);
  const token = `${raw}.${sig}`;
  const ttl = rememberMe ? REMEMBER_SESSION_TTL_MS : SESSION_TTL_MS;
  activeSessions.set(hashSessionToken(token), {
    username,
    expiresAt: Date.now() + ttl,
    persistent: rememberMe,
  });
  if (rememberMe) {
    savePersistentSessionsToDisk();
  }
  return token;
}

function revokeSessionToken(token: string): void {
  if (!token) return;
  const tokenHash = hashSessionToken(token);
  const prev = activeSessions.get(tokenHash);
  activeSessions.delete(tokenHash);
  if (prev?.persistent) {
    savePersistentSessionsToDisk();
  }
}

function parseCookies(req: Request): Record<string, string> {
  const raw = String(req.headers.cookie || '');
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function getBearerToken(req: Request): string {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.toLowerCase().startsWith('bearer ')) return '';
  return authHeader.slice(7).trim();
}

function getRequestToken(req: Request): string {
  return getBearerToken(req) || parseCookies(req)[SESSION_COOKIE_NAME] || '';
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  const cfVisitor = String(req.headers['cf-visitor'] || '').toLowerCase();
  return cfVisitor.includes('"https"');
}

function setSessionCookie(res: Response, req: Request, token: string, rememberMe: boolean): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (rememberMe) {
    parts.push(`Max-Age=${Math.floor(REMEMBER_SESSION_TTL_MS / 1000)}`);
  }
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response, req: Request): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isValidSessionToken(token: string): boolean {
  if (!token) return false;
  const tokenHash = hashSessionToken(token);
  const entry = activeSessions.get(tokenHash);
  if (!entry) return false;
  if (entry.expiresAt < Date.now()) {
    activeSessions.delete(tokenHash);
    if (entry.persistent) savePersistentSessionsToDisk();
    return false;
  }
  return true;
}

function createMediaTicket(): string {
  const exp = Date.now() + MEDIA_TICKET_TTL_MS;
  const payload = `${exp}.media`;
  const sig = crypto.createHmac('sha256', MEDIA_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyMediaTicket(ticket: string): boolean {
  if (!ticket) return false;
  const parts = ticket.split('.');
  if (parts.length !== 3) return false;
  const [expStr, scope, sig] = parts;
  if (scope !== 'media') return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const expectedSig = crypto
    .createHmac('sha256', MEDIA_SECRET)
    .update(`${expStr}.${scope}`)
    .digest('base64url');
  return timingSafeEqualText(sig, expectedSig);
}

function isExternalTunnelRequest(req: Request): boolean {
  return Boolean(req.headers['cf-ray'] || req.headers['cf-connecting-ip'] || req.headers['cf-visitor']);
}

const CLOUDFLARED_ASSETS: Record<string, string> = {
  arm: 'cloudflared-linux-armhf',
  arm64: 'cloudflared-linux-arm64',
  x64: 'cloudflared-linux-amd64',
};

const TUNNEL_TOKEN_RE = /^[A-Za-z0-9._=-]{20,2048}$/;

interface RemoteTunnelRuntimeState {
  status: 'stopped' | 'installing' | 'starting' | 'running' | 'error';
  mode: 'quick' | 'token';
  publicUrl?: string;
  error?: string;
  startedAt?: number;
  logs: string[];
  child: ChildProcess | null;
}

const remoteTunnelState: RemoteTunnelRuntimeState = {
  status: 'stopped',
  mode: 'quick',
  logs: [],
  child: null,
};

function pushTunnelLog(line: string, redactToken?: string): void {
  const clean = (redactToken ? line.split(redactToken).join('[TOKEN]') : line).trim();
  if (!clean) return;
  remoteTunnelState.logs.push(clean);
  if (remoteTunnelState.logs.length > 30) {
    remoteTunnelState.logs.splice(0, remoteTunnelState.logs.length - 30);
  }
}

function detectCloudflaredBinary(): string | null {
  const candidates = [
    path.join(BIN_DIR, 'cloudflared'),
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared',
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return p;
      }
    } catch {
      // ignore stat errors
    }
  }
  return null;
}

async function ensureCloudflaredInstalled(): Promise<string> {
  const existing = detectCloudflaredBinary();
  if (existing) return existing;

  if (process.platform !== 'linux') {
    throw new Error('Tunelul Cloudflare integrat se instalează automat pe NAS Linux (Debian ARM/x64).');
  }
  const asset = CLOUDFLARED_ASSETS[os.arch()];
  if (!asset) {
    throw new Error(`Arhitectură nesuportată pentru cloudflared: ${os.arch()}`);
  }

  remoteTunnelState.status = 'installing';
  remoteTunnelState.error = undefined;
  pushTunnelLog(`Se descarcă ${asset} de pe GitHub Releases...`);

  const downloadUrl = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
  const res = await fetch(downloadUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': 'CineNAS/1.0' },
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    throw new Error(`Descărcarea cloudflared a eșuat (HTTP ${res.status}).`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 5_000_000) {
    throw new Error('Fișierul cloudflared descărcat este incomplet.');
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const target = path.join(BIN_DIR, 'cloudflared');
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, target);
  pushTunnelLog(`cloudflared instalat în ${target} (${Math.round(buf.length / 1024 / 1024)} MB).`);
  return target;
}

function stopCloudflareTunnel(): void {
  const proc = remoteTunnelState.child;
  remoteTunnelState.child = null;
  if (proc && !proc.killed) {
    try {
      proc.kill('SIGTERM');
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500);
    } catch {
      // ignore kill error
    }
  }
  remoteTunnelState.status = 'stopped';
  remoteTunnelState.publicUrl = undefined;
  remoteTunnelState.startedAt = undefined;
}

async function startCloudflareTunnel(
  port: number,
  requestedMode: 'quick' | 'token',
  tokenOverride?: string,
): Promise<void> {
  if (!isPasswordConfigured()) {
    throw new Error('Setează mai întâi un utilizator și o parolă înainte de a porni accesul extern.');
  }

  const cfg = loadConfig();
  const mode: 'quick' | 'token' = requestedMode === 'token' ? 'token' : 'quick';
  const token = (tokenOverride ?? cfg.remoteTunnelToken ?? '').trim();

  if (mode === 'token' && !TUNNEL_TOKEN_RE.test(token)) {
    throw new Error('Tokenul Cloudflare Tunnel este invalid sau lipsește.');
  }

  if (remoteTunnelState.child) {
    stopCloudflareTunnel();
  }

  remoteTunnelState.mode = mode;
  remoteTunnelState.error = undefined;
  remoteTunnelState.publicUrl = undefined;
  remoteTunnelState.logs = [];

  const binPath = await ensureCloudflaredInstalled();
  const args =
    mode === 'token'
      ? ['tunnel', '--no-autoupdate', 'run', '--token', token]
      : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];

  remoteTunnelState.status = 'starting';
  remoteTunnelState.startedAt = Date.now();
  pushTunnelLog(
    mode === 'token'
      ? 'Se pornește tunelul privat cu token Cloudflare...'
      : `Se pornește tunelul criptat către http://127.0.0.1:${port}...`,
  );

  const child = spawn(binPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });
  remoteTunnelState.child = child;

  const handleChunk = (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      pushTunnelLog(line, mode === 'token' ? token : undefined);

      if (mode === 'quick') {
        const match = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i);
        if (match) {
          remoteTunnelState.publicUrl = match[0];
          remoteTunnelState.status = 'running';
          remoteTunnelState.error = undefined;
        }
      } else if (/Registered tunnel connection/i.test(line)) {
        remoteTunnelState.status = 'running';
        remoteTunnelState.error = undefined;
      }
    }
  };

  child.stdout?.on('data', handleChunk);
  child.stderr?.on('data', handleChunk);

  child.on('error', (err) => {
    if (remoteTunnelState.child === child) {
      remoteTunnelState.child = null;
      remoteTunnelState.status = 'error';
      remoteTunnelState.error = `Eroare cloudflared: ${err.message}`;
    }
  });

  child.on('exit', (code, signal) => {
    if (remoteTunnelState.child === child) {
      remoteTunnelState.child = null;
      if (remoteTunnelState.status !== 'stopped') {
        remoteTunnelState.status = code === 0 ? 'stopped' : 'error';
        if (code !== 0) {
          remoteTunnelState.error = `Tunelul s-a oprit (cod ${code ?? signal ?? 'necunoscut'}).`;
        }
      }
    }
  });

  // Wait briefly (up to 10s) so first response often already includes the live URL
  const getTunnelStatus = (): RemoteTunnelRuntimeState['status'] => remoteTunnelState.status;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const currentStatus = getTunnelStatus();
    if (currentStatus === 'running' || currentStatus === 'error' || currentStatus === 'stopped') {
      break;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
}

async function detectTailscaleInfo(): Promise<{
  tailscaleInstalled: boolean;
  tailscaleConnected: boolean;
  tailscaleIp?: string;
  tailscaleDns?: string;
  tailscaleHttpsUrl?: string;
  tailscaleAuthUrl?: string;
  tunSupported: boolean;
}> {
  const tunSupported = fs.existsSync('/dev/net/tun');
  const candidates = ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];
  let bin = candidates.find((p) => fs.existsSync(p)) || '';
  if (!bin && process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('which', ['tailscale'], { timeout: 1500 });
      bin = stdout.trim();
    } catch {
      bin = '';
    }
  }
  if (!bin) {
    return { tailscaleInstalled: false, tailscaleConnected: false, tunSupported };
  }

  try {
    const { stdout } = await execFileAsync(bin, ['status', '--json'], { timeout: 2500 });
    const parsed = JSON.parse(stdout) as {
      BackendState?: string;
      AuthURL?: string;
      Self?: { TailscaleIPs?: string[]; DNSName?: string };
    };
    const ip4 = parsed.Self?.TailscaleIPs?.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
    const dns = parsed.Self?.DNSName ? parsed.Self.DNSName.replace(/\.$/, '') : undefined;
    const connected = parsed.BackendState === 'Running' && Boolean(ip4);

    let tailscaleHttpsUrl: string | undefined;
    if (connected && dns) {
      try {
        const { stdout: serveOut } = await execFileAsync(bin, ['serve', 'status', '--json'], {
          timeout: 2000,
        });
        const serveJson = JSON.parse(serveOut || '{}') as {
          Web?: Record<string, unknown>;
          TCP?: Record<string, unknown>;
        };
        const webKeys = Object.keys(serveJson.Web || {});
        if (webKeys.some((k) => k.endsWith(':443') || k.includes(dns))) {
          tailscaleHttpsUrl = `https://${dns}`;
        }
      } catch {
        // serve status unavailable or no serve configured
      }
    }

    return {
      tailscaleInstalled: true,
      tailscaleConnected: connected,
      tailscaleIp: ip4,
      tailscaleDns: dns,
      tailscaleHttpsUrl,
      tailscaleAuthUrl: parsed.AuthURL || undefined,
      tunSupported,
    };
  } catch {
    return { tailscaleInstalled: true, tailscaleConnected: false, tunSupported };
  }
}

async function buildRemoteStatusPayload() {
  const cfg = loadConfig();
  const binPath = detectCloudflaredBinary();
  const ts = await detectTailscaleInfo();
  const serverPort = Number(process.env.PORT || 3000);
  return {
    cloudflaredInstalled: Boolean(binPath),
    cloudflaredPath: binPath || undefined,
    arch: `${os.platform()}/${os.arch()}`,
    mode: remoteTunnelState.child ? remoteTunnelState.mode : cfg.remoteMode || 'quick',
    status: remoteTunnelState.status,
    publicUrl: remoteTunnelState.publicUrl,
    error: remoteTunnelState.error,
    autoStart: Boolean(cfg.remoteAutoStart),
    hasTunnelToken: Boolean(cfg.remoteTunnelToken),
    tailscaleInstalled: ts.tailscaleInstalled,
    tailscaleConnected: ts.tailscaleConnected,
    tailscaleIp: ts.tailscaleIp,
    tailscaleDns: ts.tailscaleDns,
    tailscaleHttpsUrl: ts.tailscaleHttpsUrl,
    tailscaleAuthUrl: ts.tailscaleAuthUrl,
    serverPort,
    tunSupported: ts.tunSupported,
    startedAt: remoteTunnelState.startedAt,
    logs: remoteTunnelState.logs,
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    next();
  });

  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /\n');
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, version: '1.7' });
  });

  app.get('/api/auth/status', (req: Request, res: Response) => {
    const passwordEnabled = isPasswordConfigured();
    const viaTunnel = isExternalTunnelRequest(req);
    const blockedExternalUnsecured = viaTunnel && !passwordEnabled;
    const token = getRequestToken(req);
    const authenticated = passwordEnabled
      ? isValidSessionToken(token)
      : !blockedExternalUnsecured;

    res.json({
      passwordEnabled,
      username: passwordEnabled ? getConfiguredUsername() : undefined,
      hasEnvCredentials: Boolean(getEnvCredentials()),
      authenticated,
      viaTunnel,
      blockedExternalUnsecured,
      mediaToken: passwordEnabled && authenticated ? createMediaTicket() : undefined,
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const passwordEnabled = isPasswordConfigured();
    const viaTunnel = isExternalTunnelRequest(req);
    if (viaTunnel && !passwordEnabled) {
      res.status(403).json({
        error: 'Accesul extern este blocat până setezi un utilizator și o parolă din rețeaua locală.',
      });
      return;
    }

    if (!passwordEnabled) {
      res.json({ ok: true, authenticated: true });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const failState = loginFailures.get(clientIp);
    if (failState && failState.lockedUntil > Date.now()) {
      const waitSec = Math.ceil((failState.lockedUntil - Date.now()) / 1000);
      res.status(429).json({
        error: `Prea multe încercări eșuate. Încearcă din nou în ${waitSec} secunde.`,
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rememberMe = req.body?.rememberMe !== false;
    const verifiedUser = verifyCredentials(username, password);
    if (!verifiedUser) {
      const nextCount = (failState?.count || 0) + 1;
      loginFailures.set(clientIp, {
        count: nextCount,
        lockedUntil: nextCount >= 5 ? Date.now() + 60_000 : 0,
      });
      res.status(401).json({ error: 'Utilizator sau parolă incorectă.' });
      return;
    }

    loginFailures.delete(clientIp);
    const token = createSessionToken(verifiedUser, rememberMe);
    setSessionCookie(res, req, token, rememberMe);
    res.json({
      ok: true,
      username: verifiedUser,
      token,
      mediaToken: createMediaTicket(),
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = getRequestToken(req);
    revokeSessionToken(token);
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  app.post('/api/auth/set-credentials', (req: Request, res: Response) => {
    if (getEnvCredentials()) {
      res.status(400).json({
        error: 'Contul este blocat prin variabilele CINENAS_USERNAME / CINENAS_PASSWORD din systemd/.env.',
      });
      return;
    }

    const viaTunnel = isExternalTunnelRequest(req);
    const configured = isPasswordConfigured();
    if (viaTunnel && !configured) {
      res.status(403).json({
        error: 'Setarea inițială a contului este permisă doar din rețeaua locală.',
      });
      return;
    }

    if (configured && !isValidSessionToken(getRequestToken(req))) {
      res.status(401).json({ error: 'Autentificare necesară pentru modificarea contului.' });
      return;
    }

    const clear = Boolean(req.body?.clear);
    if (clear) {
      if (remoteTunnelState.status !== 'stopped') {
        res.status(400).json({
          error: 'Oprește mai întâi tunelul de acces extern înainte să dezactivezi parola.',
        });
        return;
      }
      clearAuthRecord();
      clearSessionCookie(res, req);
      res.json({ ok: true, passwordEnabled: false });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) {
      res.status(400).json({
        error: 'Utilizatorul trebuie să aibă între 3 și 40 caractere (litere, cifre, ., _, -).',
      });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({
        error: 'Parola trebuie să aibă cel puțin 6 caractere.',
      });
      return;
    }

    saveAuthRecord(username, password);
    clearAllSessions();
    const token = createSessionToken(username, true);
    setSessionCookie(res, req, token, true);
    res.json({
      ok: true,
      passwordEnabled: true,
      username,
      token,
      mediaToken: createMediaTicket(),
    });
  });

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health' || req.path.startsWith('/auth/')) {
      next();
      return;
    }

    const passwordEnabled = isPasswordConfigured();
    const viaTunnel = isExternalTunnelRequest(req);
    if (viaTunnel && !passwordEnabled) {
      res.status(403).json({
        error: 'Accesul extern este blocat până setezi un utilizator și o parolă din rețeaua locală.',
      });
      return;
    }

    if (!passwordEnabled) {
      next();
      return;
    }

    const reqToken = getRequestToken(req);
    if (isValidSessionToken(reqToken)) {
      next();
      return;
    }

    const isMediaReadRoute =
      req.method === 'GET' &&
      (req.path === '/stream' ||
        req.path === '/poster' ||
        req.path === '/subtitle' ||
        req.path === '/subtitle/cues');
    if (isMediaReadRoute && verifyMediaTicket(String(req.query.mt || ''))) {
      next();
      return;
    }

    res.status(401).json({ error: 'Autentificare necesară' });
  });

  app.get('/api/remote/status', async (_req: Request, res: Response) => {
    res.json(await buildRemoteStatusPayload());
  });

  app.post('/api/remote/config', async (req: Request, res: Response) => {
    const current = loadConfig();
    const body = req.body || {};
    const next: ServerConfig = {
      ...current,
      remoteAutoStart:
        typeof body.autoStart === 'boolean' ? body.autoStart : Boolean(current.remoteAutoStart),
      remoteMode: body.mode === 'token' || body.mode === 'quick' ? body.mode : current.remoteMode || 'quick',
    };

    if (typeof body.tunnelToken === 'string') {
      const trimmed = body.tunnelToken.trim();
      if (trimmed === '') {
        next.remoteTunnelToken = undefined;
      } else {
        if (!TUNNEL_TOKEN_RE.test(trimmed)) {
          res.status(400).json({ error: 'Format token Cloudflare invalid.' });
          return;
        }
        next.remoteTunnelToken = trimmed;
      }
    }

    saveConfig(next);
    res.json(await buildRemoteStatusPayload());
  });

  app.post('/api/remote/start', async (req: Request, res: Response) => {
    const body = req.body || {};
    const viaTunnel = isExternalTunnelRequest(req);
    let newlyIssuedAuth: { username: string; token: string; mediaToken: string } | null = null;

    if (!isPasswordConfigured()) {
      if (viaTunnel) {
        res.status(403).json({
          error: 'Configurează utilizatorul și parola din rețeaua locală înainte de accesul extern.',
        });
        return;
      }
      const setupUsername = typeof body.setupUsername === 'string' ? body.setupUsername.trim() : '';
      const setupPassword = typeof body.setupPassword === 'string' ? body.setupPassword : '';
      if (!setupUsername || !setupPassword) {
        res.status(400).json({
          error: 'Pentru protecție privată, setează mai întâi un utilizator și o parolă.',
        });
        return;
      }
      if (!/^[A-Za-z0-9._-]{3,40}$/.test(setupUsername)) {
        res.status(400).json({
          error: 'Utilizatorul trebuie să aibă 3–40 caractere (litere, cifre, ., _, -).',
        });
        return;
      }
      if (setupPassword.length < 6 || setupPassword.length > 128) {
        res.status(400).json({ error: 'Parola trebuie să aibă cel puțin 6 caractere.' });
        return;
      }
      saveAuthRecord(setupUsername, setupPassword);
      clearAllSessions();
      const issuedToken = createSessionToken(setupUsername, true);
      setSessionCookie(res, req, issuedToken, true);
      newlyIssuedAuth = {
        username: setupUsername,
        token: issuedToken,
        mediaToken: createMediaTicket(),
      };
    }

    const current = loadConfig();
    const mode: 'quick' | 'token' =
      body.mode === 'token' || body.mode === 'quick' ? body.mode : current.remoteMode || 'quick';
    const nextCfg: ServerConfig = {
      ...current,
      remoteMode: mode,
      remoteAutoStart:
        typeof body.autoStart === 'boolean' ? body.autoStart : Boolean(current.remoteAutoStart),
    };

    if (typeof body.tunnelToken === 'string' && body.tunnelToken.trim()) {
      const trimmedToken = body.tunnelToken.trim();
      if (!TUNNEL_TOKEN_RE.test(trimmedToken)) {
        res.status(400).json({ error: 'Tokenul Cloudflare introdus nu are un format valid.' });
        return;
      }
      nextCfg.remoteTunnelToken = trimmedToken;
    }
    saveConfig(nextCfg);

    try {
      const serverPort = Number(process.env.PORT || 3000);
      await startCloudflareTunnel(serverPort, mode, nextCfg.remoteTunnelToken);
      const status = await buildRemoteStatusPayload();
      res.json({
        ...status,
        ...(newlyIssuedAuth ? { auth: newlyIssuedAuth } : {}),
      });
    } catch (err) {
      remoteTunnelState.status = 'error';
      remoteTunnelState.error =
        err instanceof Error ? err.message : 'Nu s-a putut porni tunelul Cloudflare.';
      res.status(500).json({
        error: remoteTunnelState.error,
        status: await buildRemoteStatusPayload(),
      });
    }
  });

  app.post('/api/remote/stop', async (_req: Request, res: Response) => {
    stopCloudflareTunnel();
    res.json(await buildRemoteStatusPayload());
  });

  app.post('/api/remote/tailscale-up', async (_req: Request, res: Response) => {
    const ts = await detectTailscaleInfo();
    if (!ts.tailscaleInstalled) {
      res.status(400).json({
        error: 'Tailscale nu este instalat încă pe NAS. Folosește comanda de instalare din panou.',
      });
      return;
    }
    if (ts.tailscaleConnected) {
      res.json(await buildRemoteStatusPayload());
      return;
    }

    let authUrl = ts.tailscaleAuthUrl;
    try {
      const { stdout, stderr } = await execFileAsync('tailscale', ['up', '--timeout=5s'], {
        timeout: 6500,
      }).catch((e: { stdout?: string; stderr?: string }) => ({
        stdout: String(e?.stdout || ''),
        stderr: String(e?.stderr || ''),
      }));
      const combined = `${stdout}\n${stderr}`;
      const m = combined.match(/https:\/\/login\.tailscale\.com\/\S+/i);
      if (m) authUrl = m[0];
    } catch {
      // ignore timeout while waiting for user browser approval
    }

    const payload = await buildRemoteStatusPayload();
    res.json({
      ...payload,
      tailscaleAuthUrl: authUrl || payload.tailscaleAuthUrl,
    });
  });

  app.post('/api/remote/tailscale-serve', async (_req: Request, res: Response) => {
    const ts = await detectTailscaleInfo();
    if (!ts.tailscaleInstalled || !ts.tailscaleConnected) {
      res.status(400).json({
        error: 'Conectează mai întâi NAS-ul la Tailscale înainte de a activa HTTPS.',
      });
      return;
    }

    const serverPort = Number(process.env.PORT || 3000);
    const runServe = async (args: string[]) => {
      try {
        const { stdout, stderr } = await execFileAsync('tailscale', args, { timeout: 10000 });
        return { ok: true, output: `${stdout}\n${stderr}`.trim() };
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string; message?: string };
        return {
          ok: false,
          output: `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`.trim(),
        };
      }
    };

    let attempt = await runServe(['serve', '--bg', String(serverPort)]);
    if (!attempt.ok && /unknown flag|flag provided|usage/i.test(attempt.output)) {
      attempt = await runServe(['serve', 'https', '/', `http://127.0.0.1:${serverPort}`]);
    }

    const actionMatch = attempt.output.match(/https:\/\/login\.tailscale\.com\/\S+/i);
    const actionUrl = actionMatch ? actionMatch[0].replace(/[.,);]+$/, '') : undefined;
    const payload = await buildRemoteStatusPayload();

    if (payload.tailscaleHttpsUrl || attempt.ok) {
      res.json({
        ...payload,
        tailscaleServeActionUrl: actionUrl,
      });
      return;
    }

    res.status(actionUrl ? 200 : 400).json({
      ...payload,
      tailscaleServeActionUrl: actionUrl,
      error: actionUrl
        ? 'Tailscale cere activarea „HTTPS Certificates” o singură dată în panoul tău Tailscale. Apasă link-ul de mai jos, dă Enable, apoi apasă din nou Activează HTTPS.'
        : attempt.output.slice(0, 320) || 'Nu s-a putut porni Tailscale Serve HTTPS.',
    });
  });

  let updatingFromGit = false;
  let getActiveHeavyTaskReason: (() => string | null) | null = null;

  const NICE_BIN = ['/usr/bin/nice', '/bin/nice'].find((p) => fs.existsSync(p)) || '';
  const IONICE_BIN = ['/usr/bin/ionice', '/bin/ionice'].find((p) => fs.existsSync(p)) || '';

  function wrapLowPriority(bin: string, args: string[]): { bin: string; args: string[] } {
    let cmd = bin;
    let cmdArgs = args;
    if (IONICE_BIN) {
      cmdArgs = ['-c', '3', cmd, ...cmdArgs];
      cmd = IONICE_BIN;
    }
    if (NICE_BIN) {
      cmdArgs = ['-n', '19', cmd, ...cmdArgs];
      cmd = NICE_BIN;
    }
    return { bin: cmd, args: cmdArgs };
  }

  app.get('/api/system/git-status', async (_req: Request, res: Response) => {
    const gitDir = path.join(__dirname, '.git');
    if (!fs.existsSync(gitDir)) {
      res.json({ isGitRepo: false });
      return;
    }
    try {
      const [{ stdout: commitOut }, { stdout: branchOut }, { stdout: remoteOut }] = await Promise.all([
        execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, timeout: 4000 }),
        execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: __dirname, timeout: 4000 }),
        execFileAsync('git', ['remote', 'get-url', 'origin'], { cwd: __dirname, timeout: 4000 }).catch(() => ({
          stdout: '',
        })),
      ]);
      res.json({
        isGitRepo: true,
        commit: commitOut.trim(),
        branch: branchOut.trim(),
        remoteUrl: remoteOut.trim().replace(/\/\/[^@]+@/, '//***@'),
      });
    } catch {
      res.json({ isGitRepo: false });
    }
  });

  app.post('/api/system/update', async (req: Request, res: Response) => {
    const gitDir = path.join(__dirname, '.git');
    if (!fs.existsSync(gitDir)) {
      res.status(400).json({
        error: 'Folderul /opt/cinenas nu este conectat încă la un repository GitHub.',
      });
      return;
    }
    if (updatingFromGit) {
      res.status(409).json({ error: 'O actualizare este deja în curs.' });
      return;
    }
    const busyReason = getActiveHeavyTaskReason?.();
    if (busyReason) {
      res.status(409).json({
        error: `${busyReason} Așteaptă finalizarea sau oprește procesul înainte de actualizare (protecție anti-blocare 512MB RAM).`,
      });
      return;
    }

    updatingFromGit = true;
    req.setTimeout(0);
    res.setTimeout(0);
    const npmBin = fs.existsSync('/usr/local/bin/npm') ? '/usr/local/bin/npm' : 'npm';
    const buildEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_OPTIONS: '--max-old-space-size=320',
      VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true',
      RAYON_NUM_THREADS: '1',
      UV_THREADPOOL_SIZE: '2',
      CI: 'true',
    };
    const builtCommitFile = path.join(__dirname, 'dist', '.built-commit');
    const distIndexFile = path.join(__dirname, 'dist', 'index.html');

    try {
      const { stdout: prevHeadRaw } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: __dirname,
        timeout: 5000,
      });
      const prevHead = prevHeadRaw.trim();

      await execFileAsync('git', ['pull', '--ff-only'], {
        cwd: __dirname,
        timeout: 30000,
      });

      const { stdout: nextHeadRaw } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: __dirname,
        timeout: 5000,
      });
      const nextHead = nextHeadRaw.trim();
      const forceRebuild = Boolean(req.body?.forceRebuild);
      const lastBuiltCommit = fs.existsSync(builtCommitFile)
        ? fs.readFileSync(builtCommitFile, 'utf8').trim()
        : '';
      const hasBuiltDist = fs.existsSync(distIndexFile) && lastBuiltCommit === nextHead;

      if (prevHead === nextHead && hasBuiltDist && !forceRebuild) {
        res.json({
          ok: true,
          alreadyUpToDate: true,
          commit: nextHead.slice(0, 7),
        });
        return;
      }

      const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
      let needNpmInstall = !fs.existsSync(viteBin);
      if (!needNpmInstall) {
        try {
          const pkgJson = JSON.parse(
            fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'),
          ) as {
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
          };
          const allDeps = [
            ...Object.keys(pkgJson.dependencies || {}),
            ...Object.keys(pkgJson.devDependencies || {}),
          ];
          needNpmInstall = allDeps.some((dep) => {
            const pkgPath = path.join(__dirname, 'node_modules', ...dep.split('/'));
            return !fs.existsSync(pkgPath);
          });
        } catch {
          needNpmInstall = true;
        }
      }
      if (!needNpmInstall && prevHead !== nextHead) {
        const { stdout: changedFiles } = await execFileAsync(
          'git',
          ['diff', '--name-only', prevHead, nextHead],
          { cwd: __dirname, timeout: 5000 },
        );
        needNpmInstall = changedFiles.split('\n').some((f) => f.trim() === 'package.json');
      }

      if (needNpmInstall) {
        const lowNpm = wrapLowPriority(npmBin, [
          'install',
          '--include=dev',
          '--legacy-peer-deps',
          '--no-audit',
          '--no-fund',
        ]);
        await execFileAsync(lowNpm.bin, lowNpm.args, {
          cwd: __dirname,
          env: buildEnv,
          timeout: 360000,
          maxBuffer: 4 * 1024 * 1024,
        });
      }

      if (fs.existsSync(viteBin)) {
        const lowVite = wrapLowPriority(process.execPath, [viteBin, 'build']);
        await execFileAsync(lowVite.bin, lowVite.args, {
          cwd: __dirname,
          env: buildEnv,
          timeout: 1200000,
          maxBuffer: 4 * 1024 * 1024,
        });
      } else {
        const lowBuild = wrapLowPriority(npmBin, ['run', 'build']);
        await execFileAsync(lowBuild.bin, lowBuild.args, {
          cwd: __dirname,
          env: buildEnv,
          timeout: 1200000,
          maxBuffer: 4 * 1024 * 1024,
        });
      }

      try {
        fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
        fs.writeFileSync(builtCommitFile, nextHead, 'utf8');
      } catch {
        // ignore marker write failure
      }

      res.json({
        ok: true,
        updated: true,
        restarting: true,
        commit: nextHead.slice(0, 7),
      });

      setTimeout(() => {
        stopCloudflareTunnel();
        process.exit(0);
      }, 800);
    } catch (err) {
      const execErr = err as {
        message?: string;
        code?: number | string | null;
        signal?: string | null;
        killed?: boolean;
        stdout?: string;
        stderr?: string;
      };
      const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
      const stderrLines = stripAnsi(String(execErr?.stderr || ''))
        .split('\n')
        .map((l) => l.trimEnd())
        .filter(Boolean);
      const errHeadline =
        stderrLines.find((l) => /ERR_MODULE_NOT_FOUND|Cannot find|SyntaxError|ReferenceError|error/i.test(l)) || '';
      const stderrTail = stderrLines.slice(-6).join('\n');
      const stdoutTail = stripAnsi(String(execErr?.stdout || ''))
        .split('\n')
        .map((l) => l.trimEnd())
        .filter(Boolean)
        .slice(-4)
        .join('\n');

      let msg = execErr?.message || 'Actualizarea din GitHub a eșuat.';
      if (execErr?.signal === 'SIGKILL' || execErr?.code === 137) {
        msg =
          'Compilarea a fost oprită din lipsă de memorie RAM (OOM / SIGKILL).\n' +
          'Rulează o singură dată prin SSH (oprește temporar serverul cât compilează):\n' +
          'systemctl stop cinenas && cd /opt/cinenas && git pull --ff-only && npm install --legacy-peer-deps && npm run build && systemctl start cinenas';
      } else if (execErr?.killed) {
        msg =
          `Compilarea a depășit timpul maxim (${execErr.signal || 'timeout'}) pe cei 512MB RAM ai NAS-ului.\n` +
          'Rulează o singură dată prin SSH (oprește temporar serverul cât compilează ca să termine în ~1 minut):\n' +
          'systemctl stop cinenas && cd /opt/cinenas && git pull --ff-only && npm install --legacy-peer-deps && NODE_OPTIONS="--max-old-space-size=384" npm run build && systemctl start cinenas';
      } else if (errHeadline || stderrTail || stdoutTail) {
        const parts = [errHeadline, stderrTail, stdoutTail].filter(Boolean);
        const deduped = Array.from(new Set(parts)).join('\n');
        msg = `Eroare compilare (code=${execErr?.code ?? '?'}${execErr?.signal ? `, signal=${execErr.signal}` : ''}):\n${deduped}`;
      }

      res.status(500).json({ error: msg });
    } finally {
      updatingFromGit = false;
    }
  });

  app.get('/api/config', (_req: Request, res: Response) => {
    res.json(sanitizePublicConfig(loadConfig()));
  });

  app.post('/api/config', (req: Request, res: Response) => {
    const current = loadConfig();
    const body = req.body || {};
    const next: ServerConfig = {
      ...current,
      mediaDirs: Array.isArray(body.mediaDirs)
        ? body.mediaDirs.map((s: unknown) => String(s).trim()).filter(Boolean)
        : current.mediaDirs,
      transmissionRpcUrl: typeof body.transmissionRpcUrl === 'string' && body.transmissionRpcUrl.trim()
        ? body.transmissionRpcUrl.trim()
        : current.transmissionRpcUrl,
      transmissionUsername: typeof body.transmissionUsername === 'string' ? body.transmissionUsername : current.transmissionUsername,
      transmissionPassword: typeof body.transmissionPassword === 'string' ? body.transmissionPassword : current.transmissionPassword,
      defaultDownloadDir: typeof body.defaultDownloadDir === 'string' && body.defaultDownloadDir.trim()
        ? body.defaultDownloadDir.trim()
        : current.defaultDownloadDir,
      openSubtitlesApiKey: typeof body.openSubtitlesApiKey === 'string' ? body.openSubtitlesApiKey.trim() : current.openSubtitlesApiKey,
      preferredSubLangs: Array.isArray(body.preferredSubLangs) ? body.preferredSubLangs : current.preferredSubLangs,
      filelistUsername:
        typeof body.filelistUsername === 'string'
          ? body.filelistUsername.trim().slice(0, 120)
          : current.filelistUsername || '',
      filelistPasskey: body.clearFilelistPasskey
        ? ''
        : typeof body.filelistPasskey === 'string' && body.filelistPasskey.trim()
          ? body.filelistPasskey.trim().slice(0, 128)
          : current.filelistPasskey || '',
    };
    saveConfig(next);
    invalidateLibraryCache();
    res.json(sanitizePublicConfig(next));
  });

  app.get('/api/library', (req: Request, res: Response) => {
    const cfg = loadConfig();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const cacheKey = cfg.mediaDirs.map((d) => path.resolve(d)).join('|');
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    const wantsGzip = acceptEnc.includes('gzip');

    if (
      !forceRefresh &&
      libraryResponseCache &&
      libraryResponseCache.key === cacheKey &&
      Date.now() - libraryResponseCache.at < LIBRARY_CACHE_TTL_MS
    ) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', 'no-cache');
      if (wantsGzip && libraryResponseCache.gzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.send(libraryResponseCache.gzip);
        return;
      }
      res.send(libraryResponseCache.raw);
      return;
    }

    const { items, storage } = scanLibrary(cfg.mediaDirs, forceRefresh);
    const hasExistingDir = storage.some((s) => s.exists);
    const payload = {
      items,
      storage,
      hasConfiguredDirs: hasExistingDir,
      runningOnNas: fs.existsSync('/srv') && hasExistingDir,
    };
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const entry = {
      key: cacheKey,
      at: Date.now(),
      raw,
      gzip: null as Buffer | null,
    };
    libraryResponseCache = entry;

    if (wantsGzip && raw.length > 1024) {
      zlib.gzip(raw, { level: 4 }, (err, compressed) => {
        if (!err && compressed && libraryResponseCache === entry) {
          entry.gzip = compressed;
        }
        if (res.headersSent) return;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Cache-Control', 'no-cache');
        if (!err && compressed) {
          res.setHeader('Content-Encoding', 'gzip');
          res.send(compressed);
        } else {
          res.send(raw);
        }
      });
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(raw);
  });

  app.get('/api/poster', (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const cfg = loadConfig();
    const filePath = decodeId(id);
    if (!filePath || !isInsideAllowedDirs(filePath, [...cfg.mediaDirs, POSTER_CACHE_DIR])) {
      res.status(404).end();
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        res.status(404).end();
        return;
      }
    } catch {
      res.status(404).end();
      return;
    }
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    const lastMod = stat.mtime.toUTCString();
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', lastMod);
    res.setHeader(
      'Cache-Control',
      isPasswordConfigured() ? 'private, max-age=604800' : 'public, max-age=604800',
    );
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(stat.size));
    const posterStream = fs.createReadStream(filePath);
    posterStream.on('error', () => {
      if (!res.headersSent) res.status(404).end();
      else res.destroy();
    });
    res.on('close', () => {
      if (!posterStream.destroyed) posterStream.destroy();
    });
    posterStream.pipe(res);
  });

  let enrichInProgress = false;

  app.post('/api/library/enrich', async (req: Request, res: Response) => {
    if (enrichInProgress) {
      res.status(409).json({ error: 'Actualizarea coperților este deja în curs. Așteaptă puțin.' });
      return;
    }
    enrichInProgress = true;
    try {
    const { force = false, videoId = '', customQuery = '' } = req.body || {};
    const cfg = loadConfig();
    const { items } = scanLibrary(cfg.mediaDirs);
    const store = loadMetadataStore();
    let updated = 0;
    const missingTitles: string[] = [];

    // Group episodes of the same series (Pass 1 + Pass 2 multi-episode folders)
    const groups = new Map<
      string,
      {
        searchTitle: string;
        isSeries: boolean;
        seriesKey: string;
        yearHint?: number;
        items: typeof items;
      }
    >();
    const folderToSeriesKey = new Map<string, string>();
    const pass1Unmatched: typeof items = [];

    const addItemToGroup = (
      groupKey: string,
      searchTitle: string,
      isSeries: boolean,
      seriesKey: string,
      item: (typeof items)[number],
    ) => {
      let g = groups.get(groupKey);
      if (!g) {
        g = {
          searchTitle,
          isSeries,
          seriesKey,
          yearHint: item.year || extractYearFromText(item.filename),
          items: [],
        };
        groups.set(groupKey, g);
      }
      g.items.push(item);
    };

    for (const item of items) {
      const sInfo = extractServerSeriesInfo(item.title, item.folder);
      const fInfo = getShowFolderInfoServer(item.folder);
      if (sInfo.isSeries) {
        addItemToGroup(`series:${sInfo.seriesKey}`, sInfo.seriesTitle, true, sInfo.seriesKey, item);
        if (fInfo.hasDedicatedShowFolder && fInfo.showFolderPath) {
          folderToSeriesKey.set(fInfo.showFolderPath.toLowerCase(), sInfo.seriesKey);
        }
      } else {
        pass1Unmatched.push(item);
      }
    }

    const folderBuckets = new Map<string, typeof items>();
    for (const item of pass1Unmatched) {
      const fInfo = getShowFolderInfoServer(item.folder);
      const fLower = fInfo.showFolderPath.toLowerCase();
      const existingKey = fLower ? folderToSeriesKey.get(fLower) : undefined;
      if (existingKey) {
        addItemToGroup(`series:${existingKey}`, fInfo.showFolderName || item.title, true, existingKey, item);
      } else if (fInfo.hasDedicatedShowFolder && fLower) {
        const list = folderBuckets.get(fLower) || [];
        list.push(item);
        folderBuckets.set(fLower, list);
      } else {
        addItemToGroup(`movie:${item.id}`, item.title, false, item.id, item);
      }
    }

    for (const bucket of folderBuckets.values()) {
      const firstFInfo = getShowFolderInfoServer(bucket[0].folder);
      if (bucket.length >= 2 || typeof firstFInfo.folderSeason === 'number') {
        const sTitle = firstFInfo.showFolderName || bucket[0].title;
        const sKey = normalizeSeriesKey(sTitle) || sTitle.toLowerCase();
        for (const it of bucket) {
          addItemToGroup(`series:${sKey}`, sTitle, true, sKey, it);
        }
      } else {
        for (const it of bucket) {
          addItemToGroup(`movie:${it.id}`, it.title, false, it.id, it);
        }
      }
    }

    const filteredGroups = videoId
      ? Array.from(groups.values()).filter((g) => g.items.some((i) => i.id === videoId))
      : Array.from(groups.values());

    for (const group of filteredGroups) {
      const rep = group.items[0];
      const repHasLocalPoster = Boolean(rep.posterUrl && rep.posterUrl.startsWith('/api/poster'));
      const repHasGenres = Boolean(rep.genres && rep.genres.length > 0);
      const storedEntry =
        (group.isSeries ? store[`series:${group.seriesKey}`] : null) ||
        store[rep.id] ||
        null;
      const storedMismatch = Boolean(
        storedEntry?.title && !isReasonableTitleMatch(group.searchTitle, storedEntry.title),
      );
      const looksUnverified = Boolean(
        !storedEntry?.imdb && !storedEntry?.rating && !storedEntry?.overview,
      );
      const needsRefresh = Boolean(
        force || customQuery || !repHasLocalPoster || !repHasGenres || storedMismatch || looksUnverified,
      );

      if (!needsRefresh) {
        continue;
      }

      const queryToUse =
        typeof customQuery === 'string' && customQuery.trim()
          ? customQuery.trim()
          : group.searchTitle;

      const cacheSlug = (
        group.isSeries
          ? `series-${group.seriesKey}`
          : `item-${normalizeTitleKey(rep.title) || rep.id}`
      )
        .replace(/[^a-z0-9]+/gi, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase();

      const cachePosterPath = cacheSlug ? path.join(POSTER_CACHE_DIR, `${cacheSlug}.jpg`) : '';
      const forceOverwritePoster = Boolean(force || customQuery || storedMismatch || looksUnverified);

      const { meta, downloaded: downloadedCache } = await resolveMetadataWithWorkingPoster(
        queryToUse,
        group.isSeries,
        group.yearHint,
        cachePosterPath,
        forceOverwritePoster,
      );
      if (!meta) {
        missingTitles.push(group.searchTitle);
        continue;
      }

      if (group.isSeries) {
        store[`series:${group.seriesKey}`] = meta;
      }

      let savedAnyPoster = downloadedCache;
      for (const item of group.items) {
        store[item.id] = meta;
        const key = normalizeTitleKey(item.title);
        if (key) store[key] = meta;

        const videoPath = decodeId(item.id);
        if (!videoPath || !fs.existsSync(videoPath)) continue;

        if (meta.posterUrl && (!group.isSeries || group.items.length === 1)) {
          const videoDir = path.dirname(videoPath);
          const videoBase = path.basename(videoPath, path.extname(videoPath));
          const posterDest = path.join(videoDir, `${videoBase}.jpg`);
          let posterFileMissingOrCorrupt = !fs.existsSync(posterDest);
          if (!posterFileMissingOrCorrupt) {
            try {
              posterFileMissingOrCorrupt = fs.statSync(posterDest).size <= 512;
            } catch {
              posterFileMissingOrCorrupt = true;
            }
          }
          if (forceOverwritePoster || posterFileMissingOrCorrupt) {
            let copiedOrDownloaded = false;
            if (downloadedCache && cachePosterPath && fs.existsSync(cachePosterPath)) {
              try {
                fs.copyFileSync(cachePosterPath, posterDest);
                copiedOrDownloaded = fs.statSync(posterDest).size > 512;
              } catch {
                copiedOrDownloaded = await downloadPosterToFile(meta.posterUrl, posterDest);
              }
            } else {
              copiedOrDownloaded = await downloadPosterToFile(meta.posterUrl, posterDest);
            }
            if (copiedOrDownloaded) {
              savedAnyPoster = true;
            }
            // Overwrite stale/corrupt cover.jpg / poster.jpg in dedicated folder if present
            if (copiedOrDownloaded && isDedicatedMovieFolder(videoDir, cfg.mediaDirs)) {
              for (const baseName of ['cover.jpg', 'poster.jpg']) {
                const altDest = path.join(videoDir, baseName);
                if (fs.existsSync(altDest)) {
                  try {
                    fs.copyFileSync(posterDest, altDest);
                  } catch {
                    // ignore overwrite error
                  }
                }
              }
            }
          }
          try {
            const sidecarMetaPath = path.join(videoDir, `${videoBase}.cinenas.json`);
            fs.writeFileSync(sidecarMetaPath, JSON.stringify(meta, null, 2), 'utf8');
          } catch {
            // ignore sidecar write errors
          }
        }
      }

      if (!savedAnyPoster && !repHasLocalPoster) {
        missingTitles.push(group.searchTitle);
      }
      updated += group.items.length;
      // Gently yield event loop between items so streaming and API stay responsive on ARMv7 NAS
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    if (updated > 0) {
      saveMetadataStore(store);
    }
    if (missingTitles.length > 0) {
      console.warn('[CineNAS enrich] Nu am găsit/descărcat copertă pentru:', missingTitles.join(', '));
    }
    const refreshed = scanLibrary(cfg.mediaDirs);
    res.json({ ok: true, updated, missingTitles, items: refreshed.items });
    } finally {
      enrichInProgress = false;
    }
  });

  const AUDIO_LANG_LABELS: Record<string, string> = {
    rum: 'Română',
    ron: 'Română',
    ro: 'Română',
    eng: 'Engleză',
    en: 'Engleză',
    fra: 'Franceză',
    fre: 'Franceză',
    fr: 'Franceză',
    deu: 'Germană',
    ger: 'Germană',
    de: 'Germană',
    spa: 'Spaniolă',
    es: 'Spaniolă',
    ita: 'Italiană',
    it: 'Italiană',
    hun: 'Maghiară',
    hu: 'Maghiară',
    rus: 'Rusă',
    ru: 'Rusă',
    por: 'Portugheză',
    pt: 'Portugheză',
    tur: 'Turcă',
    tr: 'Turcă',
    jpn: 'Japoneză',
    ja: 'Japoneză',
    kor: 'Coreeană',
    ko: 'Coreeană',
    pol: 'Poloneză',
    pl: 'Poloneză',
    ukr: 'Ucraineană',
    uk: 'Ucraineană',
    bul: 'Bulgară',
    bg: 'Bulgară',
    nld: 'Olandeză',
    dut: 'Olandeză',
    nl: 'Olandeză',
    ces: 'Cehă',
    cze: 'Cehă',
    cs: 'Cehă',
    zho: 'Chineză',
    chi: 'Chineză',
    zh: 'Chineză',
    und: 'Nedefinită',
  };

  interface AudioTrackMeta {
    index: number;
    streamIndex: number;
    language: string;
    label: string;
    title?: string;
    codec: string;
    channels?: number;
    isDefault?: boolean;
  }

  interface EmbeddedSubMeta {
    index: number;
    streamIndex: number;
    language: string;
    label: string;
    title?: string;
    codec: string;
    isDefault?: boolean;
  }

  const TEXT_SUB_CODECS = new Set([
    'subrip',
    'srt',
    'ass',
    'ssa',
    'webvtt',
    'mov_text',
    'text',
  ]);

  function resolveFriendlyLang(rawLang: string, title?: string, fallback?: string): string {
    const base = rawLang.trim().toLowerCase().split(/[-_]/)[0];
    if (base && base !== 'und' && AUDIO_LANG_LABELS[base]) {
      return AUDIO_LANG_LABELS[base];
    }
    const lowerTitle = (title || '').toLowerCase();
    if (/\b(roman(?:ian|a|ă)?|ro[\s_-]*dub|dublat)\b/i.test(lowerTitle)) return 'Română';
    if (/\b(english|engleza|engleză)\b/i.test(lowerTitle)) return 'Engleză';
    if (/\b(french|français|franceza|franceză)\b/i.test(lowerTitle)) return 'Franceză';
    if (/\b(spanish|español|spaniola|spaniolă)\b/i.test(lowerTitle)) return 'Spaniolă';
    if (/\b(german|deutsch|germana|germană)\b/i.test(lowerTitle)) return 'Germană';
    if (/\b(italian|italiana|italiană)\b/i.test(lowerTitle)) return 'Italiană';
    if (/\b(hungarian|magyar|maghiara|maghiară)\b/i.test(lowerTitle)) return 'Maghiară';
    if (/\b(russian|rusa|rusă)\b/i.test(lowerTitle)) return 'Rusă';
    if (base && base !== 'und') return base.toUpperCase();
    return fallback || 'Nedefinită';
  }

  const audioTracksCache = new Map<
    string,
    {
      size: number;
      mtimeMs: number;
      tracks: AudioTrackMeta[];
      embeddedSubtitles: EmbeddedSubMeta[];
      durationSec: number;
    }
  >();
  const embeddedSubCache = new Map<string, string>();
  const MAX_EMBEDDED_SUB_CACHE = 20;
  const MAX_AUDIO_TRACKS_CACHE = 300;
  let activeAudioStreamChild: ChildProcess | null = null;
  let activeAudioKillTimer: ReturnType<typeof setTimeout> | null = null;

  function killActiveAudioStream(): void {
    if (activeAudioKillTimer) {
      clearTimeout(activeAudioKillTimer);
      activeAudioKillTimer = null;
    }
    const child = activeAudioStreamChild;
    activeAudioStreamChild = null;
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const timer = setTimeout(() => {
        try {
          if (!child.killed) child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
      timer.unref?.();
    }
  }

  function findBinary(candidates: string[], fallback: string): string {
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return fallback;
  }

  async function probeAudioTracks(
    filePath: string,
  ): Promise<{
    tracks: AudioTrackMeta[];
    embeddedSubtitles: EmbeddedSubMeta[];
    durationSec: number;
    ffprobeAvailable: boolean;
  }> {
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(filePath);
      const cached = audioTracksCache.get(filePath);
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        return {
          tracks: cached.tracks,
          embeddedSubtitles: cached.embeddedSubtitles,
          durationSec: cached.durationSec,
          ffprobeAvailable: true,
        };
      }
    } catch {
      return { tracks: [], embeddedSubtitles: [], durationSec: 0, ffprobeAvailable: true };
    }

    const ffprobeBin = findBinary(
      ['/usr/bin/ffprobe', '/usr/local/bin/ffprobe', '/bin/ffprobe', '/usr/sbin/ffprobe', '/sbin/ffprobe'],
      'ffprobe',
    );
    try {
      const { stdout } = await execFileAsync(
        ffprobeBin,
        [
          '-v',
          'error',
          '-analyzeduration',
          '10000000',
          '-probesize',
          '10000000',
          '-show_entries',
          'format=duration:stream=index,codec_type,codec_name,channels:stream_tags=language,title:stream_disposition=default',
          '-of',
          'json',
          filePath,
        ],
        { timeout: 20000 },
      );
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{
          index?: number;
          codec_type?: string;
          codec_name?: string;
          channels?: number;
          tags?: { language?: string; title?: string };
          disposition?: { default?: number };
        }>;
      };
      const dur = Number(parsed.format?.duration || 0);
      const durationSec = Number.isFinite(dur) && dur > 0 ? dur : 0;

      const audioStreams = (parsed.streams || []).filter((s) => s.codec_type === 'audio');
      const hasExplicitDefaultAudio = audioStreams.some((s) => s.disposition?.default === 1);
      const tracks: AudioTrackMeta[] = audioStreams.map((s, idx) => {
        const rawLang = String(s.tags?.language || 'und').trim().toLowerCase();
        const title = s.tags?.title ? String(s.tags.title).trim() : undefined;
        const langName = resolveFriendlyLang(rawLang, title, `Pista ${idx + 1}`);
        const ch = Number(s.channels || 0);
        const chSuffix =
          ch === 6 ? ' 5.1' : ch === 8 ? ' 7.1' : ch === 2 ? ' Stereo' : ch === 1 ? ' Mono' : '';
        const label =
          title && !title.toLowerCase().includes(langName.toLowerCase())
            ? `${langName} — ${title}${chSuffix}`
            : `${langName}${chSuffix}`;
        return {
          index: idx,
          streamIndex: Number(s.index ?? idx),
          language: rawLang || 'und',
          label,
          title,
          codec: String(s.codec_name || '').toLowerCase(),
          channels: ch > 0 ? ch : undefined,
          isDefault: hasExplicitDefaultAudio ? s.disposition?.default === 1 : idx === 0,
        };
      });

      const subStreams = (parsed.streams || []).filter((s) => s.codec_type === 'subtitle');
      const embeddedSubtitles: EmbeddedSubMeta[] = [];
      subStreams.forEach((s, subIdx) => {
        const codec = String(s.codec_name || '').toLowerCase();
        if (!TEXT_SUB_CODECS.has(codec)) return;
        const rawLang = String(s.tags?.language || 'und').trim().toLowerCase();
        const title = s.tags?.title ? String(s.tags.title).trim() : undefined;
        const langName = resolveFriendlyLang(rawLang, title, `Sub ${subIdx + 1}`);
        const label =
          title && !title.toLowerCase().includes(langName.toLowerCase())
            ? `${langName} — ${title}`
            : langName;
        embeddedSubtitles.push({
          index: subIdx,
          streamIndex: Number(s.index ?? subIdx),
          language: rawLang.split(/[-_]/)[0] || 'und',
          label,
          title,
          codec,
          isDefault: s.disposition?.default === 1,
        });
      });

      if (stat) {
        if (audioTracksCache.size >= MAX_AUDIO_TRACKS_CACHE) {
          const firstKey = audioTracksCache.keys().next().value;
          if (firstKey) audioTracksCache.delete(firstKey);
        }
        audioTracksCache.set(filePath, {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          tracks,
          embeddedSubtitles,
          durationSec,
        });
      }
      return { tracks, embeddedSubtitles, durationSec, ffprobeAvailable: true };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      return {
        tracks: [],
        embeddedSubtitles: [],
        durationSec: 0,
        ffprobeAvailable: code !== 'ENOENT',
      };
    }
  }

  app.get('/api/media/tracks', async (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const cfg = loadConfig();
    const filePath = decodeId(id);
    if (!filePath || !isInsideAllowedDirs(filePath, cfg.mediaDirs)) {
      res.status(403).json({ error: 'Acces refuzat' });
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Fișier inexistent' });
      return;
    }
    const { tracks, embeddedSubtitles, durationSec, ffprobeAvailable } =
      await probeAudioTracks(filePath);
    res.json({
      audioTracks: tracks,
      embeddedSubtitles,
      durationSec,
      ffprobeAvailable,
    });
  });

  app.get('/api/subtitle/embedded', async (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const subIdx = Number(req.query.sub);
    const offset = Number(req.query.offset || 0) || 0;
    const cfg = loadConfig();
    const filePath = decodeId(id);
    if (
      !filePath ||
      !isInsideAllowedDirs(filePath, cfg.mediaDirs) ||
      !Number.isInteger(subIdx) ||
      subIdx < 0
    ) {
      res.status(403).send('Forbidden');
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.status(404).send('Not found');
      return;
    }
    const cacheKey = `${filePath}|${stat.size}|${stat.mtimeMs}|${subIdx}`;
    let srtText = embeddedSubCache.get(cacheKey);
    if (!srtText) {
      const ffmpegBin = findBinary(
        ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/bin/ffmpeg', '/usr/sbin/ffmpeg', '/sbin/ffmpeg'],
        'ffmpeg',
      );
      const lowCmd = wrapLowPriority(ffmpegBin, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-threads',
        '1',
        '-i',
        filePath,
        '-map',
        `0:s:${subIdx}`,
        '-f',
        'srt',
        'pipe:1',
      ]);
      try {
        const { stdout } = await execFileAsync(lowCmd.bin, lowCmd.args, {
          timeout: 60_000,
          maxBuffer: 4 * 1024 * 1024,
          encoding: 'buffer',
        });
        srtText = decodeSubtitleBuffer(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || ''));
        if (embeddedSubCache.size >= MAX_EMBEDDED_SUB_CACHE) {
          const oldest = embeddedSubCache.keys().next().value;
          if (oldest) embeddedSubCache.delete(oldest);
        }
        embeddedSubCache.set(cacheKey, srtText);
      } catch {
        res.status(502).send('Could not extract embedded subtitle');
        return;
      }
    }
    const vtt = convertToWebVtt(srtText, offset, true);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(vtt);
  });

  app.get('/api/stream', async (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const cfg = loadConfig();
    const filePath = decodeId(id);
    if (!filePath || !isInsideAllowedDirs(filePath, cfg.mediaDirs)) {
      res.status(403).json({ error: 'Acces refuzat' });
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Fișier inexistent' });
      return;
    }

    const audioParam = req.query.audio;
    if (audioParam !== undefined && audioParam !== '') {
      const audioIdx = Number(audioParam);
      const startSec = Math.max(0, Number(req.query.t || 0) || 0);
      if (Number.isInteger(audioIdx) && audioIdx >= 0) {
        const { tracks } = await probeAudioTracks(filePath);
        const selectedTrack = tracks.find((tr) => tr.index === audioIdx);
        if (selectedTrack) {
          killActiveAudioStream();
          const ffmpegBin = findBinary(
            ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/bin/ffmpeg', '/usr/sbin/ffmpeg', '/sbin/ffmpeg'],
            'ffmpeg',
          );
          const canCopyAudio =
            selectedTrack.codec === 'aac' || selectedTrack.codec === 'mp3';
          const args: string[] = [
            '-hide_banner',
            '-loglevel',
            'error',
            '-err_detect',
            'ignore_err',
            '-fflags',
            '+genpts',
            '-threads',
            '1',
          ];
          if (startSec > 0.5) {
            args.push('-ss', startSec.toFixed(2));
          }
          args.push(
            '-i',
            filePath,
            '-map',
            '0:v:0',
            '-map',
            `0:a:${audioIdx}`,
            '-c:v',
            'copy',
            ...(canCopyAudio
              ? ['-c:a', 'copy']
              : ['-c:a', 'aac', '-b:a', '128k', '-ac', '2']),
            '-avoid_negative_ts',
            'make_zero',
            '-max_muxing_queue_size',
            '1024',
            '-f',
            'mp4',
            '-movflags',
            'frag_keyframe+empty_moov+default_base_moof',
            'pipe:1',
          );
          const lowCmd = wrapLowPriority(ffmpegBin, args);
          res.writeHead(200, {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'none',
            'Cache-Control': 'no-store',
          });
          const child = spawn(lowCmd.bin, lowCmd.args, {
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          activeAudioStreamChild = child;
          let errTail = '';
          child.stderr?.on('data', (chunk: Buffer) => {
            errTail = (errTail + chunk.toString('utf8')).slice(-600);
          });
          child.stdout?.pipe(res);
          const cleanup = () => {
            if (activeAudioStreamChild === child) {
              killActiveAudioStream();
            } else if (!child.killed) {
              try {
                child.kill('SIGTERM');
              } catch {
                // ignore
              }
            }
          };
          // IMPORTANT: In Node.js 20/22 use res.on('close') with !writableEnded — NEVER req.on('close'),
          // which fires immediately after GET headers and kills ffmpeg before output begins!
          res.on('close', () => {
            if (!res.writableEnded) cleanup();
          });
          child.on('error', (err) => {
            console.error('[CineNAS audio stream error]', err.message);
            cleanup();
            if (!res.headersSent) res.status(500).end();
            else res.destroy();
          });
          child.on('close', (code) => {
            if (code && code !== 0 && errTail.trim()) {
              console.error(`[CineNAS audio stream exit ${code}]`, errTail.trim());
            }
            if (activeAudioStreamChild === child) {
              activeAudioStreamChild = null;
            }
            if (!res.writableEnded) {
              res.end();
            }
          });
          return;
        }
      }
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const ext = path.extname(filePath).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
      '.mkv': 'video/x-matroska',
      '.avi': 'video/x-msvideo',
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? Math.min(parseInt(parts[1], 10), fileSize - 1) : fileSize - 1;
      if (Number.isNaN(start) || start >= fileSize || end < start) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
      });
      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': contentType,
      });
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.pipe(res);
    }
  });

  app.get('/api/subtitle', (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const offset = Number(req.query.offset || 0) || 0;
    const cfg = loadConfig();
    const filePath = decodeId(id);
    if (!filePath || !isInsideAllowedDirs(filePath, cfg.mediaDirs)) {
      res.status(403).send('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).send('Not found');
      return;
    }
    const buf = fs.readFileSync(filePath);
    const decoded = decodeSubtitleBuffer(buf);
    const vtt = convertToWebVtt(decoded, offset, true);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(vtt);
  });

  app.get('/api/subtitle/cues', (req: Request, res: Response) => {
    const id = String(req.query.id || '');
    const offset = Number(req.query.offset || 0) || 0;
    const cfg = loadConfig();
    const filePath = decodeId(id);
    if (!filePath || !isInsideAllowedDirs(filePath, cfg.mediaDirs)) {
      res.status(403).json({ error: 'Acces refuzat' });
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Subtitrarea nu a fost găsită' });
      return;
    }
    const buf = fs.readFileSync(filePath);
    const decoded = decodeSubtitleBuffer(buf);
    const cues = parseSubtitleToCues(decoded, offset, true);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cues, offsetSec: offset });
  });

  app.post('/api/subtitle/convert-preview', (req: Request, res: Response) => {
    const { contentBase64, offsetSeconds = 0 } = req.body || {};
    if (!contentBase64 || typeof contentBase64 !== 'string') {
      res.status(400).json({ error: 'Lipsește conținutul subtitrării' });
      return;
    }
    const buf = Buffer.from(contentBase64, 'base64');
    const decoded = decodeSubtitleBuffer(buf);
    const offsetNum = Number(offsetSeconds) || 0;
    const vtt = convertToWebVtt(decoded, offsetNum, true);
    const cues = parseSubtitleToCues(decoded, offsetNum, true);
    res.json({ vtt, cues });
  });

  app.post('/api/subtitle/upload', (req: Request, res: Response) => {
    const { videoId, lang = 'ro', contentBase64, originalFilename = 'subtitle.srt' } = req.body || {};
    const cfg = loadConfig();
    const videoPath = decodeId(String(videoId || ''));
    if (!videoPath || !isInsideAllowedDirs(videoPath, cfg.mediaDirs) || !fs.existsSync(videoPath)) {
      res.status(400).json({ error: 'Video invalid sau inexistent pe NAS' });
      return;
    }
    if (!contentBase64 || typeof contentBase64 !== 'string') {
      res.status(400).json({ error: 'Conținut subtitrare lipsă' });
      return;
    }
    const cleanLang = String(lang).replace(/[^a-z]/gi, '').toLowerCase() || 'ro';
    const rawBuf = Buffer.from(contentBase64, 'base64');
    const decoded = decodeSubtitleBuffer(rawBuf);
    const parsedCues = parseSubtitleToCues(decoded, 0, cleanLang === 'ro');
    if (parsedCues.length < 1) {
      res.status(400).json({ error: 'Fișierul selectat nu conține replici de subtitrare valide.' });
      return;
    }
    const origExt = path.extname(String(originalFilename)).toLowerCase();
    const targetPath =
      origExt === '.vtt'
        ? path.join(path.dirname(videoPath), `${path.basename(videoPath, path.extname(videoPath))}.${cleanLang}.vtt`)
        : saveSubtitleTextNextToVideo(videoPath, cleanLang, normalizeSrtContent(decoded, cleanLang === 'ro'));

    if (origExt === '.vtt') {
      fs.writeFileSync(targetPath, normalizeRomanianCedillas(decoded), 'utf8');
    }
    enqueueSubtitleMux(videoPath, targetPath, cleanLang);
    invalidateLibraryCache();

    res.json({
      ok: true,
      filename: path.basename(targetPath),
      id: encodeId(targetPath),
      embeddedQueued: true,
    });
  });

  async function fetchFreeStremioSubtitles(
    imdbId: string,
    lang: 'ro' | 'en',
    season?: number,
    episode?: number,
  ) {
    const cleanImdb = imdbId.trim();
    if (!/^tt\d+$/i.test(cleanImdb)) return [];
    const wantedLangs = lang === 'en' ? new Set(['eng', 'en']) : new Set(['ron', 'rum', 'ro']);
    const urls =
      typeof season === 'number' && typeof episode === 'number'
        ? [
            `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(cleanImdb)}:${season}:${episode}.json`,
            `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(cleanImdb)}.json`,
          ]
        : [
            `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(cleanImdb)}.json`,
            `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(cleanImdb)}:1:1.json`,
          ];

    for (const url of urls) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          subtitles?: Array<{
            id?: string;
            url?: string;
            lang?: string;
            subtitleFileName?: string;
            movieReleaseName?: string;
            releaseGroup?: string;
          }>;
        };
        const rows = (data.subtitles || []).filter(
          (s) => s.url && s.lang && wantedLangs.has(s.lang.toLowerCase()),
        );
        if (rows.length > 0) {
          return rows.slice(0, 20).map((row, idx) => ({
            id: String(row.id || `${cleanImdb}-${idx}`),
            provider: 'OpenSubtitles (Gratuit)',
            filename: row.subtitleFileName || `${cleanImdb}.${lang}.srt`,
            language: row.lang || lang,
            release: row.movieReleaseName || row.releaseGroup || '',
            downloadUrl: row.url,
          }));
        }
      } catch {
        // try next endpoint
      }
    }
    return [];
  }

  function saveSubtitleTextNextToVideo(videoPath: string, lang: string, srtText: string): string {
    const cleanLang = String(lang).replace(/[^a-z]/gi, '').toLowerCase() || 'ro';
    const targetPath = path.join(
      path.dirname(videoPath),
      `${path.basename(videoPath, path.extname(videoPath))}.${cleanLang}.srt`,
    );
    fs.writeFileSync(targetPath, srtText, 'utf8');
    try {
      fs.chmodSync(targetPath, 0o666);
    } catch {
      // ignore chmod errors
    }
    return targetPath;
  }

  app.post('/api/subtitle/auto', async (req: Request, res: Response) => {
    const { videoId, lang = 'ro', autoTranslate = true } = req.body || {};
    const cfg = loadConfig();
    const videoPath = decodeId(String(videoId || ''));
    if (!videoPath || !isInsideAllowedDirs(videoPath, cfg.mediaDirs) || !fs.existsSync(videoPath)) {
      res.status(400).json({ error: 'Fișierul video nu există pe disc' });
      return;
    }

    const cleanLang: 'ro' | 'en' = lang === 'en' ? 'en' : 'ro';
    const allowFolderFallback = isDedicatedMovieFolder(path.dirname(videoPath), cfg.mediaDirs);
    const localMeta = readLocalVideoMeta(videoPath, allowFolderFallback);
    const store = loadMetadataStore();
    const cleanedTitle = cleanMovieTitle(path.basename(videoPath));
    const epInfo = extractServerSeriesInfo(cleanedTitle, path.dirname(videoPath));
    const epNums = extractServerEpisodeNumbers(cleanedTitle);
    const storedMeta =
      (epInfo.isSeries ? store[`series:${epInfo.seriesKey}`] : null) ||
      store[String(videoId)] ||
      store[normalizeTitleKey(cleanedTitle)] ||
      null;

    // 1. Try RegieLive (human-translated Romanian subtitles) first when target is Romanian
    if (cleanLang === 'ro') {
      try {
        const searchTitle = epInfo.isSeries ? epInfo.seriesTitle : cleanedTitle;
        const catalogHits = await searchRegieLiveCatalog(searchTitle);
        for (const hit of catalogHits.slice(0, 2)) {
          const entries = await fetchRegieLiveEntriesForShowOrUrl(hit.url, epNums.season);
          const match =
            typeof epNums.episode === 'number'
              ? entries.find(
                  (e) =>
                    e.episode === epNums.episode &&
                    (typeof epNums.season !== 'number' || !e.season || e.season === epNums.season),
                )
              : entries[0];
          if (match) {
            const rawBuf = await downloadRegieLiveZipAsSrtBuffer(match.downloadUrl, match.refererUrl);
            const srtText = normalizeSrtContent(decodeSubtitleBuffer(rawBuf), true);
            if (parseSubtitleToCues(srtText, 0, true).length >= 2) {
              const targetPath = saveSubtitleTextNextToVideo(videoPath, cleanLang, srtText);
              enqueueSubtitleMux(videoPath, targetPath, cleanLang);
              res.json({
                ok: true,
                provider: 'regielive',
                translated: false,
                embeddedQueued: true,
                filename: path.basename(targetPath),
                subtitles: collectSubtitlesForVideo(videoPath),
              });
              return;
            }
          }
        }
      } catch {
        // continue to next provider
      }
    }

    // 2. Try OpenSubtitles v3 (Stremio)
    let imdbId = localMeta?.imdb || storedMeta?.imdb || '';
    if (!imdbId) {
      const lookupName = epInfo.isSeries ? epInfo.seriesTitle : cleanedTitle;
      const yearHint = localMeta?.year || storedMeta?.year || extractYearFromText(path.basename(videoPath));
      let looked = await lookupCinemetaMetadata(
        lookupName,
        undefined,
        epInfo.isSeries ? 'series' : 'all',
        yearHint,
      );
      if (!looked?.imdb && lookupName.includes(':')) {
        looked = await lookupCinemetaMetadata(lookupName.split(':')[0].trim(), undefined, 'all', yearHint);
      }
      if (looked?.imdb) imdbId = looked.imdb;
    }

    if (imdbId) {
      const freeRows = await fetchFreeStremioSubtitles(imdbId, cleanLang, epNums.season, epNums.episode);
      for (const row of freeRows.slice(0, 4)) {
        if (!row.downloadUrl) continue;
        try {
          const subRes = await fetch(row.downloadUrl, { signal: AbortSignal.timeout(10000) });
          if (!subRes.ok) continue;
          let rawBuf: Buffer = Buffer.from(await subRes.arrayBuffer());
          if (rawBuf.length < 30) continue;
          if (rawBuf[0] === 0x50 && rawBuf[1] === 0x4b) {
            rawBuf = await extractSubtitleFromZipBuffer(rawBuf);
          }
          const decoded = normalizeSrtContent(decodeSubtitleBuffer(rawBuf), cleanLang === 'ro');
          if (parseSubtitleToCues(decoded, 0, cleanLang === 'ro').length < 2) continue;
          const targetPath = saveSubtitleTextNextToVideo(videoPath, cleanLang, decoded);
          enqueueSubtitleMux(videoPath, targetPath, cleanLang);
          res.json({
            ok: true,
            provider: 'opensubtitles-v3',
            translated: false,
            embeddedQueued: true,
            filename: path.basename(targetPath),
            subtitles: collectSubtitlesForVideo(videoPath),
          });
          return;
        } catch {
          // try next subtitle candidate
        }
      }
    }

    // 3. Try SubtitleCat (native RO or EN auto-translated to RO)
    try {
      const scQuery =
        epInfo.isSeries && epNums.season && epNums.episode
          ? `${epInfo.seriesTitle} S${String(epNums.season).padStart(2, '0')}E${String(epNums.episode).padStart(2, '0')}`
          : epInfo.isSeries
            ? epInfo.seriesTitle
            : cleanedTitle;
      let scRows = await searchSubtitleCat(scQuery, cleanLang);
      if (scRows.length === 0 && epInfo.isSeries) {
        scRows = await searchSubtitleCat(epInfo.seriesTitle, cleanLang);
      }
      const match =
        typeof epNums.episode === 'number'
          ? scRows.find(
              (r) =>
                r.episode === epNums.episode &&
                (typeof epNums.season !== 'number' || r.season === epNums.season),
            )
          : scRows[0];
      if (match) {
        const fetched = await fetchSubtitleCatSrt(
          match.detailUrl,
          cleanLang,
          Boolean(autoTranslate && cleanLang === 'ro'),
        );
        const normalizedFetched = normalizeSrtContent(fetched.srtText, cleanLang === 'ro');
        if (parseSubtitleToCues(normalizedFetched, 0, cleanLang === 'ro').length >= 2) {
          const targetPath = saveSubtitleTextNextToVideo(videoPath, cleanLang, normalizedFetched);
          enqueueSubtitleMux(videoPath, targetPath, cleanLang);
          res.json({
            ok: true,
            provider: 'subtitlecat',
            translated: fetched.translated,
            embeddedQueued: true,
            filename: path.basename(targetPath),
            subtitles: collectSubtitlesForVideo(videoPath),
          });
          return;
        }
      }
    } catch {
      // fall through to subliminal
    }

    const lang3 = cleanLang === 'en' ? 'eng' : 'ron';
    try {
      const { stdout, stderr } = await execFileAsync(
        'subliminal',
        ['download', '-l', lang3, '-p', 'podnapisi', '-p', 'opensubtitles', videoPath],
        { timeout: 25000 },
      );
      const subs = collectSubtitlesForVideo(videoPath);
      const latestSub = subs.find((s) => s.lang === cleanLang) || subs[0];
      if (latestSub) {
        const decodedSubPath = decodeId(latestSub.id);
        if (decodedSubPath) enqueueSubtitleMux(videoPath, decodedSubPath, latestSub.lang);
      }
      res.json({
        ok: true,
        output: `${stdout}\n${stderr}`.trim(),
        embeddedQueued: Boolean(latestSub),
        subtitles: subs,
      });
    } catch {
      res.status(404).json({
        error: `Nu am găsit subtitrare online în ${cleanLang === 'ro' ? 'română' : 'engleză'} pentru „${cleanedTitle}”. Poți căuta manual în tab-ul Subtitrări sau genera din sunet.`,
      });
    }
  });

  app.post('/api/subtitle/search', async (req: Request, res: Response) => {
    const { query, lang = 'ro' } = req.body || {};
    const cfg = loadConfig();
    if (!query || typeof query !== 'string') {
      res.status(400).json({ error: 'Introdu numele filmului/serialului sau un link SubtitleCat / RegieLive' });
      return;
    }

    const trimmedQ = query.trim();
    const cleanLang: 'ro' | 'en' = lang === 'en' ? 'en' : 'ro';
    const isRegieLiveUrl = /^https?:\/\/(?:www\.)?subtitrari\.regielive\.ro\//i.test(trimmedQ);
    const isSubtitleCatUrl = /^https?:\/\/(?:www\.)?subtitlecat\.com\//i.test(trimmedQ);
    const qEpNums = extractServerEpisodeNumbers(trimmedQ);

    const combinedResults: Array<{
      id: string;
      provider: string;
      filename: string;
      language: string;
      release: string;
      downloads?: number;
      fileId?: number;
      downloadUrl?: string;
      detailUrl?: string;
      refererUrl?: string;
      needsTranslation?: boolean;
    }> = [];

    const tasks: Array<Promise<void>> = [];

    // 1. RegieLive (RO)
    if (isRegieLiveUrl || (!isSubtitleCatUrl && cleanLang === 'ro')) {
      tasks.push(
        (async () => {
          try {
            const hits = await searchRegieLiveCatalog(trimmedQ);
            for (const hit of hits.slice(0, 2)) {
              const entries = await fetchRegieLiveEntriesForShowOrUrl(hit.url, qEpNums.season);
              const filtered =
                typeof qEpNums.episode === 'number'
                  ? entries.filter(
                      (e) =>
                        e.episode === qEpNums.episode &&
                        (typeof qEpNums.season !== 'number' || !e.season || e.season === qEpNums.season),
                    )
                  : entries;
              const toPush = (filtered.length > 0 ? filtered : entries).slice(0, 40);
              for (const e of toPush) {
                combinedResults.push({
                  id: e.id,
                  provider: e.provider,
                  filename: e.filename,
                  language: 'ro',
                  release: e.release,
                  downloadUrl: e.downloadUrl,
                  refererUrl: e.refererUrl,
                  needsTranslation: false,
                });
              }
            }
          } catch {
            // ignore RegieLive lookup error
          }
        })(),
      );
    }

    // 2. SubtitleCat (direct URL or general search)
    if (isSubtitleCatUrl || !isRegieLiveUrl) {
      tasks.push(
        (async () => {
          try {
            const scRows = await searchSubtitleCat(trimmedQ, cleanLang);
            const filtered =
              typeof qEpNums.episode === 'number'
                ? scRows.filter(
                    (r) =>
                      r.episode === qEpNums.episode &&
                      (typeof qEpNums.season !== 'number' || r.season === qEpNums.season),
                  )
                : scRows;
            const toPush = (filtered.length > 0 ? filtered : scRows).slice(0, 60);
            for (const r of toPush) {
              combinedResults.push({
                id: r.id,
                provider: r.provider,
                filename: r.filename,
                language: r.language,
                release: r.release,
                detailUrl: r.detailUrl,
                needsTranslation: r.needsTranslation,
              });
            }
          } catch {
            // ignore SubtitleCat error
          }
        })(),
      );
    }

    // 3. OpenSubtitles (API key or free Stremio)
    if (!isRegieLiveUrl && !isSubtitleCatUrl) {
      tasks.push(
        (async () => {
          if (cfg.openSubtitlesApiKey) {
            try {
              const url = new URL('https://api.opensubtitles.com/api/v1/subtitles');
              url.searchParams.set('query', trimmedQ);
              url.searchParams.set('languages', cleanLang);
              const apiRes = await fetch(url.toString(), {
                headers: {
                  'Api-Key': cfg.openSubtitlesApiKey,
                  'User-Agent': 'CineNAS v1.0',
                },
                signal: AbortSignal.timeout(8000),
              });
              if (apiRes.ok) {
                const data = (await apiRes.json()) as {
                  data?: Array<{
                    id: string;
                    attributes?: {
                      language?: string;
                      release?: string;
                      download_count?: number;
                      files?: Array<{ file_id: number; file_name: string }>;
                    };
                  }>;
                };
                for (const row of (data.data || []).slice(0, 15)) {
                  combinedResults.push({
                    id: `os-${row.id}`,
                    provider: 'OpenSubtitles',
                    filename: row.attributes?.files?.[0]?.file_name || row.attributes?.release || 'subtitrare.srt',
                    language: row.attributes?.language || cleanLang,
                    release: row.attributes?.release || '',
                    downloads: row.attributes?.download_count || 0,
                    fileId: row.attributes?.files?.[0]?.file_id,
                    needsTranslation: false,
                  });
                }
                return;
              }
            } catch {
              // fallback to free
            }
          }

          try {
            const epInfo = extractServerSeriesInfo(trimmedQ, '');
            const lookupName = epInfo.isSeries ? epInfo.seriesTitle : trimmedQ;
            let meta = await lookupCinemetaMetadata(
              lookupName,
              undefined,
              epInfo.isSeries ? 'series' : 'all',
            );
            if (!meta?.imdb && lookupName.includes(':')) {
              meta = await lookupCinemetaMetadata(lookupName.split(':')[0].trim());
            }
            if (meta?.imdb) {
              const freeResults = await fetchFreeStremioSubtitles(
                meta.imdb,
                cleanLang,
                qEpNums.season,
                qEpNums.episode,
              );
              combinedResults.push(...freeResults);
            }
          } catch {
            // ignore free lookup errors
          }
        })(),
      );
    }

    await Promise.all(tasks);

    res.json({
      results: combinedResults,
      provider: combinedResults.length > 0 ? 'multi' : 'none',
      hint:
        combinedResults.length === 0
          ? `Nu am găsit subtitrări pentru „${trimmedQ}”. Poți lipi direct un link de pe SubtitleCat sau RegieLive.`
          : undefined,
    });
  });

  app.post('/api/subtitle/download-opensubtitles', async (req: Request, res: Response) => {
    const {
      videoId,
      fileId,
      downloadUrl,
      detailUrl,
      refererUrl,
      lang = 'ro',
      autoTranslate = true,
    } = req.body || {};
    const cfg = loadConfig();
    const videoPath = decodeId(String(videoId || ''));
    if (!videoPath || !isInsideAllowedDirs(videoPath, cfg.mediaDirs) || !fs.existsSync(videoPath)) {
      res.status(400).json({ error: 'Selectează mai întâi un film/episod valid de pe NAS' });
      return;
    }

    const cleanLang: 'ro' | 'en' = lang === 'en' ? 'en' : 'ro';

    try {
      // Handle SubtitleCat detail page (auto-checks -ro.srt, else downloads -orig/-en & translates if requested)
      if (typeof detailUrl === 'string' && detailUrl.startsWith('https://')) {
        const parsed = new URL(detailUrl);
        if (!parsed.hostname.endsWith('subtitlecat.com')) {
          res.status(400).json({ error: 'Domeniu SubtitleCat invalid' });
          return;
        }
        const fetched = await fetchSubtitleCatSrt(
          detailUrl,
          cleanLang,
          Boolean(autoTranslate && cleanLang === 'ro'),
        );
        const normalized = normalizeSrtContent(fetched.srtText, cleanLang === 'ro');
        if (parseSubtitleToCues(normalized, 0, cleanLang === 'ro').length < 2) {
          throw new Error('Subtitrarea descărcată nu conține replici valide.');
        }
        const savedLang = fetched.translated || fetched.sourceLang === 'ro' ? 'ro' : cleanLang === 'en' ? 'en' : 'en';
        const targetPath = saveSubtitleTextNextToVideo(videoPath, savedLang, normalized);
        enqueueSubtitleMux(videoPath, targetPath, savedLang);
        res.json({
          ok: true,
          filename: path.basename(targetPath),
          id: encodeId(targetPath),
          translated: fetched.translated,
          embeddedQueued: true,
        });
        return;
      }

      // Handle RegieLive .zip or direct OpenSubtitles URL
      let targetSubUrl = '';
      let isRegieLive = false;
      if (typeof downloadUrl === 'string' && downloadUrl.startsWith('https://')) {
        const parsed = new URL(downloadUrl);
        if (parsed.hostname.endsWith('regielive.ro')) {
          targetSubUrl = downloadUrl;
          isRegieLive = true;
        } else if (
          parsed.hostname.endsWith('strem.io') ||
          parsed.hostname.endsWith('opensubtitles.org') ||
          parsed.hostname.endsWith('opensubtitles.com')
        ) {
          targetSubUrl = downloadUrl;
        }
      }

      if (!targetSubUrl) {
        if (!cfg.openSubtitlesApiKey) {
          res.status(400).json({ error: 'Link descărcare lipsă' });
          return;
        }
        const dlRes = await fetch('https://api.opensubtitles.com/api/v1/download', {
          method: 'POST',
          headers: {
            'Api-Key': cfg.openSubtitlesApiKey,
            'Content-Type': 'application/json',
            'User-Agent': 'CineNAS v1.0',
          },
          body: JSON.stringify({ file_id: Number(fileId) }),
          signal: AbortSignal.timeout(8000),
        });
        if (!dlRes.ok) throw new Error(`OpenSubtitles download HTTP ${dlRes.status}`);
        const dlJson = (await dlRes.json()) as { link?: string };
        if (!dlJson.link) throw new Error('Link descărcare lipsă');
        targetSubUrl = dlJson.link;
      }

      let rawBuf: Buffer;
      if (isRegieLive) {
        rawBuf = await downloadRegieLiveZipAsSrtBuffer(
          targetSubUrl,
          typeof refererUrl === 'string' ? refererUrl : 'https://subtitrari.regielive.ro/',
        );
      } else {
        const subRes = await fetch(targetSubUrl, { signal: AbortSignal.timeout(10000) });
        if (!subRes.ok) throw new Error(`HTTP ${subRes.status} la descărcarea subtitrării`);
        rawBuf = Buffer.from(await subRes.arrayBuffer());
        if (rawBuf[0] === 0x50 && rawBuf[1] === 0x4b) {
          rawBuf = await extractSubtitleFromZipBuffer(rawBuf);
        }
      }

      let srtText = normalizeSrtContent(decodeSubtitleBuffer(rawBuf), cleanLang === 'ro');
      let translated = false;
      if (autoTranslate && cleanLang === 'ro' && !isRegieLive && req.body?.needsTranslation) {
        srtText = await translateSrtContent(srtText, 'ro');
        translated = true;
      }
      if (parseSubtitleToCues(srtText, 0, cleanLang === 'ro').length < 2) {
        throw new Error('Subtitrarea descărcată este goală sau într-un format corupt.');
      }

      const targetPath = saveSubtitleTextNextToVideo(videoPath, cleanLang, srtText);
      enqueueSubtitleMux(videoPath, targetPath, cleanLang);
      res.json({
        ok: true,
        filename: path.basename(targetPath),
        id: encodeId(targetPath),
        translated,
        embeddedQueued: true,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Eroare descărcare subtitrare' });
    }
  });

  app.post('/api/subtitle/translate', async (req: Request, res: Response) => {
    const {
      subtitleId,
      contentBase64,
      videoId,
      targetLang = 'ro',
      saveToNas = false,
    } = req.body || {};
    const cfg = loadConfig();
    const cleanLang: 'ro' | 'en' = targetLang === 'en' ? 'en' : 'ro';

    try {
      let rawText = '';
      let targetVideoPath: string | null = null;

      if (subtitleId && typeof subtitleId === 'string') {
        const subPath = decodeId(subtitleId);
        if (!subPath || !isInsideAllowedDirs(subPath, cfg.mediaDirs) || !fs.existsSync(subPath)) {
          res.status(404).json({ error: 'Fișierul de subtitrare nu a fost găsit pe NAS' });
          return;
        }
        rawText = decodeSubtitleBuffer(fs.readFileSync(subPath));
        if (videoId && typeof videoId === 'string') {
          const vPath = decodeId(videoId);
          if (vPath && isInsideAllowedDirs(vPath, cfg.mediaDirs) && fs.existsSync(vPath)) {
            targetVideoPath = vPath;
          }
        }
        if (!targetVideoPath) {
          // Infer parent video in same directory
          const subDir = path.dirname(subPath);
          const subLower = path.basename(subPath).toLowerCase();
          const dirEntries = fs.readdirSync(subDir, { withFileTypes: true });
          const matchedVideo = dirEntries.find((e) => {
            if (!e.isFile()) return false;
            const ext = path.extname(e.name).toLowerCase();
            if (!VIDEO_EXTS.has(ext)) return false;
            const vBase = path.basename(e.name, ext).toLowerCase();
            return subLower.startsWith(vBase);
          });
          if (matchedVideo) {
            targetVideoPath = path.join(subDir, matchedVideo.name);
          }
        }
      } else if (contentBase64 && typeof contentBase64 === 'string') {
        rawText = decodeSubtitleBuffer(Buffer.from(contentBase64, 'base64'));
        if (saveToNas && videoId && typeof videoId === 'string') {
          const vPath = decodeId(videoId);
          if (vPath && isInsideAllowedDirs(vPath, cfg.mediaDirs) && fs.existsSync(vPath)) {
            targetVideoPath = vPath;
          }
        }
      } else {
        res.status(400).json({ error: 'Lipsește subtitrarea de tradus' });
        return;
      }

      const translatedSrt = await translateSrtContent(rawText, cleanLang);
      const vtt = convertToWebVtt(translatedSrt, 0, cleanLang === 'ro');
      const translatedSrtBase64 = Buffer.from(translatedSrt, 'utf8').toString('base64');

      if (targetVideoPath && (subtitleId || saveToNas)) {
        const savedPath = saveSubtitleTextNextToVideo(targetVideoPath, cleanLang, translatedSrt);
        enqueueSubtitleMux(targetVideoPath, savedPath, cleanLang);
        res.json({
          ok: true,
          filename: path.basename(savedPath),
          id: encodeId(savedPath),
          embeddedQueued: true,
          translatedSrtBase64,
          vtt,
        });
        return;
      }

      res.json({ ok: true, translatedSrtBase64, vtt });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Traducerea subtitrării a eșuat',
      });
    }
  });

  app.post('/api/subtitle/delete', (req: Request, res: Response) => {
    const { subtitleId, videoId } = req.body || {};
    const cfg = loadConfig();
    const subPath = decodeId(String(subtitleId || ''));
    if (!subPath || !isInsideAllowedDirs(subPath, cfg.mediaDirs)) {
      res.status(403).json({ error: 'Acces refuzat la fișierul de subtitrare.' });
      return;
    }
    const ext = path.extname(subPath).toLowerCase();
    if (!SUB_EXTS.has(ext)) {
      res.status(400).json({ error: 'Fișierul selectat nu este o subtitrare validă.' });
      return;
    }
    if (!fs.existsSync(subPath)) {
      res.status(404).json({ error: 'Subtitrarea nu mai există pe disc.' });
      return;
    }
    try {
      fs.unlinkSync(subPath);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Nu s-a putut șterge subtitrarea.',
      });
      return;
    }
    const vPath = videoId ? decodeId(String(videoId)) : '';
    const updatedSubtitles =
      vPath && isInsideAllowedDirs(vPath, cfg.mediaDirs) && fs.existsSync(vPath)
        ? collectSubtitlesForVideo(vPath)
        : [];
    invalidateLibraryCache();
    res.json({ ok: true, subtitles: updatedSubtitles });
  });

  // Series-wide batch subtitle downloader & translator (RegieLive + SubtitleCat)
  interface InternalSeriesSubJob {
    id: string;
    seriesKey: string;
    seriesTitle: string;
    customSource: string;
    lang: 'ro' | 'en';
    status: 'running' | 'done' | 'error' | 'cancelled';
    totalEpisodes: number;
    processedEpisodes: number;
    downloadedCount: number;
    translatedCount: number;
    skippedExistingCount: number;
    failedCount: number;
    currentEpisodeLabel?: string;
    stage?: string;
    error?: string;
    startedAt: number;
    finishedAt?: number;
    cancelRequested?: boolean;
  }

  let activeSeriesSubJob: InternalSeriesSubJob | null = null;
  let lastFinishedSeriesSubJob: InternalSeriesSubJob | null = null;

  function toPublicSeriesSubJob(j: InternalSeriesSubJob | null) {
    if (!j) return null;
    const { cancelRequested: _c, customSource: _cs, ...rest } = j;
    return rest;
  }

  async function runSeriesBatchSubtitleJob(job: InternalSeriesSubJob): Promise<void> {
    try {
      const cfg = loadConfig();
      const { items } = scanLibrary(cfg.mediaDirs);
      const episodePool: Array<{
        it: (typeof items)[number];
        nums: { season?: number; episode?: number };
      }> = [];
      const folderCounts = new Map<string, number>();
      for (const it of items) {
        const fi = getShowFolderInfoServer(it.folder);
        if (fi.hasDedicatedShowFolder && fi.showFolderPath) {
          const fl = fi.showFolderPath.toLowerCase();
          folderCounts.set(fl, (folderCounts.get(fl) || 0) + 1);
        }
      }
      for (const it of items) {
        const info = extractServerSeriesInfo(it.title, it.folder);
        const fi = getShowFolderInfoServer(it.folder);
        const nums = extractServerEpisodeNumbers(it.title);
        const fKey = fi.showFolderName ? normalizeSeriesKey(fi.showFolderName) : '';
        const inMultiFolder =
          fi.hasDedicatedShowFolder &&
          ((folderCounts.get(fi.showFolderPath.toLowerCase()) || 0) >= 2 || typeof fi.folderSeason === 'number');
        const matchesKey =
          (info.isSeries && info.seriesKey === job.seriesKey) ||
          (inMultiFolder && fKey === job.seriesKey);
        if (matchesKey) {
          episodePool.push({
            it,
            nums: {
              season: nums.season ?? fi.folderSeason,
              episode: nums.episode,
            },
          });
        }
      }
      const episodes = episodePool.sort(
        (a, b) =>
          (a.nums.season || 0) - (b.nums.season || 0) ||
          (a.nums.episode || 0) - (b.nums.episode || 0) ||
          a.it.title.localeCompare(b.it.title, 'ro', { numeric: true }),
      );
      episodes.forEach((ep, idx) => {
        if (typeof ep.nums.episode !== 'number') {
          ep.nums.episode = idx + 1;
        }
        if (typeof ep.nums.season !== 'number') {
          ep.nums.season = 1;
        }
      });

      job.totalEpisodes = episodes.length;
      if (episodes.length === 0) {
        throw new Error('Nu am găsit episoade pentru acest serial.');
      }

      const sourceTrimmed = job.customSource.trim();
      const isDirectRegieLive = /^https?:\/\/(?:www\.)?subtitrari\.regielive\.ro\//i.test(sourceTrimmed);
      const isDirectSubtitleCat = /^https?:\/\/(?:www\.)?subtitlecat\.com\//i.test(sourceTrimmed);
      const searchTitle =
        !isDirectRegieLive && !isDirectSubtitleCat && sourceTrimmed
          ? sourceTrimmed
          : job.seriesTitle;

      let regieLiveEntries: RegieLiveEntry[] = [];
      let subtitleCatEntries: SubtitleCatEntry[] = [];

      if (job.lang === 'ro' && !isDirectSubtitleCat) {
        job.stage = 'Caută episoadele pe RegieLive (Română)...';
        try {
          if (isDirectRegieLive) {
            regieLiveEntries = await fetchRegieLiveEntriesForShowOrUrl(sourceTrimmed);
          } else {
            const rlHits = await searchRegieLiveCatalog(searchTitle);
            if (rlHits[0]) {
              regieLiveEntries = await fetchRegieLiveEntriesForShowOrUrl(rlHits[0].url);
            }
          }
        } catch {
          // continue to SubtitleCat
        }
      }

      if (!isDirectRegieLive) {
        job.stage = 'Caută episoadele pe SubtitleCat...';
        try {
          const scInput = isDirectSubtitleCat ? sourceTrimmed : searchTitle;
          subtitleCatEntries = await searchSubtitleCat(scInput, job.lang);
        } catch {
          // continue with whatever we found
        }
      }

      for (const { it, nums } of episodes) {
        if (job.cancelRequested) {
          job.status = 'cancelled';
          job.stage = 'Oprit de utilizator';
          job.finishedAt = Date.now();
          return;
        }

        const epCode =
          nums.season && nums.episode
            ? `S${String(nums.season).padStart(2, '0')}E${String(nums.episode).padStart(2, '0')}`
            : it.title;
        job.currentEpisodeLabel = epCode;

        const videoPath = decodeId(it.id);
        if (!videoPath || !fs.existsSync(videoPath)) {
          job.failedCount++;
          job.processedEpisodes++;
          continue;
        }

        // Skip if target language subtitle already exists next to video
        const videoBase = path.basename(videoPath, path.extname(videoPath));
        const expectedRo = path.join(path.dirname(videoPath), `${videoBase}.${job.lang}.srt`);
        const alreadyHasTarget =
          fs.existsSync(expectedRo) ||
          it.subtitles.some((s) => s.lang === job.lang && !s.filename.includes('.ai.'));
        if (alreadyHasTarget) {
          job.skippedExistingCount++;
          job.processedEpisodes++;
          continue;
        }

        let handled = false;

        // 1. Try RegieLive match
        if (regieLiveEntries.length > 0 && typeof nums.episode === 'number') {
          const rlMatch = regieLiveEntries.find(
            (e) =>
              e.episode === nums.episode &&
              (typeof nums.season !== 'number' || !e.season || e.season === nums.season),
          );
          if (rlMatch) {
            try {
              job.stage = `${epCode} · Descărcare RegieLive (RO)...`;
              const rawBuf = await downloadRegieLiveZipAsSrtBuffer(rlMatch.downloadUrl, rlMatch.refererUrl);
              const srtText = normalizeSrtContent(decodeSubtitleBuffer(rawBuf), true);
              if (parseSubtitleToCues(srtText, 0, true).length >= 2) {
                const savedSubPath = saveSubtitleTextNextToVideo(videoPath, job.lang, srtText);
                enqueueSubtitleMux(videoPath, savedSubPath, job.lang);
                job.downloadedCount++;
                handled = true;
              }
            } catch {
              // fallback to SubtitleCat below
            }
          }
        }

        // 2. Try SubtitleCat match (+ translate if not RO)
        if (!handled && subtitleCatEntries.length > 0 && typeof nums.episode === 'number') {
          const scMatch = subtitleCatEntries.find(
            (r) =>
              r.episode === nums.episode &&
              (typeof nums.season !== 'number' || r.season === nums.season),
          );
          if (scMatch) {
            try {
              job.stage = `${epCode} · Descărcare & traducere SubtitleCat...`;
              const fetched = await fetchSubtitleCatSrt(
                scMatch.detailUrl,
                job.lang,
                job.lang === 'ro',
              );
              const norm = normalizeSrtContent(fetched.srtText, job.lang === 'ro');
              if (parseSubtitleToCues(norm, 0, job.lang === 'ro').length >= 2) {
                const savedSubPath = saveSubtitleTextNextToVideo(videoPath, job.lang, norm);
                enqueueSubtitleMux(videoPath, savedSubPath, job.lang);
                job.downloadedCount++;
                if (fetched.translated) job.translatedCount++;
                handled = true;
              }
            } catch (err) {
              if (err instanceof Error && err.message.includes('limitare temporară')) {
                job.error = err.message;
              }
            }
          }
        }

        if (!handled) {
          job.failedCount++;
        }
        job.processedEpisodes++;
        await new Promise((r) => setTimeout(r, 150));
      }

      job.status = 'done';
      job.stage = `Finalizat: ${job.downloadedCount} descărcate (${job.translatedCount} traduse în RO)`;
      job.finishedAt = Date.now();
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : 'Eroare la descărcarea subtitrărilor serialului';
      job.finishedAt = Date.now();
    } finally {
      lastFinishedSeriesSubJob = { ...job };
      activeSeriesSubJob = null;
    }
  }

  app.get('/api/series/subtitles/status', (_req: Request, res: Response) => {
    res.json({
      activeJob: toPublicSeriesSubJob(activeSeriesSubJob),
      lastJob: toPublicSeriesSubJob(lastFinishedSeriesSubJob),
    });
  });

  app.post('/api/series/subtitles/start', (req: Request, res: Response) => {
    const { seriesKey, seriesTitle, customSource = '', lang = 'ro' } = req.body || {};
    if (!seriesKey || typeof seriesKey !== 'string') {
      res.status(400).json({ error: 'Lipsește serialul selectat' });
      return;
    }
    if (activeSeriesSubJob) {
      res.status(409).json({
        error: `O descărcare în lot este deja activă pentru „${activeSeriesSubJob.seriesTitle}”.`,
      });
      return;
    }

    const job: InternalSeriesSubJob = {
      id: `ser-${Date.now()}`,
      seriesKey: seriesKey.trim(),
      seriesTitle: String(seriesTitle || seriesKey).trim(),
      customSource: String(customSource || '').trim(),
      lang: lang === 'en' ? 'en' : 'ro',
      status: 'running',
      totalEpisodes: 0,
      processedEpisodes: 0,
      downloadedCount: 0,
      translatedCount: 0,
      skippedExistingCount: 0,
      failedCount: 0,
      stage: 'Inițializare...',
      startedAt: Date.now(),
    };
    activeSeriesSubJob = job;
    void runSeriesBatchSubtitleJob(job);
    res.json({ ok: true, activeJob: toPublicSeriesSubJob(job) });
  });

  app.post('/api/series/subtitles/cancel', (req: Request, res: Response) => {
    const jobId = String(req.body?.jobId || '');
    if (activeSeriesSubJob && (!jobId || activeSeriesSubJob.id === jobId)) {
      activeSeriesSubJob.cancelRequested = true;
      res.json({ ok: true });
      return;
    }
    res.status(404).json({ error: 'Nu există nicio descărcare în lot activă' });
  });

  // Transmission RPC proxy
  app.get('/api/torrents', async (_req: Request, res: Response) => {
    const cfg = loadConfig();
    try {
      const data = await callTransmissionRpc(cfg, 'torrent-get', {
        fields: [
          'id',
          'name',
          'status',
          'percentDone',
          'rateDownload',
          'rateUpload',
          'eta',
          'sizeWhenDone',
          'leftUntilDone',
          'downloadDir',
          'errorString',
          'addedDate',
        ],
      });
      const rawTorrents = Array.isArray(data.torrents) ? (data.torrents as Array<Record<string, unknown>>) : [];
      const torrents = rawTorrents.map((t) => ({
        id: Number(t.id),
        name: String(t.name || 'Torrent'),
        status: Number(t.status || 0),
        statusText: TRANSMISSION_STATUS_MAP[Number(t.status || 0)] || 'Necunoscut',
        percentDone: Number(t.percentDone || 0),
        rateDownload: Number(t.rateDownload || 0),
        rateUpload: Number(t.rateUpload || 0),
        eta: Number(t.eta ?? -1),
        sizeWhenDone: Number(t.sizeWhenDone || 0),
        leftUntilDone: Number(t.leftUntilDone || 0),
        downloadDir: String(t.downloadDir || ''),
        errorString: String(t.errorString || ''),
        addedDate: Number(t.addedDate || 0),
      }));
      torrents.sort((a, b) => b.addedDate - a.addedDate);
      res.json({ connected: true, torrents, downloadDir: cfg.defaultDownloadDir });
    } catch (err) {
      res.json({
        connected: false,
        torrents: [],
        downloadDir: cfg.defaultDownloadDir,
        error: err instanceof Error ? err.message : 'Nu mă pot conecta la Transmission RPC',
      });
    }
  });

  const PUBLIC_TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'udp://exodus.desync.com:6969/announce',
    'udp://tracker.bittor.pw:1337/announce',
  ];

  function buildMagnet(infoHash: string, name: string): string {
    const tr = PUBLIC_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join('');
    return `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(name)}${tr}`;
  }

  app.post('/api/torrents/filelist-test', async (req: Request, res: Response) => {
    const cfg = loadConfig();
    const user =
      typeof req.body?.username === 'string' && req.body.username.trim()
        ? req.body.username.trim().slice(0, 120)
        : (cfg.filelistUsername || '').trim();
    const key =
      typeof req.body?.passkey === 'string' && req.body.passkey.trim()
        ? req.body.passkey.trim().slice(0, 128)
        : (cfg.filelistPasskey || '').trim();

    if (!user || !key) {
      res.status(400).json({ error: 'Introdu mai întâi Username și Passkey FileList.' });
      return;
    }

    const basicAuth = Buffer.from(`${user}:${key}`, 'utf8').toString('base64');
    const params = new URLSearchParams({
      action: 'latest-torrents',
      category: '15',
      limit: '1',
      output: 'json',
    });

    try {
      const r = await fetch(`https://filelist.io/api.php?${params.toString()}`, {
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'User-Agent': 'Mozilla/5.0 (compatible; CineNAS/1.0)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      });
      const raw = (await r.text()).trim().split(key).join('***');
      if (!r.ok) {
        let detail = '';
        try {
          const parsed = JSON.parse(raw) as { error?: string };
          if (parsed?.error) detail = String(parsed.error).trim().slice(0, 160);
        } catch {
          if (/cloudflare|just a moment|attention required|cf-ray/i.test(raw)) {
            detail = 'blocat temporar de Cloudflare';
          }
        }
        res.status(r.status === 429 ? 429 : 400).json({
          ok: false,
          error: detail
            ? `FileList.io (HTTP ${r.status}): ${detail}`
            : `FileList.io a refuzat conexiunea (HTTP ${r.status}). Verifică Username și Passkey-ul din Profil → API (nu parola contului).`,
        });
        return;
      }

      const data = JSON.parse(raw) as unknown;
      if (!Array.isArray(data)) {
        const errText =
          data && typeof data === 'object' && 'error' in data
            ? String((data as { error?: unknown }).error || '').slice(0, 160)
            : 'Răspuns neașteptat de la FileList.';
        res.status(400).json({ ok: false, error: `FileList.io: ${errText}` });
        return;
      }

      res.json({ ok: true, count: data.length });
    } catch {
      res.status(502).json({
        ok: false,
        error: 'Nu s-a putut contacta filelist.io (verifică DNS / internetul NAS-ului).',
      });
    }
  });

  app.get('/api/torrents/search', async (req: Request, res: Response) => {
    try {
    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || 'all');
    const roAudioOnly = req.query.roAudioOnly === '1' || req.query.roAudioOnly === 'true';
    const cfg = loadConfig();
    const filelistUser = (cfg.filelistUsername || '').trim();
    const filelistKey = (cfg.filelistPasskey || '').trim();
    const filelistConfigured = Boolean(filelistUser && filelistKey);

    if (!q && category !== 'movies' && category !== 'animation' && !(filelistConfigured && roAudioOnly)) {
      res.status(400).json({ error: 'Introdu numele filmului sau alege Film / Desen animat pentru recomandări' });
      return;
    }

    type SearchRow = {
      id: string;
      title: string;
      movieTitle?: string;
      year?: number;
      rating?: number;
      genres?: string[];
      quality?: string;
      sizeBytes: number;
      seeders: number;
      leechers: number;
      source: string;
      infoHash: string;
      magnet: string;
      coverImage?: string;
      imdb?: string;
      filelistId?: number;
      audioRo?: boolean;
      smallDescription?: string;
      freeleech?: boolean;
    };

    const RO_AUDIO_RE =
      /\b(dublat|audio[.\s_-]*ro|rom[aâ]n[aă]|romanian|ro[.\s_-]*dub|dub[.\s_-]*ro|ro[.\s_-]*audio|hd-ro|dvd-ro|blu-ray-ro)\b/i;

    const byHash = new Map<string, SearchRow>();
    const sourcesChecked = new Set<string>();
    let filelistWarning: string | undefined;

    const fetchFilelist = async (): Promise<SearchRow[]> => {
      if (!filelistConfigured) return [];
      const flCategory =
        category === 'animation'
          ? '15,24'
          : category === 'movies'
            ? '1,2,3,4,6,19,20,25,26'
            : category === 'series'
              ? '21,23,27'
              : '1,2,3,4,6,15,19,20,21,23,24,25,26,27';

      const params = new URLSearchParams({
        category: flCategory,
        output: 'json',
      });

      if (q) {
        params.set('action', 'search-torrents');
        params.set('type', 'name');
        params.set('query', q);
      } else {
        params.set('action', 'latest-torrents');
        params.set('limit', '60');
      }

      const basicAuth = Buffer.from(`${filelistUser}:${filelistKey}`, 'utf8').toString('base64');

      const parseFilelistErr = async (resp: globalThis.Response): Promise<string> => {
        try {
          const raw = (await resp.text()).trim();
          const redacted = raw.split(filelistKey).join('***');
          try {
            const parsed = JSON.parse(redacted) as { error?: string };
            if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
              return parsed.error.trim().slice(0, 160);
            }
          } catch {
            if (/cloudflare|just a moment|attention required|cf-ray/i.test(redacted)) {
              return 'blocat temporar de protecția Cloudflare (încearcă peste câteva minute)';
            }
          }
        } catch {
          // ignore body parse failure
        }
        return '';
      };

      try {
        const r = await fetch(`https://filelist.io/api.php?${params.toString()}`, {
          headers: {
            Authorization: `Basic ${basicAuth}`,
            'User-Agent': 'Mozilla/5.0 (compatible; CineNAS/1.0)',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(7000),
        });
        if (r.status === 401 || r.status === 403) {
          const detail = await parseFilelistErr(r);
          filelistWarning = detail
            ? `FileList.io a refuzat autentificarea (HTTP ${r.status}): ${detail}`
            : `FileList.io a refuzat autentificarea (HTTP ${r.status} — verifică Username și Passkey-ul de 32 caractere din Profil → API în Setări).`;
          return [];
        }
        if (r.status === 429) {
          filelistWarning = 'FileList.io a atins limita temporară de cereri API (150/oră).';
          return [];
        }
        if (!r.ok) {
          const detail = await parseFilelistErr(r);
          filelistWarning = detail
            ? `FileList.io HTTP ${r.status}: ${detail}`
            : `FileList.io nu a răspuns (HTTP ${r.status}).`;
          return [];
        }

        const rawBody = (await r.text()).trim();
        if (!rawBody) {
          filelistWarning = 'FileList.io a trimis un răspuns gol. Încearcă din nou peste câteva secunde.';
          return [];
        }
        let payload:
          | Array<{
              id?: number;
              name?: string;
              size?: number;
              category?: string;
              seeders?: number;
              leechers?: number;
              small_description?: string;
              imdb?: string | null;
              freeleech?: number | boolean;
            }>
          | { error?: string };
        try {
          payload = JSON.parse(rawBody);
        } catch {
          filelistWarning = /cloudflare|just a moment|attention required|cf-ray/i.test(rawBody)
            ? 'FileList.io este blocat temporar de protecția Cloudflare.'
            : 'FileList.io a trimis un răspuns invalid. Încearcă din nou.';
          return [];
        }

        if (!Array.isArray(payload)) {
          if (payload && typeof payload.error === 'string' && payload.error.trim()) {
            filelistWarning = `FileList.io: ${payload.error.trim().slice(0, 120)}`;
          }
          return [];
        }

        sourcesChecked.add('FileList');
        const out: SearchRow[] = [];
        for (const row of payload) {
          const flId = Number(row.id);
          if (!Number.isInteger(flId) || flId <= 0 || !row.name) continue;
          const desc = String(row.small_description || '').trim();
          const catName = String(row.category || '').trim();
          const isDesene = /desene|anime/i.test(catName);
          const audioRo =
            RO_AUDIO_RE.test(row.name) ||
            RO_AUDIO_RE.test(desc) ||
            RO_AUDIO_RE.test(catName);
          const qualityMatch = row.name.match(/\b(2160p|4K|1080p|720p|480p)\b/i);
          const yearMatch = row.name.match(/\b(19\d{2}|20\d{2})\b/);
          const imdbRaw = row.imdb ? String(row.imdb).trim() : '';
          const imdbCode = imdbRaw
            ? imdbRaw.startsWith('tt')
              ? imdbRaw
              : /^\d+$/.test(imdbRaw)
                ? `tt${imdbRaw}`
                : undefined
            : undefined;
          const descGenres = desc
            ? desc
                .split(/[|,;/]+/)
                .map((s) => translateGenre(s.trim()))
                .filter(Boolean)
            : [];
          const rowGenres = Array.from(
            new Set([
              ...(isDesene || category === 'animation' ? ['Animație'] : []),
              ...descGenres,
            ]),
          );

          out.push({
            id: `fl-${flId}`,
            filelistId: flId,
            title: row.name,
            year: yearMatch ? Number(yearMatch[1]) : undefined,
            genres: rowGenres.length > 0 ? rowGenres : undefined,
            quality: qualityMatch ? qualityMatch[1].toUpperCase() : undefined,
            sizeBytes: Number(row.size || 0),
            seeders: Number(row.seeders || 0),
            leechers: Number(row.leechers || 0),
            source: 'FileList',
            infoHash: `FL-${flId}`,
            magnet: '',
            imdb: imdbCode,
            audioRo,
            smallDescription: desc || undefined,
            freeleech: Boolean(row.freeleech),
          });
        }
        return out;
      } catch {
        filelistWarning = 'FileList.io nu a putut fi contactat (verifică DNS/conexiunea NAS-ului).';
        return [];
      }
    };

    const fetchYts = async (): Promise<SearchRow[]> => {
      if (category === 'series') return [];
      const genreParam = category === 'animation' ? '&genre=animation' : '';
      const queryParam = q ? `&query_term=${encodeURIComponent(q)}` : '';
      const endpoints = [
        `https://movies-api.accel.li/api/v2/list_movies.json?limit=20&sort_by=seeds${queryParam}${genreParam}`,
        `https://yts.mx/api/v2/list_movies.json?limit=20&sort_by=seeds${queryParam}${genreParam}`,
      ];
      for (const endpoint of endpoints) {
        try {
          const r = await fetch(endpoint, {
            headers: { 'User-Agent': 'CineNAS/1.0' },
            signal: AbortSignal.timeout(5500),
          });
          if (!r.ok) continue;
          const json = (await r.json()) as {
            data?: {
              movies?: Array<{
                title: string;
                year?: number;
                rating?: number;
                genres?: string[];
                imdb_code?: string;
                medium_cover_image?: string;
                torrents?: Array<{
                  hash: string;
                  quality?: string;
                  type?: string;
                  seeds?: number;
                  peers?: number;
                  size_bytes?: number;
                }>;
              }>;
            };
          };
          sourcesChecked.add('YTS');
          const out: SearchRow[] = [];
          for (const m of json.data?.movies || []) {
            const genresRo = Array.isArray(m.genres)
              ? Array.from(new Set(m.genres.map(translateGenre).filter(Boolean)))
              : [];
            if (category === 'animation') {
              const idx = genresRo.indexOf('Animație');
              if (idx > 0) {
                genresRo.splice(idx, 1);
                genresRo.unshift('Animație');
              } else if (idx === -1) {
                genresRo.unshift('Animație');
              }
            }
            for (const t of m.torrents || []) {
              if (!t.hash) continue;
              const hash = t.hash.toUpperCase();
              const label = `${m.title}${m.year ? ` (${m.year})` : ''} [${t.quality || 'HD'}]${t.type ? ` [${t.type}]` : ''}`;
              out.push({
                id: `yts-${hash}`,
                title: label,
                movieTitle: m.title,
                year: m.year,
                rating: m.rating,
                genres: genresRo.length > 0 ? genresRo : undefined,
                quality: t.quality || 'HD',
                sizeBytes: Number(t.size_bytes || 0),
                seeders: Number(t.seeds || 0),
                leechers: Number(t.peers || 0),
                source: 'YTS',
                infoHash: hash,
                magnet: buildMagnet(hash, label),
                coverImage: m.medium_cover_image,
                imdb: m.imdb_code,
              });
            }
          }
          return out;
        } catch {
          // try fallback mirror
        }
      }
      return [];
    };

    const fetchKnaben = async (): Promise<SearchRow[]> => {
      if (!q) return [];
      const cats =
        category === 'movies'
          ? [3000000]
          : category === 'series'
            ? [2000000]
            : category === 'animation'
              ? [3000000, 2000000, 6000000]
              : [3000000, 2000000];
      const r = await fetch('https://api.knaben.org/v1', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'CineNAS/1.0',
        },
        body: JSON.stringify({
          search_field: 'title',
          query: q,
          order_by: 'seeders',
          order_direction: 'desc',
          categories: cats,
          size: 35,
        }),
        signal: AbortSignal.timeout(5500),
      });
      if (!r.ok) return [];
      const json = (await r.json()) as {
        hits?: Array<{
          id?: string;
          title?: string;
          hash?: string;
          bytes?: number;
          seeders?: number;
          liveSeeders?: number;
          peers?: number;
          livePeers?: number;
          tracker?: string;
          category?: string;
          magnetUrl?: string;
        }>;
      };
      const out: SearchRow[] = [];
      for (const hit of json.hits || []) {
        if (!hit.hash || !hit.title) continue;
        const hash = hit.hash.toUpperCase();
        const trackerName = hit.tracker || 'Knaben';
        sourcesChecked.add(trackerName);
        const qualityMatch = hit.title.match(/\b(2160p|4K|1080p|720p|480p)\b/i);
        const isAnimeHit = (hit.category || '').toLowerCase().includes('anime');
        out.push({
          id: `kn-${hit.id || hash}`,
          title: hit.title,
          genres: isAnimeHit || category === 'animation' ? ['Animație'] : undefined,
          quality: qualityMatch ? qualityMatch[1].toUpperCase() : undefined,
          sizeBytes: Number(hit.bytes || 0),
          seeders: Number(hit.liveSeeders ?? hit.seeders ?? 0),
          leechers: Number(hit.livePeers ?? hit.peers ?? 0),
          source: trackerName,
          infoHash: hash,
          magnet: hit.magnetUrl || buildMagnet(hash, hit.title),
          audioRo: RO_AUDIO_RE.test(hit.title),
        });
      }
      return out;
    };

    const fetchTorrentsCsv = async (): Promise<SearchRow[]> => {
      if (!q) return [];
      const r = await fetch(
        `https://torrents-csv.com/service/search?q=${encodeURIComponent(q)}&size=25`,
        {
          headers: { 'User-Agent': 'CineNAS/1.0' },
          signal: AbortSignal.timeout(5500),
        },
      );
      if (!r.ok) return [];
      const json = (await r.json()) as {
        torrents?: Array<{
          infohash?: string;
          name?: string;
          size_bytes?: number;
          seeders?: number;
          leechers?: number;
        }>;
      };
      sourcesChecked.add('Torrents-CSV');
      const out: SearchRow[] = [];
      for (const t of json.torrents || []) {
        if (!t.infohash || !t.name) continue;
        const hash = t.infohash.toUpperCase();
        const qualityMatch = t.name.match(/\b(2160p|4K|1080p|720p|480p)\b/i);
        out.push({
          id: `tcsv-${hash}`,
          title: t.name,
          quality: qualityMatch ? qualityMatch[1].toUpperCase() : undefined,
          sizeBytes: Number(t.size_bytes || 0),
          seeders: Number(t.seeders || 0),
          leechers: Number(t.leechers || 0),
          source: 'Torrents-CSV',
          infoHash: hash,
          magnet: buildMagnet(hash, t.name),
          audioRo: RO_AUDIO_RE.test(t.name),
        });
      }
      return out;
    };

    const fetchApibay = async (): Promise<SearchRow[]> => {
      if (!q) return [];
      const cat =
        category === 'movies'
          ? '201'
          : category === 'series'
            ? '205'
            : '200';
      const url = `https://apibay.org/q.php?q=${encodeURIComponent(q)}&cat=${cat}`;
      const r = await fetch(url, {
        headers: { 'User-Agent': 'CineNAS/1.0' },
        signal: AbortSignal.timeout(5500),
      });
      if (!r.ok) return [];
      const rows = (await r.json()) as Array<{
        id: string;
        name: string;
        info_hash: string;
        leechers: string;
        seeders: string;
        size: string;
        imdb?: string;
      }>;
      sourcesChecked.add('The Pirate Bay');
      if (!Array.isArray(rows)) return [];
      const out: SearchRow[] = [];
      for (const row of rows) {
        if (!row.info_hash || row.id === '0' || /^0+$/.test(row.info_hash)) continue;
        const hash = row.info_hash.toUpperCase();
        const qualityMatch = row.name.match(/\b(2160p|4K|1080p|720p|480p)\b/i);
        out.push({
          id: `tpb-${row.id}`,
          title: row.name,
          quality: qualityMatch ? qualityMatch[1].toUpperCase() : undefined,
          sizeBytes: Number(row.size || 0),
          seeders: Number(row.seeders || 0),
          leechers: Number(row.leechers || 0),
          source: 'The Pirate Bay',
          infoHash: hash,
          magnet: buildMagnet(hash, row.name),
          imdb: row.imdb || undefined,
          audioRo: RO_AUDIO_RE.test(row.name),
        });
      }
      return out.slice(0, 35);
    };

    const [flSettled, ytsSettled, knabenSettled, csvSettled, tpbSettled, queryMetaSettled] =
      await Promise.allSettled([
        fetchFilelist(),
        fetchYts(),
        fetchKnaben(),
        fetchTorrentsCsv(),
        fetchApibay(),
        q ? lookupCinemetaMetadata(q, undefined, category) : Promise.resolve(null),
      ]);

    const orderedBatches = [flSettled, ytsSettled, knabenSettled, csvSettled, tpbSettled];
    for (const batch of orderedBatches) {
      if (batch.status !== 'fulfilled') continue;
      for (const item of batch.value) {
        if (!byHash.has(item.infoHash)) {
          byHash.set(item.infoHash, item);
        }
      }
    }

    const queryMeta = queryMetaSettled.status === 'fulfilled' ? queryMetaSettled.value : null;
    const ytsItems = ytsSettled.status === 'fulfilled' ? ytsSettled.value : [];
    const ytsSample = ytsItems.find((v) => v.coverImage);
    const fallbackCover = q ? (queryMeta?.posterUrl || ytsSample?.coverImage) : undefined;
    const rawFallbackGenres = (queryMeta?.genres && queryMeta.genres.length > 0) ? queryMeta.genres : ytsSample?.genres;
    const fallbackGenres =
      category === 'animation'
        ? Array.from(new Set(['Animație', ...(rawFallbackGenres || [])]))
        : rawFallbackGenres;
    const fallbackYear = queryMeta?.year || ytsSample?.year;
    const fallbackRating = queryMeta?.rating || ytsSample?.rating;
    const fallbackMovieTitle = queryMeta?.title || ytsSample?.movieTitle;

    const results = Array.from(byHash.values())
      .filter((item) => !/\b(flac|mp3|320kbps|lossless|discography|ost|soundtrack)\b/i.test(item.title))
      .filter((item) => (!roAudioOnly ? true : Boolean(item.audioRo)))
      .map((item) => ({
        ...item,
        movieTitle: item.movieTitle || fallbackMovieTitle,
        year: item.year || fallbackYear,
        rating: item.rating || fallbackRating,
        genres: item.genres && item.genres.length > 0 ? item.genres : fallbackGenres,
        coverImage: item.coverImage || fallbackCover,
      }))
      .sort((a, b) => {
        if (Boolean(a.audioRo) !== Boolean(b.audioRo)) {
          return a.audioRo ? -1 : 1;
        }
        if (category === 'animation') {
          const isAnim = (row: typeof a) =>
            row.source === 'FileList' ||
            row.source === 'YTS' ||
            /\b(animat|cartoon|disney|pixar|dreamworks|illumination|dublat|anime)\b/i.test(row.title);
          const aAnim = isAnim(a);
          const bAnim = isAnim(b);
          if (aAnim !== bAnim) return aAnim ? -1 : 1;
        }
        return b.seeders - a.seeders;
      });

    res.json({
      query: q,
      category,
      results,
      sourcesChecked: Array.from(sourcesChecked),
      filelistConfigured,
      filelistWarning,
    });
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          error:
            err instanceof Error && err.message
              ? `Căutarea a eșuat temporar: ${err.message}`
              : 'Căutarea a eșuat temporar. Reîncearcă.',
        });
      }
    }
  });

  app.post('/api/torrents/add', async (req: Request, res: Response) => {
    const {
      magnet,
      metainfoBase64,
      filelistId,
      downloadDir,
      organizeByGenre,
      genres,
      coverImage,
      movieTitle,
      year,
      rating,
      imdb,
    } = req.body || {};
    const cfg = loadConfig();
    let targetDir = typeof downloadDir === 'string' && downloadDir.trim() ? downloadDir.trim() : cfg.defaultDownloadDir;

    const cleanGenres: string[] = Array.isArray(genres)
      ? Array.from(new Set(genres.map((g: unknown) => translateGenre(String(g))).filter(Boolean)))
      : [];

    if (organizeByGenre && cleanGenres.length > 0) {
      const safeGenreFolder = cleanGenres[0].replace(/[<>:"/\\|?*]+/g, '').trim();
      if (safeGenreFolder) {
        const alreadyEndsWithGenre = path.basename(targetDir).toLowerCase() === safeGenreFolder.toLowerCase();
        if (!alreadyEndsWithGenre) {
          targetDir = path.join(targetDir, safeGenreFolder);
        }
      }
    }

    const titleStr = String(movieTitle || '').trim();
    if (titleStr) {
      const safeMovieFolder = `${titleStr}${typeof year === 'number' ? ` (${year})` : ''}`
        .replace(/[<>:"/\\|?*]+/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (safeMovieFolder && path.basename(targetDir).toLowerCase() !== safeMovieFolder.toLowerCase()) {
        targetDir = path.join(targetDir, safeMovieFolder);
      }
    }

    // Create genre + movie subfolder on NAS (with 777 perms so debian-transmission can write cleanly)
    if (isInsideAllowedDirs(targetDir, cfg.mediaDirs)) {
      try {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.chmodSync(path.dirname(targetDir), 0o777);
        fs.chmodSync(targetDir, 0o777);
      } catch {
        // ignore if parent not writable
      }
    }

    // Save metadata & poster inside this movie's dedicated folder
    if (titleStr || coverImage || cleanGenres.length > 0) {
      const store = loadMetadataStore();
      const key = normalizeTitleKey(titleStr);
      if (key) {
        store[key] = {
          title: titleStr,
          year: typeof year === 'number' ? year : undefined,
          rating: typeof rating === 'number' ? rating : undefined,
          genres: cleanGenres,
          posterUrl: typeof coverImage === 'string' ? coverImage : undefined,
          imdb: typeof imdb === 'string' ? imdb : undefined,
          updatedAt: Date.now(),
        };
        saveMetadataStore(store);
      }
      if (titleStr && fs.existsSync(targetDir) && isInsideAllowedDirs(targetDir, cfg.mediaDirs)) {
        if (typeof coverImage === 'string' && coverImage) {
          void downloadPosterToFile(coverImage, path.join(targetDir, 'cover.jpg'));
        }
        try {
          fs.writeFileSync(
            path.join(targetDir, 'cinenas-meta.json'),
            JSON.stringify({ title: titleStr, year, rating, genres: cleanGenres, imdb }, null, 2),
            'utf8',
          );
        } catch {
          // ignore metadata write errors
        }
      }
    }

    const args: Record<string, unknown> = {
      'download-dir': targetDir,
    };
    if (filelistId !== undefined && filelistId !== null && filelistId !== '') {
      const safeId = Number(filelistId);
      if (!Number.isInteger(safeId) || safeId <= 0) {
        res.status(400).json({ error: 'ID FileList invalid.' });
        return;
      }
      const passkey = (cfg.filelistPasskey || '').trim();
      if (!passkey) {
        res.status(400).json({ error: 'Configurează mai întâi FileList Username și Passkey în Setări.' });
        return;
      }
      try {
        const dlParams = new URLSearchParams({
          id: String(safeId),
          passkey,
        });
        const dlRes = await fetch(`https://filelist.io/download.php?${dlParams.toString()}`, {
          headers: { 'User-Agent': 'CineNAS/1.0' },
          signal: AbortSignal.timeout(15000),
        });
        if (!dlRes.ok) {
          res.status(502).json({ error: `FileList.io a refuzat descărcarea .torrent (HTTP ${dlRes.status}).` });
          return;
        }
        const buf = Buffer.from(await dlRes.arrayBuffer());
        if (buf.length < 32 || buf.length > 5 * 1024 * 1024 || buf[0] !== 0x64) {
          res.status(502).json({
            error: 'Răspunsul FileList.io nu este un fișier .torrent valid (verifică Passkey-ul din Setări).',
          });
          return;
        }
        args.metainfo = buf.toString('base64');
      } catch {
        res.status(502).json({ error: 'Nu s-a putut descărca fișierul .torrent de pe FileList.io.' });
        return;
      }
    } else if (typeof magnet === 'string' && magnet.trim()) {
      args.filename = magnet.trim();
    } else if (typeof metainfoBase64 === 'string' && metainfoBase64.trim()) {
      args.metainfo = metainfoBase64.trim();
    } else {
      res.status(400).json({ error: 'Furnizează un link magnet sau un fișier .torrent' });
      return;
    }

    try {
      const result = await callTransmissionRpc(cfg, 'torrent-add', args);
      res.json({ ok: true, result, savedDir: targetDir });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Eroare Transmission' });
    }
  });

  app.post('/api/torrents/action', async (req: Request, res: Response) => {
    const { id, action } = req.body || {};
    const cfg = loadConfig();
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) {
      res.status(400).json({ error: 'ID torrent invalid' });
      return;
    }
    try {
      if (action === 'start') {
        await callTransmissionRpc(cfg, 'torrent-start', { ids: [numericId] });
      } else if (action === 'stop') {
        await callTransmissionRpc(cfg, 'torrent-stop', { ids: [numericId] });
      } else if (action === 'remove') {
        await callTransmissionRpc(cfg, 'torrent-remove', { ids: [numericId], 'delete-local-data': false });
      } else if (action === 'removeData') {
        await callTransmissionRpc(cfg, 'torrent-remove', { ids: [numericId], 'delete-local-data': true });
      } else {
        res.status(400).json({ error: 'Acțiune necunoscută' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Eroare Transmission' });
    }
  });

  // Video Converter (AVI / MKV / MOV -> Universal MP4)
  type ConvertRequestMode = 'auto' | 'remux' | 'transcode';
  interface InternalConversionJob {
    id: string;
    videoId: string;
    videoPath: string;
    title: string;
    sourceFilename: string;
    outputFilename?: string;
    status: 'queued' | 'probing' | 'converting' | 'done' | 'error' | 'cancelled';
    progress: number;
    requestedMode: ConvertRequestMode;
    mode?: 'remux' | 'transcode';
    videoCodec?: string;
    audioCodec?: string;
    outTimeSec?: number;
    durationSec?: number;
    etaSec?: number;
    speed?: string;
    deleteOriginal: boolean;
    cancelRequested?: boolean;
    error?: string;
    startedAt: number;
    finishedAt?: number;
  }

  let activeConvertJob: InternalConversionJob | null = null;
  let activeFfmpegChild: ChildProcess | null = null;
  let activeFfmpegKillTimer: NodeJS.Timeout | null = null;
  const convertQueue: InternalConversionJob[] = [];
  const convertHistory: InternalConversionJob[] = [];

  let ffmpegVerified = false;

  function resolveFfmpegBin(): string {
    for (const candidate of [
      '/usr/bin/ffmpeg',
      '/usr/local/bin/ffmpeg',
      '/bin/ffmpeg',
      '/usr/sbin/ffmpeg',
      '/sbin/ffmpeg',
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'ffmpeg';
  }

  function resolveFfprobeBin(): string {
    for (const candidate of [
      '/usr/bin/ffprobe',
      '/usr/local/bin/ffprobe',
      '/bin/ffprobe',
      '/usr/sbin/ffprobe',
      '/sbin/ffprobe',
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'ffprobe';
  }

  async function isFfmpegInstalled(): Promise<boolean> {
    const bin = resolveFfmpegBin();
    if (ffmpegVerified && (bin === 'ffmpeg' || fs.existsSync(bin))) {
      return true;
    }
    try {
      await execFileAsync(bin, ['-version'], { timeout: 12000 });
      ffmpegVerified = true;
      return true;
    } catch {
      return false;
    }
  }

  interface ProbeInfo {
    durationSec: number;
    videoCodec: string;
    pixFmt: string;
    audioCodec: string;
    width: number;
    height: number;
  }
  const mediaProbeCache = new Map<
    string,
    { size: number; mtimeMs: number; info: ProbeInfo }
  >();
  const MAX_PROBE_CACHE = 400;

  async function probeMediaFile(filePath: string): Promise<ProbeInfo> {
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(filePath);
      const cached = mediaProbeCache.get(filePath);
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        return cached.info;
      }
    } catch {
      return { durationSec: 0, videoCodec: '', pixFmt: '', audioCodec: '', width: 0, height: 0 };
    }
    try {
      const { stdout } = await execFileAsync(
        resolveFfprobeBin(),
        [
          '-v',
          'error',
          '-analyzeduration',
          '10000000',
          '-probesize',
          '10000000',
          '-show_entries',
          'format=duration:stream=codec_type,codec_name,pix_fmt,width,height',
          '-of',
          'json',
          filePath,
        ],
        { timeout: 15000 },
      );
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{
          codec_type?: string;
          codec_name?: string;
          pix_fmt?: string;
          width?: number;
          height?: number;
        }>;
      };
      const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
      const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
      const dur = Number(parsed.format?.duration || 0);
      const info: ProbeInfo = {
        durationSec: Number.isFinite(dur) && dur > 0 ? dur : 0,
        videoCodec: (vStream?.codec_name || '').toLowerCase(),
        pixFmt: (vStream?.pix_fmt || '').toLowerCase(),
        audioCodec: (aStream?.codec_name || '').toLowerCase(),
        width: Number(vStream?.width || 0),
        height: Number(vStream?.height || 0),
      };
      if (stat) {
        if (mediaProbeCache.size >= MAX_PROBE_CACHE) {
          const oldest = mediaProbeCache.keys().next().value;
          if (oldest) mediaProbeCache.delete(oldest);
        }
        mediaProbeCache.set(filePath, {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          info,
        });
      }
      return info;
    } catch {
      return { durationSec: 0, videoCodec: '', pixFmt: '', audioCodec: '', width: 0, height: 0 };
    }
  }

  function canCopyVideoForMp4(videoCodec: string): boolean {
    return videoCodec === 'h264' || videoCodec === 'hevc' || videoCodec === 'h265';
  }

  function canCopyAudioForMp4(audioCodec: string): boolean {
    return audioCodec === 'aac' || audioCodec === 'mp3';
  }

  function classifyConversion(
    extUpper: string,
    probe: ProbeInfo,
  ): {
    recommendedMode: 'remux' | 'transcode';
    estimatedSpeed: 'rapid' | 'lent';
    reason: string;
  } {
    const v = (probe.videoCodec || '').toUpperCase() || 'NECUNOSCUT';
    const a = (probe.audioCodec || '').toUpperCase();
    const isHevc = probe.videoCodec === 'hevc' || probe.videoCodec === 'h265';
    const isH264 = probe.videoCodec === 'h264';
    const audioCopy = canCopyAudioForMp4(probe.audioCodec);
    const is10Bit = probe.pixFmt.includes('10');

    if (isH264) {
      return {
        recommendedMode: 'remux',
        estimatedSpeed: 'rapid',
        reason: audioCopy
          ? `${extUpper} cu H.264 + ${a || 'audio'} → copiere directă MP4 (foarte rapid)`
          : `${extUpper} cu H.264 + ${a || 'audio'} → păstrează video, convertește audio în AAC`,
      };
    }
    if (isHevc) {
      return {
        recommendedMode: 'remux',
        estimatedSpeed: 'rapid',
        reason: audioCopy
          ? `${extUpper} cu HEVC${is10Bit ? ' 10-bit' : ''} + ${a || 'audio'} → remux rapid MP4 (hvc1)`
          : `${extUpper} cu HEVC${is10Bit ? ' 10-bit' : ''} + ${a || 'audio'} → păstrează video (hvc1), audio AAC`,
      };
    }
    if (!probe.videoCodec) {
      return {
        recommendedMode: 'transcode',
        estimatedSpeed: 'lent',
        reason: `${extUpper} — codec nedetectat automat, necesită conversie H.264 720p + AAC`,
      };
    }
    return {
      recommendedMode: 'transcode',
      estimatedSpeed: 'lent',
      reason: `${extUpper} cu ${v}${a ? ` + ${a}` : ''} → necesită conversie H.264 720p + AAC`,
    };
  }

  function parseFfmpegTimeStr(val: string): number | null {
    const m = val.trim().match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }

  function toPublicJob(job: InternalConversionJob | null) {
    if (!job) return null;
    return {
      id: job.id,
      videoId: job.videoId,
      title: job.title,
      sourceFilename: job.sourceFilename,
      outputFilename: job.outputFilename,
      status: job.status,
      progress: job.progress,
      mode: job.mode,
      videoCodec: job.videoCodec,
      audioCodec: job.audioCodec,
      outTimeSec: job.outTimeSec,
      durationSec: job.durationSec,
      etaSec: job.etaSec,
      speed: job.speed,
      deleteOriginal: job.deleteOriginal,
      error: job.error,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    };
  }

  function recordHistory(job: InternalConversionJob) {
    convertHistory.unshift(job);
    if (convertHistory.length > 12) {
      convertHistory.length = 12;
    }
  }

  let convertDeferTimer: ReturnType<typeof setTimeout> | null = null;

  async function processNextConversionJob(): Promise<void> {
    if (activeConvertJob || convertQueue.length === 0) return;
    // Wait if subtitle generation, subtitle mux, or git update is active to prevent 512MB NAS freeze/disconnect
    if (activeMuxRunning || activeSubGenJob || updatingFromGit) {
      if (!convertDeferTimer) {
        convertDeferTimer = setTimeout(() => {
          convertDeferTimer = null;
          void processNextConversionJob();
        }, 5000);
      }
      return;
    }
    const job = convertQueue.shift();
    if (!job) return;

    activeConvertJob = job;
    job.status = 'probing';
    job.startedAt = Date.now();

    const dir = path.dirname(job.videoPath);
    const base = path.basename(job.videoPath, path.extname(job.videoPath));
    let finalOut = path.join(dir, `${base}.mp4`);
    if (path.resolve(finalOut) === path.resolve(job.videoPath)) {
      finalOut = path.join(dir, `${base}.compat.mp4`);
    } else if (fs.existsSync(finalOut)) {
      finalOut = path.join(dir, `${base} (MP4).mp4`);
    }
    const tempOut = path.join(dir, `.converting.${Date.now()}.${base}.mp4`);
    job.outputFilename = path.basename(finalOut);

    try {
      const hasFfmpeg = await isFfmpegInstalled();
      if (!hasFfmpeg) {
        throw new Error('ffmpeg nu este instalat pe server. Pe NAS326 rulează: apt-get install -y ffmpeg');
      }
      if (!fs.existsSync(job.videoPath)) {
        throw new Error('Fișierul sursă nu mai există pe disc.');
      }

      const probe = await probeMediaFile(job.videoPath);
      job.videoCodec = probe.videoCodec || undefined;
      job.audioCodec = probe.audioCodec || undefined;
      job.durationSec = probe.durationSec > 0 ? probe.durationSec : undefined;

      const isHevc = probe.videoCodec === 'hevc' || probe.videoCodec === 'h265';
      const wantsRemux =
        job.requestedMode === 'remux' ||
        (job.requestedMode === 'auto' && canCopyVideoForMp4(probe.videoCodec));
      const canCopyVideo = wantsRemux && canCopyVideoForMp4(probe.videoCodec);
      const canCopyAudio = canCopyAudioForMp4(probe.audioCodec);

      job.mode = canCopyVideo ? 'remux' : 'transcode';
      job.status = 'converting';
      job.startedAt = Date.now();

      const probedAudioTracks = await probeAudioTracks(job.videoPath);
      const args: string[] = [
        '-y',
        '-threads',
        '1',
        '-fflags',
        '+genpts',
        '-i',
        job.videoPath,
        '-map_metadata',
        '0',
        '-map',
        '0:v:0',
        '-map',
        '0:a?',
      ];

      if (canCopyVideo) {
        args.push('-c:v', 'copy');
        if (isHevc) {
          // Ensure Apple/Safari/Chrome/Smart TV recognize HEVC inside MP4
          args.push('-tag:v', 'hvc1');
        }
      } else {
        // ARMv7-friendly fast H.264 encode capped at 720p to prevent 20-hour stalls
        args.push(
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '24',
          '-pix_fmt',
          'yuv420p',
          '-profile:v',
          'main',
          '-level',
          '3.1',
          '-vf',
          "scale='min(1280,iw)':-2",
          '-maxrate',
          '2500k',
          '-bufsize',
          '5000k',
          '-threads',
          '1',
        );
      }

      if (probedAudioTracks.tracks.length > 0) {
        // Preserve ALL audio languages (e.g. Romanian + English) inside converted MP4
        probedAudioTracks.tracks.forEach((tr, idx) => {
          if (canCopyAudioForMp4(tr.codec)) {
            args.push(`-c:a:${idx}`, 'copy');
          } else {
            args.push(`-c:a:${idx}`, 'aac', `-b:a:${idx}`, '160k', `-ac:a:${idx}`, '2');
          }
        });
      } else if (canCopyAudio) {
        args.push('-c:a', 'copy');
      } else if (probe.audioCodec) {
        args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2');
      }

      args.push(
        '-avoid_negative_ts',
        'make_zero',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        tempOut,
      );

      await new Promise<void>((resolve, reject) => {
        const lowFfmpeg = wrapLowPriority(resolveFfmpegBin(), args);
        const child = spawn(lowFfmpeg.bin, lowFfmpeg.args, { stdio: ['ignore', 'pipe', 'pipe'] });
        activeFfmpegChild = child;

        let stderrTail = '';
        let stdoutBuf = '';
        let speedNum = 0;

        const updateOutTime = (sec: number) => {
          if (!Number.isFinite(sec) || sec < 0) return;
          job.outTimeSec = Math.round(sec);
          if (probe.durationSec > 0) {
            const pct = Math.min(99, Math.max(0, Math.round((sec / probe.durationSec) * 100)));
            job.progress = pct;
            if (speedNum > 0.01) {
              const remSec = Math.max(0, probe.durationSec - sec);
              job.etaSec = Math.round(remSec / speedNum);
            }
          }
        };

        child.stdout?.on('data', (chunk: Buffer) => {
          stdoutBuf += chunk.toString('utf8');
          const lines = stdoutBuf.split('\n');
          stdoutBuf = lines.pop() || '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (line.startsWith('out_time_us=')) {
              const raw = line.slice('out_time_us='.length).trim();
              if (raw && raw !== 'N/A') {
                const us = Number(raw);
                if (Number.isFinite(us) && us >= 0) updateOutTime(us / 1_000_000);
              }
            } else if (line.startsWith('out_time_ms=')) {
              const raw = line.slice('out_time_ms='.length).trim();
              if (raw && raw !== 'N/A') {
                // Note: ffmpeg reports microseconds in out_time_ms too on most builds
                const val = Number(raw);
                if (Number.isFinite(val) && val >= 0) updateOutTime(val / 1_000_000);
              }
            } else if (line.startsWith('out_time=')) {
              const parsedSec = parseFfmpegTimeStr(line.slice('out_time='.length));
              if (parsedSec !== null) updateOutTime(parsedSec);
            } else if (line.startsWith('speed=')) {
              const spd = line.slice('speed='.length).trim();
              if (spd && spd !== 'N/A') {
                job.speed = spd;
                const parsedSpd = Number(spd.replace(/x$/i, '').trim());
                if (Number.isFinite(parsedSpd) && parsedSpd > 0) speedNum = parsedSpd;
              }
            }
          }
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1600);
        });

        child.on('error', (err) => {
          reject(err);
        });

        child.on('close', (code, signal) => {
          if (activeFfmpegKillTimer) {
            clearTimeout(activeFfmpegKillTimer);
            activeFfmpegKillTimer = null;
          }
          activeFfmpegChild = null;
          if (job.cancelRequested || signal === 'SIGTERM' || signal === 'SIGKILL') {
            reject(new Error('Conversie oprită de utilizator'));
            return;
          }
          if (code === 0 && fs.existsSync(tempOut) && fs.statSync(tempOut).size > 0) {
            resolve();
          } else {
            const tailLine = stderrTail
              .trim()
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(-2)
              .join(' · ');
            reject(new Error(tailLine || `ffmpeg a ieșit cu codul ${code}`));
          }
        });
      });

      fs.renameSync(tempOut, finalOut);
      try {
        fs.chmodSync(finalOut, 0o666);
      } catch {
        // ignore chmod errors
      }

      if (job.deleteOriginal && path.resolve(finalOut) !== path.resolve(job.videoPath)) {
        try {
          fs.unlinkSync(job.videoPath);
        } catch {
          // keep original if unlink fails
        }
      }

      // Immediately refresh library cache so the new MP4 shows up right away
      invalidateLibraryCache();

      // If matching .ro.srt / .srt exists next to source video, embed it automatically in the new MP4
      try {
        const matchedSubs = collectSubtitlesForVideo(job.videoPath);
        const preferredSub = matchedSubs.find((s) => s.lang === 'ro') || matchedSubs[0];
        if (preferredSub) {
          const subAbs = decodeId(preferredSub.id);
          if (subAbs) enqueueSubtitleMux(finalOut, subAbs, preferredSub.lang);
        }
      } catch {
        // non-fatal
      }

      job.progress = 100;
      job.etaSec = 0;
      job.status = 'done';
      job.finishedAt = Date.now();
      recordHistory(job);
    } catch (err) {
      try {
        if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
      } catch {
        // ignore temp cleanup failure
      }
      if (job.cancelRequested) {
        job.status = 'cancelled';
      } else {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : 'Eroare la conversie';
      }
      job.finishedAt = Date.now();
      recordHistory(job);
    } finally {
      if (activeFfmpegKillTimer) {
        clearTimeout(activeFfmpegKillTimer);
        activeFfmpegKillTimer = null;
      }
      activeFfmpegChild = null;
      activeConvertJob = null;
      if (convertQueue.length > 0) {
        // Brief cooldown so HDD/kernel cache & web UI stay responsive between jobs
        if (!convertDeferTimer) {
          convertDeferTimer = setTimeout(() => {
            convertDeferTimer = null;
            void processNextConversionJob();
          }, 8000);
        }
      } else if (muxQueue.length > 0 && !activeMuxRunning) {
        if (!muxDeferTimer) {
          muxDeferTimer = setTimeout(() => {
            muxDeferTimer = null;
            void processNextMuxJob();
          }, 8000);
        }
      }
    }
  }

  // Serial background queue to automatically soft-mux subtitles inside MP4/MKV files (-c:v copy -c:a copy)
  interface MuxJob {
    videoPath: string;
    subPath: string;
    lang: string;
  }
  const muxQueue: MuxJob[] = [];
  let activeMuxRunning = false;
  let muxDeferTimer: ReturnType<typeof setTimeout> | null = null;

  async function processNextMuxJob(): Promise<void> {
    if (activeMuxRunning || muxQueue.length === 0) return;
    // Never run two ffmpeg/heavy processes concurrently on 512MB RAM NAS (prevents OOM freeze/crash)
    if (activeConvertJob || activeSubGenJob || updatingFromGit) {
      if (!muxDeferTimer) {
        muxDeferTimer = setTimeout(() => {
          muxDeferTimer = null;
          void processNextMuxJob();
        }, 5000);
      }
      return;
    }
    const job = muxQueue.shift();
    if (!job) return;
    activeMuxRunning = true;

    const ext = path.extname(job.videoPath).toLowerCase();
    const supported = ext === '.mp4' || ext === '.m4v' || ext === '.mov' || ext === '.mkv';
    if (!supported || !fs.existsSync(job.videoPath) || !fs.existsSync(job.subPath)) {
      activeMuxRunning = false;
      void processNextMuxJob();
      return;
    }

    let tmpSrt = '';
    let tmpVideo = '';
    try {
      const hasFfmpeg = await isFfmpegInstalled();
      if (!hasFfmpeg) return;

      const subRaw = decodeSubtitleBuffer(fs.readFileSync(job.subPath));
      const cleanSrt = normalizeSrtContent(subRaw, job.lang === 'ro');
      if (parseSubtitleToCues(cleanSrt, 0, job.lang === 'ro').length < 1) return;

      const dir = path.dirname(job.videoPath);
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      tmpSrt = path.join(dir, `.cinenas.muxsub.${stamp}.srt`);
      tmpVideo = path.join(dir, `.cinenas.muxvid.${stamp}${ext}`);
      fs.writeFileSync(tmpSrt, cleanSrt, 'utf8');

      const origSize = fs.statSync(job.videoPath).size;
      const isoLang = job.lang === 'en' ? 'eng' : 'rum';
      const titleLabel = job.lang === 'en' ? 'English' : 'Română';
      const subCodec = ext === '.mkv' ? 'srt' : 'mov_text';

      const args = [
        '-y',
        '-i',
        job.videoPath,
        '-sub_charenc',
        'UTF-8',
        '-i',
        tmpSrt,
        '-map_metadata',
        '0',
        '-map',
        '0:v',
        '-map',
        '0:a?',
        '-map',
        '1:0',
        '-c:v',
        'copy',
        '-c:a',
        'copy',
        '-c:s',
        subCodec,
        '-metadata:s:s:0',
        `language=${isoLang}`,
        '-metadata:s:s:0',
        `title=${titleLabel}`,
        '-disposition:s:0',
        'default',
        ...(ext === '.mp4' || ext === '.m4v' || ext === '.mov' ? ['-movflags', '+faststart'] : []),
        tmpVideo,
      ];

      const lowMux = wrapLowPriority(resolveFfmpegBin(), args);
      await execFileAsync(lowMux.bin, lowMux.args, { timeout: 360_000 });
      if (fs.existsSync(tmpVideo)) {
        const outSize = fs.statSync(tmpVideo).size;
        if (outSize >= Math.floor(origSize * 0.85)) {
          fs.renameSync(tmpVideo, job.videoPath);
          try {
            fs.chmodSync(job.videoPath, 0o666);
          } catch {
            // ignore chmod failure
          }
        }
      }
    } catch {
      // Non-fatal: .ro.srt sidecar remains saved safely on NAS
    } finally {
      try {
        if (tmpSrt && fs.existsSync(tmpSrt)) fs.unlinkSync(tmpSrt);
        if (tmpVideo && fs.existsSync(tmpVideo)) fs.unlinkSync(tmpVideo);
      } catch {
        // ignore cleanup error
      }
      activeMuxRunning = false;
      if (muxQueue.length > 0) {
        void processNextMuxJob();
      }
    }
  }

  function enqueueSubtitleMux(videoPath: string, subPath: string, lang: string): void {
    const ext = path.extname(videoPath).toLowerCase();
    if (ext !== '.mp4' && ext !== '.m4v' && ext !== '.mov' && ext !== '.mkv') return;
    const resolvedVideo = path.resolve(videoPath);
    // Replace any pending mux task for the same video so latest subtitle wins
    for (let i = muxQueue.length - 1; i >= 0; i--) {
      if (path.resolve(muxQueue[i].videoPath) === resolvedVideo) {
        muxQueue.splice(i, 1);
      }
    }
    muxQueue.push({ videoPath: resolvedVideo, subPath: path.resolve(subPath), lang });
    void processNextMuxJob();
  }

  app.get('/api/convert/status', async (_req: Request, res: Response) => {
    const ffmpegAvailable = await isFfmpegInstalled();
    res.json({
      ffmpegAvailable,
      activeJob: toPublicJob(activeConvertJob),
      queue: convertQueue.map((j) => toPublicJob(j)),
      history: convertHistory.map((j) => toPublicJob(j)),
    });
  });

  app.get('/api/convert/candidates', async (req: Request, res: Response) => {
    const cfg = loadConfig();
    const includeConverted = req.query.includeConverted === '1';
    const ffmpegAvailable = await isFfmpegInstalled();
    const { items } = scanLibrary(cfg.mediaDirs);

    const mp4Set = new Set(
      items
        .filter((i) => i.ext.toUpperCase() === 'MP4')
        .map((i) => `${i.folder}/${i.filename.replace(/\.[^.]+$/, '').toLowerCase()}`),
    );

    const eligible = items.filter((item) => {
      const extUp = item.ext.toUpperCase();
      if (extUp === 'MP4' || extUp === 'WEBM') return false;
      const baseKey = `${item.folder}/${item.filename.replace(/\.[^.]+$/, '').toLowerCase()}`;
      if (!includeConverted && mp4Set.has(baseKey)) return false;
      return true;
    });

    // Probe in small batches of 2 so spinning HDD and 512MB RAM stay responsive
    const candidates: Array<Record<string, unknown>> = [];
    for (let i = 0; i < eligible.length; i += 2) {
      const slice = eligible.slice(i, i + 2);
      const probed = await Promise.all(
        slice.map(async (item) => {
          const absPath = decodeId(item.id);
          const valid = absPath && isInsideAllowedDirs(absPath, cfg.mediaDirs) && fs.existsSync(absPath);
          const probe = valid && ffmpegAvailable
            ? await probeMediaFile(absPath)
            : { durationSec: 0, videoCodec: '', pixFmt: '', audioCodec: '', width: 0, height: 0 };
          const cls = classifyConversion(item.ext.toUpperCase(), probe);
          const baseKey = `${item.folder}/${item.filename.replace(/\.[^.]+$/, '').toLowerCase()}`;
          return {
            id: item.id,
            title: item.title,
            filename: item.filename,
            folder: item.folder,
            ext: item.ext.toUpperCase(),
            size: item.size,
            durationSec: probe.durationSec,
            videoCodec: probe.videoCodec || '',
            audioCodec: probe.audioCodec || '',
            width: probe.width,
            height: probe.height,
            pixFmt: probe.pixFmt || '',
            recommendedMode: cls.recommendedMode,
            reason: cls.reason,
            estimatedSpeed: cls.estimatedSpeed,
            hasMp4Sibling: mp4Set.has(baseKey),
            isQueued: Boolean(absPath && convertQueue.some((j) => j.videoPath === absPath)),
            isActive: Boolean(absPath && activeConvertJob?.videoPath === absPath),
          };
        }),
      );
      candidates.push(...probed);
    }

    // Show fast remux items first, then transcode, alphabetical within group
    candidates.sort((a, b) => {
      const aFast = a.recommendedMode === 'remux' ? 0 : 1;
      const bFast = b.recommendedMode === 'remux' ? 0 : 1;
      if (aFast !== bFast) return aFast - bFast;
      return String(a.title).localeCompare(String(b.title), 'ro');
    });

    res.json({ ffmpegAvailable, candidates });
  });

  app.post('/api/convert/start', async (req: Request, res: Response) => {
    const {
      videoId,
      videoIds,
      onlyAvi = false,
      mode = 'auto',
      deleteOriginal = false,
    } = req.body || {};
    const cfg = loadConfig();

    const ffmpegAvailable = await isFfmpegInstalled();
    if (!ffmpegAvailable) {
      res.status(400).json({
        error: 'ffmpeg nu este instalat pe NAS. Rulează pe SSH: apt-get install -y ffmpeg',
      });
      return;
    }

    const requestedMode: ConvertRequestMode =
      mode === 'remux' || mode === 'transcode' ? mode : 'auto';

    const enqueuePath = (itemId: string, absPath: string, title: string): boolean => {
      if (activeConvertJob?.videoPath === absPath) return false;
      if (convertQueue.some((j) => j.videoPath === absPath)) return false;
      convertQueue.push({
        id: `cvt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        videoId: itemId,
        videoPath: absPath,
        title,
        sourceFilename: path.basename(absPath),
        status: 'queued',
        progress: 0,
        requestedMode,
        deleteOriginal: Boolean(deleteOriginal),
        startedAt: Date.now(),
      });
      return true;
    };

    let queuedCount = 0;
    if (Array.isArray(videoIds) && videoIds.length > 0) {
      const uniqueIds = Array.from(new Set(videoIds.map((id: unknown) => String(id || '')).filter(Boolean)));
      for (const idStr of uniqueIds) {
        const absPath = decodeId(idStr);
        if (!absPath || !isInsideAllowedDirs(absPath, cfg.mediaDirs) || !fs.existsSync(absPath)) {
          continue;
        }
        const ext = path.extname(absPath).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        if (enqueuePath(idStr, absPath, cleanMovieTitle(path.basename(absPath)))) {
          queuedCount++;
        }
      }
      if (queuedCount === 0) {
        res.status(400).json({ error: 'Fișierele selectate sunt deja în coadă sau indisponibile.' });
        return;
      }
    } else if (onlyAvi) {
      const { items } = scanLibrary(cfg.mediaDirs);
      for (const item of items) {
        if (item.ext.toUpperCase() !== 'AVI') continue;
        const absPath = decodeId(item.id);
        if (!absPath || !isInsideAllowedDirs(absPath, cfg.mediaDirs) || !fs.existsSync(absPath)) {
          continue;
        }
        const siblingMp4 = path.join(
          path.dirname(absPath),
          `${path.basename(absPath, path.extname(absPath))}.mp4`,
        );
        if (fs.existsSync(siblingMp4)) continue;
        if (enqueuePath(item.id, absPath, item.title)) {
          queuedCount++;
        }
      }
      if (queuedCount === 0) {
        res.status(400).json({ error: 'Nu există fișiere .avi noi fără variantă MP4.' });
        return;
      }
    } else {
      const idStr = String(videoId || '');
      const absPath = decodeId(idStr);
      if (!absPath || !isInsideAllowedDirs(absPath, cfg.mediaDirs) || !fs.existsSync(absPath)) {
        res.status(400).json({ error: 'Fișier video invalid sau inexistent pe NAS.' });
        return;
      }
      const ext = path.extname(absPath).toLowerCase();
      if (!VIDEO_EXTS.has(ext)) {
        res.status(400).json({ error: 'Fișierul selectat nu este un format video acceptat.' });
        return;
      }
      const added = enqueuePath(idStr, absPath, cleanMovieTitle(path.basename(absPath)));
      queuedCount = added ? 1 : 0;
    }

    void processNextConversionJob();
    res.json({
      ok: true,
      queuedCount,
      activeJob: toPublicJob(activeConvertJob),
      queue: convertQueue.map((j) => toPublicJob(j)),
    });
  });

  app.post('/api/convert/cancel', (req: Request, res: Response) => {
    const jobId = String(req.body?.jobId || '');
    if (!jobId) {
      res.status(400).json({ error: 'ID conversie lipsă' });
      return;
    }
    const qIdx = convertQueue.findIndex((j) => j.id === jobId);
    if (qIdx >= 0) {
      convertQueue.splice(qIdx, 1);
      res.json({ ok: true });
      return;
    }
    if (activeConvertJob && activeConvertJob.id === jobId) {
      activeConvertJob.cancelRequested = true;
      activeConvertJob.status = 'cancelled';
      const targetChild = activeFfmpegChild;
      try {
        targetChild?.kill('SIGTERM');
      } catch {
        // ignore kill failure
      }
      if (targetChild) {
        if (activeFfmpegKillTimer) clearTimeout(activeFfmpegKillTimer);
        activeFfmpegKillTimer = setTimeout(() => {
          try {
            if (activeFfmpegChild === targetChild && targetChild.exitCode === null) {
              targetChild.kill('SIGKILL');
            }
          } catch {
            // ignore force kill failure
          }
        }, 3000);
      }
      res.json({ ok: true });
      return;
    }
    res.status(404).json({ error: 'Conversia nu mai este activă' });
  });

  // Real-time AI Audio-to-Subtitle Generator
  interface InternalSubtitleGenJob {
    id: string;
    videoId: string;
    videoPath: string;
    title: string;
    lang: 'ro' | 'en';
    startAtSec: number;
    outputFilename: string;
    outputSubId: string;
    outputPath: string;
    status: 'queued' | 'probing' | 'generating' | 'done' | 'error' | 'cancelled';
    stage?: string;
    progress: number;
    chunksDone: number;
    totalChunks: number;
    cuesCount: number;
    latestCues: GeneratedCue[];
    error?: string;
    cancelRequested?: boolean;
    startedAt: number;
    finishedAt?: number;
  }

  let activeSubGenJob: InternalSubtitleGenJob | null = null;
  getActiveHeavyTaskReason = () => {
    if (activeConvertJob) {
      return `Conversia video (${activeConvertJob.title}) este în curs.`;
    }
    if (activeMuxRunning) {
      return 'Integrarea subtitrării în fișierul video este în curs.';
    }
    if (activeSubGenJob) {
      return `Generarea subtitrării (${activeSubGenJob.title}) este în curs.`;
    }
    return null;
  };
  let activeSubGenChild: ChildProcess | null = null;
  const subGenQueue: InternalSubtitleGenJob[] = [];
  const subGenHistory: InternalSubtitleGenJob[] = [];

  function toPublicSubGenJob(job: InternalSubtitleGenJob | null) {
    if (!job) return null;
    return {
      id: job.id,
      videoId: job.videoId,
      title: job.title,
      lang: job.lang,
      outputFilename: job.outputFilename,
      outputSubId: job.outputSubId,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
      chunksDone: job.chunksDone,
      totalChunks: job.totalChunks,
      cuesCount: job.cuesCount,
      latestCues: job.latestCues,
      error: job.error,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    };
  }

  function recordSubGenHistory(job: InternalSubtitleGenJob) {
    subGenHistory.unshift(job);
    if (subGenHistory.length > 12) {
      subGenHistory.length = 12;
    }
  }

  function resolveWhisperLocal(): { bin: string; model: string } | null {
    const binCandidates = [
      '/usr/local/bin/whisper-cli',
      '/usr/bin/whisper-cli',
      '/opt/whisper.cpp/build/bin/whisper-cli',
      '/opt/whisper.cpp/main',
    ];
    const bin = binCandidates.find((p) => fs.existsSync(p));
    if (!bin) return null;

    const modelDirs = ['/opt/whisper.cpp/models', '/opt/cinenas/models'];
    const preferredModels = [
      'ggml-base-q5_1.bin',
      'ggml-base.bin',
      'ggml-tiny-q5_1.bin',
      'ggml-tiny.bin',
      'ggml-tiny.en-q5_1.bin',
      'ggml-tiny.en.bin',
    ];
    for (const dir of modelDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const name of preferredModels) {
        const candidate = path.join(dir, name);
        if (fs.existsSync(candidate) && fs.statSync(candidate).size > 1_000_000) {
          return { bin, model: candidate };
        }
      }
      try {
        const entries = fs.readdirSync(dir);
        const anyBin = entries.find(
          (f) => f.startsWith('ggml-') && f.endsWith('.bin') && !f.includes('for-tests'),
        );
        if (anyBin) {
          const candidate = path.join(dir, anyBin);
          if (fs.statSync(candidate).size > 1_000_000) {
            return { bin, model: candidate };
          }
        }
      } catch {
        // ignore unreadable model dir
      }
    }
    return null;
  }

  function extractAudioChunkMp3(
    videoPath: string,
    offsetSec: number,
    durationSec: number,
    outMp3Path: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const args = [
        '-y',
        '-ss',
        offsetSec.toFixed(2),
        '-i',
        videoPath,
        '-t',
        durationSec.toFixed(2),
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '32k',
        '-f',
        'mp3',
        outMp3Path,
      ];
      const lowMp3 = wrapLowPriority(resolveFfmpegBin(), ['-threads', '1', ...args]);
      const child = spawn(lowMp3.bin, lowMp3.args, { stdio: ['ignore', 'ignore', 'pipe'] });
      activeSubGenChild = child;
      let stderrTail = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });
      child.on('error', (err) => reject(err));
      child.on('close', (code, signal) => {
        activeSubGenChild = null;
        if (signal === 'SIGTERM') {
          reject(new Error('Generare subtitrare oprită de utilizator'));
          return;
        }
        if (code === 0 && fs.existsSync(outMp3Path) && fs.statSync(outMp3Path).size > 0) {
          resolve();
        } else {
          reject(new Error(stderrTail.trim().split('\n').pop() || `ffmpeg audio extract cod ${code}`));
        }
      });
    });
  }

  function extractAudioChunkWav(
    videoPath: string,
    offsetSec: number,
    durationSec: number,
    outWavPath: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const args = [
        '-y',
        '-ss',
        offsetSec.toFixed(2),
        '-i',
        videoPath,
        '-t',
        durationSec.toFixed(2),
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        '-f',
        'wav',
        outWavPath,
      ];
      const lowWav = wrapLowPriority(resolveFfmpegBin(), ['-threads', '1', ...args]);
      const child = spawn(lowWav.bin, lowWav.args, { stdio: ['ignore', 'ignore', 'pipe'] });
      activeSubGenChild = child;
      let stderrTail = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });
      child.on('error', (err) => reject(err));
      child.on('close', (code, signal) => {
        activeSubGenChild = null;
        if (signal === 'SIGTERM') {
          reject(new Error('Generare subtitrare oprită de utilizator'));
          return;
        }
        if (code === 0 && fs.existsSync(outWavPath) && fs.statSync(outWavPath).size > 0) {
          resolve();
        } else {
          reject(new Error(stderrTail.trim().split('\n').pop() || `ffmpeg wav extract cod ${code}`));
        }
      });
    });
  }

  async function translateTextFree(text: string, targetLang: 'ro' | 'en'): Promise<string> {
    const clean = text.trim();
    if (!clean) return '';
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(clean)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return clean;
      const json = (await res.json()) as unknown[];
      const parts = Array.isArray(json[0]) ? (json[0] as unknown[]) : [];
      const translated = parts
        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
        .join('')
        .trim();
      if (!translated) return clean;
      return targetLang === 'ro' ? normalizeRomanianCedillas(translated) : translated;
    } catch {
      return clean;
    }
  }

  function parseWhisperTimestampSec(raw: string | undefined): number | null {
    if (!raw) return null;
    const m = raw.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/);
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
  }

  async function transcribeAudioChunkWithWhisper(
    wavPath: string,
    clipDurationSec: number,
    offsetSec: number,
    targetLang: 'ro' | 'en',
    whisperBin: string,
    modelPath: string,
    sourceLangHint?: string,
    onProgress?: (pct: number) => void,
    onStage?: (stageText: string) => void,
  ): Promise<{ cues: GeneratedCue[]; detectedLang?: string }> {
    const jsonPath = `${wavPath}.json`;
    const whisperDir = path.dirname(whisperBin);
    const buildDir = path.resolve(whisperDir, '..');
    const extraLibDirs = [
      whisperDir,
      path.join(buildDir, 'src'),
      path.join(buildDir, 'ggml', 'src'),
    ].filter((d) => fs.existsSync(d));
    const ldLibraryPath = [...extraLibDirs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    const langArg = sourceLangHint && /^[a-z]{2}$/i.test(sourceLangHint) ? sourceLangHint : 'auto';

    try {
      await new Promise<void>((resolve, reject) => {
        const args = [
          '-m',
          modelPath,
          '-f',
          wavPath,
          '-l',
          langArg,
          '-t',
          '1',
          '-bs',
          '1',
          '-bo',
          '1',
          '-pp',
          '-oj',
          '-of',
          wavPath,
        ];
        const lowWhisper = wrapLowPriority(whisperBin, args);
        const child = spawn(lowWhisper.bin, lowWhisper.args, {
          stdio: ['ignore', 'ignore', 'pipe'],
          env: {
            ...process.env,
            ...(ldLibraryPath ? { LD_LIBRARY_PATH: ldLibraryPath } : {}),
          },
        });
        activeSubGenChild = child;
        let stderrTail = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderrTail = (stderrTail + text).slice(-1000);
          const mProg = text.match(/progress\s*=\s*(\d{1,3})%/i);
          if (mProg && onProgress) {
            onProgress(Math.min(99, Math.max(0, Number(mProg[1]))));
          }
        });
        child.on('error', (err) => reject(err));
        child.on('close', (code, signal) => {
          activeSubGenChild = null;
          if (signal === 'SIGTERM') {
            reject(new Error('Generare subtitrare oprită de utilizator'));
            return;
          }
          if (code === 0 && fs.existsSync(jsonPath)) {
            resolve();
          } else {
            reject(
              new Error(
                stderrTail.trim().split('\n').pop() || `whisper-cli a ieșit cu codul ${code}`,
              ),
            );
          }
        });
      });

      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
        result?: { language?: string };
        transcription?: Array<{
          offsets?: { from?: number; to?: number };
          timestamps?: { from?: string; to?: string };
          text?: string;
        }>;
      };

      const detectedLang = (parsed.result?.language || '').toLowerCase().trim();
      const rawSegments = Array.isArray(parsed.transcription) ? parsed.transcription : [];
      const validRows: Array<{ start: number; end: number; text: string }> = [];

      for (const seg of rawSegments) {
        const text = String(seg.text || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!text) continue;
        if (/^(\[.*\]|\(.*\)|♪+|thanks for watching\.?|subtitles by.*)$/i.test(text)) {
          continue;
        }
        const fromMs = seg.offsets?.from;
        const toMs = seg.offsets?.to;
        const rawStart =
          typeof fromMs === 'number'
            ? fromMs / 1000
            : (parseWhisperTimestampSec(seg.timestamps?.from) ?? 0);
        const relStart = Math.max(0, Math.min(clipDurationSec - 0.2, rawStart));
        const rawEnd =
          typeof toMs === 'number'
            ? toMs / 1000
            : (parseWhisperTimestampSec(seg.timestamps?.to) ?? relStart + 2);
        const relEnd = Math.max(relStart + 0.5, Math.min(clipDurationSec, rawEnd));
        if (!Number.isFinite(relStart) || !Number.isFinite(relEnd)) continue;
        validRows.push({ start: offsetSec + relStart, end: offsetSec + relEnd, text });
      }

      const isSameLang =
        detectedLang === targetLang ||
        (targetLang === 'ro' && detectedLang.startsWith('rom')) ||
        (targetLang === 'en' && detectedLang.startsWith('eng'));
      const needsTranslate = validRows.length > 0 && (!detectedLang || !isSameLang);

      if (!needsTranslate) {
        return {
          detectedLang: detectedLang || undefined,
          cues: validRows.map((r) => ({
            startSec: r.start,
            endSec: r.end,
            text: targetLang === 'ro' ? normalizeRomanianCedillas(r.text) : r.text,
          })),
        };
      }

      onStage?.('Traducere replici în română...');
      const translatedCues: GeneratedCue[] = [];
      for (let i = 0; i < validRows.length; i += 4) {
        const batch = validRows.slice(i, i + 4);
        const texts = await Promise.all(
          batch.map((row) => translateTextFree(row.text, targetLang)),
        );
        batch.forEach((row, idx) => {
          translatedCues.push({
            startSec: row.start,
            endSec: row.end,
            text: texts[idx] || row.text,
          });
        });
      }
      return {
        detectedLang: detectedLang || undefined,
        cues: translatedCues,
      };
    } finally {
      try {
        if (fs.existsSync(jsonPath)) fs.unlinkSync(jsonPath);
      } catch {
        // ignore json cleanup
      }
    }
  }

  async function processNextSubGenJob(): Promise<void> {
    if (activeSubGenJob || subGenQueue.length === 0) return;
    const job = subGenQueue.shift();
    if (!job) return;

    activeSubGenJob = job;
    job.status = 'probing';
    job.stage = 'Analizare fișier video...';
    job.startedAt = Date.now();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const whisperLocal = hasGemini ? null : resolveWhisperLocal();
    const tempChunkPath = path.join(
      path.dirname(job.videoPath),
      hasGemini ? `.subgen.${Date.now()}.mp3` : `.subgen.${Date.now()}.wav`,
    );

    try {
      if (!hasGemini && !whisperLocal) {
        throw new Error('Instalează motorul local whisper.cpp pe NAS din tab-ul Subtitrări.');
      }
      const hasFfmpeg = await isFfmpegInstalled();
      if (!hasFfmpeg) {
        throw new Error('ffmpeg nu este instalat pe NAS. Rulează pe SSH: apt-get install -y ffmpeg');
      }
      if (!fs.existsSync(job.videoPath)) {
        throw new Error('Fișierul video nu mai există pe disc.');
      }

      const probe = await probeMediaFile(job.videoPath);
      if (!probe.durationSec || probe.durationSec <= 0) {
        throw new Error('Nu am putut determina durata fișierului video.');
      }

      const CHUNK_SEC = hasGemini ? 120 : 20;
      const totalChunks = Math.max(1, Math.ceil(probe.durationSec / CHUNK_SEC));
      job.totalChunks = totalChunks;
      job.status = 'generating';

      const startChunk = Math.max(
        0,
        Math.min(totalChunks - 1, Math.floor((job.startAtSec || 0) / CHUNK_SEC)),
      );
      const chunkOrder: number[] = [];
      for (let i = startChunk; i < totalChunks; i++) chunkOrder.push(i);
      for (let i = 0; i < startChunk; i++) chunkOrder.push(i);

      const allCues: GeneratedCue[] = [];
      let detectedSourceLang: string | undefined;

      for (const chunkIdx of chunkOrder) {
        if (job.cancelRequested) {
          throw new Error('Generare subtitrare oprită de utilizator');
        }
        const offsetSec = chunkIdx * CHUNK_SEC;
        const remainingSec = Math.max(1, probe.durationSec - offsetSec);
        const clipSec = Math.min(CHUNK_SEC, remainingSec);
        const chunkNo = job.chunksDone + 1;

        let chunkCues: GeneratedCue[] = [];
        if (hasGemini) {
          job.stage = `Extragere sunet calup ${chunkNo}/${totalChunks}...`;
          await extractAudioChunkMp3(job.videoPath, offsetSec, clipSec, tempChunkPath);
          if (job.cancelRequested) {
            throw new Error('Generare subtitrare oprită de utilizator');
          }
          job.stage = `Transcriere AI calup ${chunkNo}/${totalChunks}...`;
          const mp3Buf = fs.readFileSync(tempChunkPath);
          chunkCues = await transcribeAudioChunkWithGemini(
            mp3Buf.toString('base64'),
            'audio/mp3',
            clipSec,
            offsetSec,
            job.lang,
          );
        } else if (whisperLocal) {
          job.stage = `Extragere sunet calup ${chunkNo}/${totalChunks}...`;
          await extractAudioChunkWav(job.videoPath, offsetSec, clipSec, tempChunkPath);
          if (job.cancelRequested) {
            throw new Error('Generare subtitrare oprită de utilizator');
          }
          job.stage = `Transcriere Whisper calup ${chunkNo}/${totalChunks}...`;
          const res = await transcribeAudioChunkWithWhisper(
            tempChunkPath,
            clipSec,
            offsetSec,
            job.lang,
            whisperLocal.bin,
            whisperLocal.model,
            detectedSourceLang,
            (subPct) => {
              job.stage = `Transcriere Whisper calup ${chunkNo}/${totalChunks} (${subPct}%)`;
              const interp = ((job.chunksDone + subPct / 100) / totalChunks) * 100;
              job.progress = Math.min(99, Math.max(job.progress, Math.round(interp)));
            },
            (txt) => {
              job.stage = txt;
            },
          );
          chunkCues = res.cues;
          if (!detectedSourceLang && res.detectedLang && /^[a-z]{2}$/i.test(res.detectedLang)) {
            detectedSourceLang = res.detectedLang;
          }
        }

        if (chunkCues.length > 0) {
          allCues.push(...chunkCues);
          job.cuesCount = allCues.length;
          job.latestCues = chunkCues.slice(-4);
          const srtContent = cuesToSrt(allCues);
          fs.writeFileSync(job.outputPath, srtContent, 'utf8');
          try {
            fs.chmodSync(job.outputPath, 0o666);
          } catch {
            // ignore chmod errors
          }
        }

        job.chunksDone++;
        job.progress = Math.min(99, Math.round((job.chunksDone / totalChunks) * 100));
      }

      if (!fs.existsSync(job.outputPath)) {
        fs.writeFileSync(job.outputPath, cuesToSrt(allCues), 'utf8');
      }
      if (allCues.length > 0) {
        enqueueSubtitleMux(job.videoPath, job.outputPath, job.lang);
      }
      job.progress = 100;
      job.status = 'done';
      job.stage = 'Finalizat';
      job.finishedAt = Date.now();
      recordSubGenHistory(job);
    } catch (err) {
      if (job.cancelRequested) {
        job.status = 'cancelled';
      } else {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : 'Eroare la generarea subtitrării din sunet';
      }
      job.finishedAt = Date.now();
      recordSubGenHistory(job);
    } finally {
      try {
        if (fs.existsSync(tempChunkPath)) fs.unlinkSync(tempChunkPath);
      } catch {
        // ignore temp cleanup
      }
      activeSubGenChild = null;
      activeSubGenJob = null;
      if (subGenQueue.length > 0) {
        void processNextSubGenJob();
      }
    }
  }

  app.get('/api/subtitle/generate/status', async (_req: Request, res: Response) => {
    const ffmpegAvailable = await isFfmpegInstalled();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const whisperLocal = resolveWhisperLocal();
    res.json({
      aiConfigured: Boolean(hasGemini || whisperLocal),
      whisperAvailable: Boolean(whisperLocal),
      engine: hasGemini ? 'gemini' : whisperLocal ? 'whisper-local' : 'none',
      ffmpegAvailable,
      activeJob: toPublicSubGenJob(activeSubGenJob),
      queue: subGenQueue.map((j) => toPublicSubGenJob(j)),
      history: subGenHistory.map((j) => toPublicSubGenJob(j)),
    });
  });

  app.post('/api/subtitle/generate/start', async (req: Request, res: Response) => {
    const { videoId, lang = 'ro', startAtSec = 0 } = req.body || {};
    const cfg = loadConfig();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const whisperLocal = resolveWhisperLocal();

    if (!hasGemini && !whisperLocal) {
      res.status(400).json({
        error: 'Motorul local whisper.cpp nu este instalat încă pe NAS. Copiază comanda de instalare din tab-ul Subtitrări.',
      });
      return;
    }

    const ffmpegAvailable = await isFfmpegInstalled();
    if (!ffmpegAvailable) {
      res.status(400).json({
        error: 'ffmpeg nu este instalat pe NAS. Rulează pe SSH: apt-get install -y ffmpeg',
      });
      return;
    }

    const idStr = String(videoId || '');
    const absPath = decodeId(idStr);
    if (!absPath || !isInsideAllowedDirs(absPath, cfg.mediaDirs) || !fs.existsSync(absPath)) {
      res.status(400).json({ error: 'Fișier video invalid sau inexistent pe NAS.' });
      return;
    }

    if (activeSubGenJob?.videoPath === absPath || subGenQueue.some((j) => j.videoPath === absPath)) {
      res.json({
        ok: true,
        alreadyQueued: true,
        activeJob: toPublicSubGenJob(activeSubGenJob),
        queue: subGenQueue.map((j) => toPublicSubGenJob(j)),
      });
      return;
    }

    const cleanLang: 'ro' | 'en' = lang === 'en' ? 'en' : 'ro';
    const dir = path.dirname(absPath);
    const base = path.basename(absPath, path.extname(absPath));
    const standardPath = path.join(dir, `${base}.${cleanLang}.srt`);
    const outputPath = fs.existsSync(standardPath)
      ? path.join(dir, `${base}.ai.${cleanLang}.srt`)
      : standardPath;

    const job: InternalSubtitleGenJob = {
      id: `subgen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      videoId: idStr,
      videoPath: absPath,
      title: cleanMovieTitle(path.basename(absPath)),
      lang: cleanLang,
      startAtSec: Math.max(0, Number(startAtSec) || 0),
      outputFilename: path.basename(outputPath),
      outputSubId: encodeId(outputPath),
      outputPath,
      status: 'queued',
      progress: 0,
      chunksDone: 0,
      totalChunks: 0,
      cuesCount: 0,
      latestCues: [],
      startedAt: Date.now(),
    };

    subGenQueue.push(job);
    void processNextSubGenJob();

    res.json({
      ok: true,
      job: toPublicSubGenJob(job),
      activeJob: toPublicSubGenJob(activeSubGenJob),
      queue: subGenQueue.map((j) => toPublicSubGenJob(j)),
    });
  });

  app.post('/api/subtitle/generate/cancel', (req: Request, res: Response) => {
    const jobId = String(req.body?.jobId || '');
    if (!jobId) {
      res.status(400).json({ error: 'ID generare lipsă' });
      return;
    }
    const qIdx = subGenQueue.findIndex((j) => j.id === jobId);
    if (qIdx >= 0) {
      subGenQueue.splice(qIdx, 1);
      res.json({ ok: true });
      return;
    }
    if (activeSubGenJob && activeSubGenJob.id === jobId) {
      activeSubGenJob.cancelRequested = true;
      activeSubGenJob.status = 'cancelled';
      try {
        activeSubGenChild?.kill('SIGTERM');
      } catch {
        // ignore kill error
      }
      res.json({ ok: true });
      return;
    }
    res.status(404).json({ error: 'Procesul de generare nu mai este activ' });
  });

  app.post('/api/subtitle/generate-chunk', async (req: Request, res: Response) => {
    const { audioBase64, mimeType = 'audio/webm', chunkDurationSec = 12, offsetSec = 0, lang = 'ro' } = req.body || {};
    if (!audioBase64 || typeof audioBase64 !== 'string') {
      res.status(400).json({ error: 'Lipsește segmentul audio' });
      return;
    }
    try {
      const cleanLang: 'ro' | 'en' = lang === 'en' ? 'en' : 'ro';
      const cues = await transcribeAudioChunkWithGemini(
        audioBase64,
        String(mimeType || 'audio/webm'),
        Math.max(1, Number(chunkDurationSec) || 12),
        Math.max(0, Number(offsetSec) || 0),
        cleanLang,
      );
      res.json({ ok: true, cues });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Eroare la transcrierea segmentului audio',
      });
    }
  });

  function cleanupEmptyMovieOrSeriesDir(startDir: string, cfg: ServerConfig): void {
    const hasAnyVideoRemaining = (targetDir: string, depth = 0): boolean => {
      if (depth > 3) return true;
      const entries = fs.readdirSync(targetDir, { withFileTypes: true });
      for (const e of entries) {
        if (e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase())) return true;
        if (e.isDirectory() && hasAnyVideoRemaining(path.join(targetDir, e.name), depth + 1)) return true;
      }
      return false;
    };

    let currentDir = path.resolve(startDir);
    for (let level = 0; level < 2; level++) {
      try {
        const isRoot = cfg.mediaDirs.some((d) => path.resolve(d) === currentDir);
        const isGenreFolder = KNOWN_RO_GENRES.has(translateGenre(path.basename(currentDir)));
        if (isRoot || isGenreFolder || !fs.existsSync(currentDir)) break;
        if (hasAnyVideoRemaining(currentDir)) break;

        for (const folderFile of ['cinenas-meta.json', 'cover.jpg', 'cover.png', 'poster.jpg', 'folder.jpg']) {
          const p = path.join(currentDir, folderFile);
          if (fs.existsSync(p)) {
            try {
              fs.unlinkSync(p);
            } catch {
              // ignore
            }
          }
        }
        for (const subDirName of ['Subs', 'Subtitles']) {
          const sd = path.join(currentDir, subDirName);
          if (fs.existsSync(sd) && fs.statSync(sd).isDirectory()) {
            const remainingSubFiles = fs.readdirSync(sd);
            if (remainingSubFiles.length === 0) {
              try {
                fs.rmdirSync(sd);
              } catch {
                // ignore
              }
            }
          }
        }
        if (fs.readdirSync(currentDir).length === 0) {
          fs.rmdirSync(currentDir);
          currentDir = path.dirname(currentDir);
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  }

  function deleteSingleVideoById(
    idStr: string,
    cfg: ServerConfig,
    store: Record<string, StoredMovieMeta>,
  ): { ok: true; filename: string } | { ok: false; status: number; error: string } {
    const videoPath = decodeId(idStr);
    if (!videoPath || !isInsideAllowedDirs(videoPath, cfg.mediaDirs)) {
      return { ok: false, status: 403, error: 'Acces refuzat la fișier.' };
    }

    const resolvedVideo = path.resolve(videoPath);
    if (cfg.mediaDirs.some((d) => path.resolve(d) === resolvedVideo)) {
      return { ok: false, status: 400, error: 'Nu poți șterge folderul rădăcină al bibliotecii.' };
    }

    if (!fs.existsSync(resolvedVideo) || !fs.statSync(resolvedVideo).isFile()) {
      return { ok: false, status: 404, error: 'Fișierul video nu mai există pe disc.' };
    }

    // Cancel any queued or active converter/subtitle-gen/mux jobs for this file before unlinking
    for (let i = convertQueue.length - 1; i >= 0; i--) {
      if (path.resolve(convertQueue[i].videoPath) === resolvedVideo) {
        convertQueue.splice(i, 1);
      }
    }
    if (activeConvertJob && path.resolve(activeConvertJob.videoPath) === resolvedVideo) {
      activeConvertJob.cancelRequested = true;
      activeConvertJob.status = 'cancelled';
      try {
        activeFfmpegChild?.kill('SIGTERM');
      } catch {
        // ignore kill error
      }
    }

    for (let i = subGenQueue.length - 1; i >= 0; i--) {
      if (path.resolve(subGenQueue[i].videoPath) === resolvedVideo) {
        subGenQueue.splice(i, 1);
      }
    }
    if (activeSubGenJob && path.resolve(activeSubGenJob.videoPath) === resolvedVideo) {
      activeSubGenJob.cancelRequested = true;
      activeSubGenJob.status = 'cancelled';
      try {
        activeSubGenChild?.kill('SIGTERM');
      } catch {
        // ignore kill error
      }
    }

    for (let i = muxQueue.length - 1; i >= 0; i--) {
      if (path.resolve(muxQueue[i].videoPath) === resolvedVideo) {
        muxQueue.splice(i, 1);
      }
    }

    const dir = path.dirname(resolvedVideo);
    const videoBase = path.basename(resolvedVideo, path.extname(resolvedVideo));
    const videoBaseLower = videoBase.toLowerCase();

    try {
      fs.unlinkSync(resolvedVideo);
    } catch (err) {
      return {
        ok: false,
        status: 500,
        error: err instanceof Error ? `Nu s-a putut șterge fișierul: ${err.message}` : 'Nu s-a putut șterge fișierul.',
      };
    }

    // Clean up same-basename sidecars (poster, metadata, subtitles)
    try {
      const sidecars = [path.join(dir, `${videoBase}.cinenas.json`)];
      for (const ext of POSTER_EXTS) {
        sidecars.push(path.join(dir, `${videoBase}${ext}`));
      }
      for (const s of sidecars) {
        if (fs.existsSync(s)) fs.unlinkSync(s);
      }

      const dirEntries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of dirEntries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (SUB_EXTS.has(ext) && entry.name.toLowerCase().startsWith(videoBaseLower)) {
          fs.unlinkSync(path.join(dir, entry.name));
        }
      }
    } catch {
      // best-effort sidecar cleanup
    }

    cleanupEmptyMovieOrSeriesDir(dir, cfg);

    if (idStr in store) {
      delete store[idStr];
    }

    return { ok: true, filename: path.basename(resolvedVideo) };
  }

  app.post('/api/library/delete', (req: Request, res: Response) => {
    const { videoId } = req.body || {};
    const cfg = loadConfig();
    const idStr = String(videoId || '');
    let store: Record<string, StoredMovieMeta> = {};
    try {
      store = loadMetadataStore();
    } catch {
      store = {};
    }

    const result = deleteSingleVideoById(idStr, cfg, store);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    try {
      saveMetadataStore(store);
    } catch {
      // ignore metadata store cleanup errors
    }

    const refreshed = scanLibrary(cfg.mediaDirs, true);
    res.json({
      ok: true,
      deletedFilename: result.filename,
      items: refreshed.items,
      storage: refreshed.storage,
    });
  });

  app.post('/api/library/delete-batch', (req: Request, res: Response) => {
    const { videoIds, seriesKeys } = req.body || {};
    if (!Array.isArray(videoIds) || videoIds.length === 0) {
      res.status(400).json({ error: 'Selectează cel puțin un film sau serial pentru ștergere.' });
      return;
    }

    const uniqueIds = Array.from(
      new Set(videoIds.map((v) => String(v || '').trim()).filter(Boolean)),
    );
    if (uniqueIds.length === 0) {
      res.status(400).json({ error: 'Lista de fișiere selectate este goală.' });
      return;
    }

    const cfg = loadConfig();
    let store: Record<string, StoredMovieMeta> = {};
    try {
      store = loadMetadataStore();
    } catch {
      store = {};
    }

    const deletedIds: string[] = [];
    const errors: string[] = [];

    for (const idStr of uniqueIds) {
      const result = deleteSingleVideoById(idStr, cfg, store);
      if (result.ok) {
        deletedIds.push(idStr);
      } else {
        errors.push(result.error);
      }
    }

    if (Array.isArray(seriesKeys)) {
      for (const sk of seriesKeys) {
        const keyStr = String(sk || '').trim();
        if (keyStr && `series:${keyStr}` in store) {
          delete store[`series:${keyStr}`];
        }
      }
    }

    try {
      saveMetadataStore(store);
    } catch {
      // ignore metadata store cleanup errors
    }

    const refreshed = scanLibrary(cfg.mediaDirs, true);
    if (deletedIds.length === 0 && errors.length > 0) {
      res.status(400).json({
        error: errors[0] || 'Nu s-au putut șterge fișierele selectate.',
        items: refreshed.items,
        storage: refreshed.storage,
      });
      return;
    }

    res.json({
      ok: true,
      deletedCount: deletedIds.length,
      failedCount: errors.length,
      deletedIds,
      errors: errors.slice(0, 5),
      items: refreshed.items,
      storage: refreshed.storage,
    });
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Endpoint API inexistent.' });
  });

  const serveTvPage = (_req: Request, res: Response) => {
    const tvCandidates = [
      path.resolve(__dirname, 'dist', 'tv', 'index.html'),
      path.resolve(__dirname, 'public', 'tv', 'index.html'),
    ];
    for (const candidate of tvCandidates) {
      if (fs.existsSync(candidate)) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(candidate);
        return;
      }
    }
    res.status(404).send('TV interface missing');
  };
  app.get('/tv', serveTvPage);
  app.get('/tv/', serveTvPage);

  // Auto-redirect older Smart TV browsers (Samsung Tizen 1-4, NetCast, Maple, old WebOS/Chromium < 70) to /tv
  app.get('/', (req: Request, res: Response, next: NextFunction) => {
    if (req.query.desktop === '1') {
      next();
      return;
    }
    const ua = String(req.headers['user-agent'] || '');
    const isLegacyTv =
      /Tizen[\s/][1-4]\.|Maple|SmartHub|NetCast|SMART-TV.*(?:AppleWebKit\/53\d|Chrome\/[1-6]\d)|Web0S.*Chrome\/[1-6]\d/i.test(
        ua,
      );
    if (isLegacyTv) {
      res.redirect(302, '/tv');
      return;
    }
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const COMPRESSIBLE_EXT_MIME: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
      '.webmanifest': 'application/manifest+json; charset=utf-8',
      '.txt': 'text/plain; charset=utf-8',
    };
    const staticGzipCache = new Map<
      string,
      { mtimeMs: number; size: number; gzip: Buffer; etag: string; mime: string }
    >();
    const MAX_GZIP_CACHE_ENTRIES = 48;

    const getStaticCacheHeader = (filePath: string) => {
      const base = path.basename(filePath);
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        return 'public, max-age=31536000, immutable';
      }
      if (base === 'index.html' || base === 'sw.js' || base.endsWith('.webmanifest')) {
        return 'no-cache';
      }
      return 'public, max-age=86400';
    };

    const sendGzippedFile = (
      req: Request,
      res: Response,
      filePath: string,
      next: NextFunction,
    ) => {
      const ext = path.extname(filePath).toLowerCase();
      const mime = COMPRESSIBLE_EXT_MIME[ext];
      if (!mime) {
        next();
        return;
      }
      fs.stat(filePath, (statErr, stat) => {
        if (statErr || !stat.isFile() || stat.size < 512 || stat.size > 2 * 1024 * 1024) {
          next();
          return;
        }
        if (res.headersSent) return;
        const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
        const cacheControl = getStaticCacheHeader(filePath);
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', cacheControl);
        res.setHeader('Vary', 'Accept-Encoding');
        if (req.headers['if-none-match'] === etag) {
          res.status(304).end();
          return;
        }
        const cached = staticGzipCache.get(filePath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          res.setHeader('Content-Type', cached.mime);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Length', String(cached.gzip.length));
          res.end(cached.gzip);
          return;
        }
        fs.readFile(filePath, (readErr, raw) => {
          if (res.headersSent) return;
          if (readErr) {
            next();
            return;
          }
          zlib.gzip(raw, { level: 6 }, (gzErr, gzip) => {
            if (res.headersSent) return;
            if (gzErr || !gzip) {
              res.setHeader('Content-Type', mime);
              res.end(raw);
              return;
            }
            if (staticGzipCache.size >= MAX_GZIP_CACHE_ENTRIES) {
              const firstKey = staticGzipCache.keys().next().value;
              if (firstKey) staticGzipCache.delete(firstKey);
            }
            staticGzipCache.set(filePath, {
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              gzip,
              etag,
              mime,
            });
            res.setHeader('Content-Type', mime);
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Content-Length', String(gzip.length));
            res.end(gzip);
          });
        });
      });
    };

    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (!acceptEnc.includes('gzip')) {
        next();
        return;
      }
      let relPath: string;
      try {
        relPath = decodeURIComponent(req.path === '/' ? '/index.html' : req.path);
      } catch {
        next();
        return;
      }
      const resolved = path.resolve(distDir, `.${relPath}`);
      if (resolved !== distDir && !resolved.startsWith(distDir + path.sep)) {
        next();
        return;
      }
      sendGzippedFile(req, res, resolved, next);
    });

    app.use(
      express.static(distDir, {
        etag: true,
        setHeaders: (res, filePath) => {
          res.setHeader('Cache-Control', getStaticCacheHeader(filePath));
        },
      }),
    );
    app.get('/{*path}', (req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (acceptEnc.includes('gzip')) {
        sendGzippedFile(req, res, indexFile, () => {
          res.setHeader('Cache-Control', 'no-cache');
          res.sendFile(indexFile);
        });
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexFile);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[CineNAS error]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Eroare internă temporară pe server.' });
    }
  });

  const port = Number(process.env.PORT || 3000);
  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`CineNAS server running on http://0.0.0.0:${port}`);

    const bootCfg = loadConfig();
    if (bootCfg.remoteAutoStart && isPasswordConfigured()) {
      const bootMode = bootCfg.remoteMode === 'token' ? 'token' : 'quick';
      void startCloudflareTunnel(port, bootMode, bootCfg.remoteTunnelToken).catch((err) => {
        remoteTunnelState.status = 'error';
        remoteTunnelState.error =
          err instanceof Error ? err.message : 'Auto-start tunel eșuat.';
      });
    }

    // Pre-warm library scan in RAM so the first user request is instant
    setTimeout(() => {
      if (updatingFromGit) return;
      try {
        scanLibrary(loadConfig().mediaDirs);
      } catch {
        // ignore pre-warm errors
      }
    }, 1500);
  });

  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  const handleShutdownSignal = () => {
    killActiveAudioStream();
    stopCloudflareTunnel();
    process.exit(0);
  };
  process.once('SIGTERM', handleShutdownSignal);
  process.once('SIGINT', handleShutdownSignal);
  process.on('unhandledRejection', (reason) => {
    console.error('[CineNAS unhandledRejection]', reason);
  });
}

startServer();
