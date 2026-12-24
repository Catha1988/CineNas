export type NavTab = 'library' | 'search' | 'player' | 'torrents' | 'subtitles' | 'settings';

export interface SubtitleTrackInfo {
  id: string;
  filename: string;
  label: string;
  lang: string;
  format: 'srt' | 'vtt' | 'ass' | 'ssa' | 'sub';
  size: number;
}

export interface AudioTrackInfo {
  index: number;
  streamIndex: number;
  language: string;
  label: string;
  title?: string;
  codec: string;
  channels?: number;
  isDefault?: boolean;
}

export interface EmbeddedSubtitleInfo {
  index: number;
  streamIndex: number;
  language: string;
  label: string;
  title?: string;
  codec: string;
  isDefault?: boolean;
}

export interface MediaItem {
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
  subtitles: SubtitleTrackInfo[];
  embeddedSubLangs?: string[];
  genres?: string[];
  year?: number;
  rating?: number;
  posterUrl?: string;
  overview?: string;
}

export interface StorageSummary {
  path: string;
  label: string;
  exists: boolean;
  totalBytes: number;
  freeBytes: number;
}

export interface LibraryResponse {
  items: MediaItem[];
  storage: StorageSummary[];
  hasConfiguredDirs: boolean;
  runningOnNas: boolean;
}

export interface TorrentItem {
  id: number;
  name: string;
  status: number;
  statusText: string;
  percentDone: number;
  rateDownload: number;
  rateUpload: number;
  eta: number;
  sizeWhenDone: number;
  leftUntilDone: number;
  downloadDir: string;
  errorString: string;
  addedDate: number;
}

export interface TorrentsResponse {
  connected: boolean;
  torrents: TorrentItem[];
  downloadDir: string;
  error?: string;
}

export interface TorrentSearchItem {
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
}

export interface TorrentSearchResponse {
  query: string;
  results: TorrentSearchItem[];
  sourcesChecked: string[];
  filelistConfigured?: boolean;
  filelistWarning?: string;
  error?: string;
}

export interface AppConfig {
  mediaDirs: string[];
  transmissionRpcUrl: string;
  transmissionUsername: string;
  transmissionPassword: string;
  defaultDownloadDir: string;
  openSubtitlesApiKey: string;
  preferredSubLangs: string[];
  filelistUsername?: string;
  hasFilelistPasskey?: boolean;
  filelistPasskey?: string;
  clearFilelistPasskey?: boolean;
}

export interface SubtitleSearchResult {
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
}

export interface SeriesSubtitleBatchJob {
  id: string;
  seriesKey: string;
  seriesTitle: string;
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
}

export interface ConversionJob {
  id: string;
  videoId: string;
  title: string;
  sourceFilename: string;
  outputFilename?: string;
  status: 'queued' | 'probing' | 'converting' | 'done' | 'error' | 'cancelled';
  progress: number;
  mode?: 'remux' | 'transcode';
  videoCodec?: string;
  audioCodec?: string;
  outTimeSec?: number;
  durationSec?: number;
  etaSec?: number;
  speed?: string;
  deleteOriginal: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface ConversionCandidate {
  id: string;
  title: string;
  filename: string;
  folder: string;
  ext: string;
  size: number;
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  width: number;
  height: number;
  pixFmt: string;
  recommendedMode: 'remux' | 'transcode';
  reason: string;
  estimatedSpeed: 'rapid' | 'lent';
  hasMp4Sibling: boolean;
  isQueued: boolean;
  isActive: boolean;
}

export interface ConverterStatusResponse {
  ffmpegAvailable: boolean;
  activeJob: ConversionJob | null;
  queue: ConversionJob[];
  history: ConversionJob[];
}

export interface GeneratedSubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SubtitleGenJob {
  id: string;
  videoId: string;
  title: string;
  lang: 'ro' | 'en';
  outputFilename: string;
  outputSubId: string;
  status: 'queued' | 'probing' | 'generating' | 'done' | 'error' | 'cancelled';
  stage?: string;
  progress: number;
  chunksDone: number;
  totalChunks: number;
  cuesCount: number;
  latestCues: GeneratedSubtitleCue[];
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface SubtitleGenStatusResponse {
  aiConfigured: boolean;
  whisperAvailable?: boolean;
  engine?: 'gemini' | 'whisper-local' | 'none';
  ffmpegAvailable: boolean;
  activeJob: SubtitleGenJob | null;
  queue: SubtitleGenJob[];
  history: SubtitleGenJob[];
}

export interface AuthStatusResponse {
  passwordEnabled: boolean;
  username?: string;
  hasEnvCredentials: boolean;
  authenticated: boolean;
  viaTunnel: boolean;
  blockedExternalUnsecured: boolean;
  mediaToken?: string;
}

export interface RemoteAccessStatus {
  cloudflaredInstalled: boolean;
  cloudflaredPath?: string;
  arch: string;
  mode: 'quick' | 'token';
  status: 'stopped' | 'installing' | 'starting' | 'running' | 'error';
  publicUrl?: string;
  error?: string;
  autoStart: boolean;
  hasTunnelToken: boolean;
  tailscaleInstalled: boolean;
  tailscaleConnected: boolean;
  tailscaleIp?: string;
  tailscaleDns?: string;
  tailscaleHttpsUrl?: string;
  tailscaleAuthUrl?: string;
  tailscaleServeActionUrl?: string;
  serverPort?: number;
  tunSupported: boolean;
  startedAt?: number;
  logs: string[];
}

