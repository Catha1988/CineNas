import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  FileVideo,
  Film,
  FolderOpen,
  HardDrive,
  ImagePlus,
  LayoutGrid,
  Layers,
  Lock,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Star,
  Subtitles,
  Trash2,
  Tv,
  Upload,
  X,
} from 'lucide-react';
import { PWAInstallButton } from './components/PWAInstallButton';

const PlayerView = lazy(() =>
  import('./components/PlayerView').then((m) => ({ default: m.PlayerView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const SubtitlesView = lazy(() =>
  import('./components/SubtitlesView').then((m) => ({ default: m.SubtitlesView })),
);
const TorrentSearchView = lazy(() =>
  import('./components/TorrentSearchView').then((m) => ({ default: m.TorrentSearchView })),
);
const TorrentsView = lazy(() =>
  import('./components/TorrentsView').then((m) => ({ default: m.TorrentsView })),
);
import type {
  AppConfig,
  AuthStatusResponse,
  ConversionCandidate,
  ConverterStatusResponse,
  LibraryResponse,
  MediaItem,
  NavTab,
  SeriesSubtitleBatchJob,
  SubtitleGenStatusResponse,
  TorrentsResponse,
} from './types';
import {
  apiFetch,
  clearAuthTokens,
  setAuthTokens,
  setUnauthorizedHandler,
  withMediaToken,
} from './utils/auth';
import { clearSavedProgress, fileToBase64, formatBytes, getSavedProgress } from './utils/format';
import {
  buildLibraryEntries,
  compareNamesRo,
  getEntryGenres,
  sortLibraryEntries,
  sortSeriesEpisodes,
  type LibraryEntry,
  type LibrarySortMode,
  type LibraryTypeFilter,
  type SeriesEpisode,
  type SeriesFolder,
  type SeriesSortMode,
} from './utils/series';

const DEFAULT_CONFIG: AppConfig = {
  mediaDirs: [
    '/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/Cinema',
    '/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/video',
  ],
  transmissionRpcUrl: 'http://127.0.0.1:9091/transmission/rpc',
  transmissionUsername: '',
  transmissionPassword: '',
  defaultDownloadDir: '/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/Cinema',
  openSubtitlesApiKey: '',
  preferredSubLangs: ['ro', 'en'],
};

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'library', label: 'Bibliotecă' },
  { id: 'search', label: 'Caută' },
  { id: 'player', label: 'Player' },
  { id: 'torrents', label: 'Torrente' },
  { id: 'subtitles', label: 'Subtitrări' },
  { id: 'settings', label: 'Setări' },
];

const MOBILE_TABS: Array<{
  id: NavTab;
  label: string;
  icon: typeof Film;
}> = [
  { id: 'library', label: 'Bibliotecă', icon: Film },
  { id: 'search', label: 'Caută', icon: Search },
  { id: 'player', label: 'Player', icon: Play },
  { id: 'torrents', label: 'Torrente', icon: Download },
  { id: 'subtitles', label: 'Subtitrări', icon: Subtitles },
];

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginRememberMe, setLoginRememberMe] = useState(true);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('library');
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [library, setLibrary] = useState<LibraryResponse>({
    items: [],
    storage: [],
    hasConfiguredDirs: false,
    runningOnNas: false,
  });
  const [libraryLoading, setLibraryLoading] = useState(true);

  const [torrents, setTorrents] = useState<TorrentsResponse>({
    connected: false,
    torrents: [],
    downloadDir: DEFAULT_CONFIG.defaultDownloadDir,
  });
  const [torrentsLoading, setTorrentsLoading] = useState(false);

  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<LibraryTypeFilter>('ALL');
  const [genreFilter, setGenreFilter] = useState<string>('ALL');
  const [sortMode, setSortMode] = useState<LibrarySortMode>('name-asc');
  const [groupByGenre, setGroupByGenre] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<'rows' | 'grid'>('rows');
  const [openSeriesKey, setOpenSeriesKey] = useState<string | null>(null);
  const [seriesSeasonFilter, setSeriesSeasonFilter] = useState<number | 'ALL'>('ALL');
  const [seriesSortMode, setSeriesSortMode] = useState<SeriesSortMode>('episode-asc');
  const [enriching, setEnriching] = useState(false);
  const [enrichMsg, setEnrichMsg] = useState<string | null>(null);
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});
  const [seriesCoverInput, setSeriesCoverInput] = useState('');
  const [showSeriesCoverSearch, setShowSeriesCoverSearch] = useState(false);
  const [torrentSearchQuery, setTorrentSearchQuery] = useState('');
  const [torrentSearchSeq, setTorrentSearchSeq] = useState(0);

  // Video converter (AVI / MKV / MOV -> MP4) state
  const [converterStatus, setConverterStatus] = useState<ConverterStatusResponse>({
    ffmpegAvailable: true,
    activeJob: null,
    queue: [],
    history: [],
  });
  const [deleteOriginalAfterConvert, setDeleteOriginalAfterConvert] = useState(false);
  const [convertFeedback, setConvertFeedback] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [lastCompletedJobId, setLastCompletedJobId] = useState<string>('');
  const [lastFailedJobId, setLastFailedJobId] = useState<string>('');
  const [showConvertPanel, setShowConvertPanel] = useState(false);
  const [convertCandidatesLoading, setConvertCandidatesLoading] = useState(false);
  const [convertCandidates, setConvertCandidates] = useState<ConversionCandidate[]>([]);
  const [selectedConvertIds, setSelectedConvertIds] = useState<string[]>([]);
  const [convertModeChoice, setConvertModeChoice] = useState<'auto' | 'transcode'>('auto');

  // Mobile pull-to-refresh state
  const [pullDist, setPullDist] = useState(0);
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const pullStartYRef = useRef<number | null>(null);
  const pullStartXRef = useRef<number | null>(null);
  const pullActiveRef = useRef(false);

  // AI audio-to-subtitle generator state
  const [subtitleGenStatus, setSubtitleGenStatus] = useState<SubtitleGenStatusResponse>({
    aiConfigured: true,
    ffmpegAvailable: true,
    activeJob: null,
    queue: [],
    history: [],
  });
  const [subtitleGenError, setSubtitleGenError] = useState<string | null>(null);
  const lastSubGenSigRef = useRef<string>('');

  // Series-wide batch subtitle download/translate state
  const [seriesSubActiveJob, setSeriesSubActiveJob] = useState<SeriesSubtitleBatchJob | null>(null);
  const [seriesSubLastJob, setSeriesSubLastJob] = useState<SeriesSubtitleBatchJob | null>(null);
  const [showSeriesSubPanel, setShowSeriesSubPanel] = useState(false);
  const [seriesSubSourceInput, setSeriesSubSourceInput] = useState('');
  const [seriesSubError, setSeriesSubError] = useState<string | null>(null);
  const lastSeriesSubCountRef = useRef<number>(0);
  const torrentsPollInFlightRef = useRef(false);
  const convertPollInFlightRef = useRef(false);
  const subGenPollInFlightRef = useRef(false);
  const seriesSubPollInFlightRef = useRef(false);

  // Add Torrent Modal / Mobile Sheet state
  const [showAddModal, setShowAddModal] = useState(false);
  const [modalMagnet, setModalMagnet] = useState('');
  const [modalDir, setModalDir] = useState(DEFAULT_CONFIG.defaultDownloadDir);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalErr, setModalErr] = useState<string | null>(null);

  // Delete confirmation & multi-select state
  const [deleteDialog, setDeleteDialog] = useState<{
    title: string;
    subtitle: string;
    description: string;
    videoIds: string[];
    seriesKeys?: string[];
  } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [deleteFeedback, setDeleteFeedback] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMovieIds, setSelectedMovieIds] = useState<string[]>([]);
  const [selectedSeriesKeys, setSelectedSeriesKeys] = useState<string[]>([]);
  const [selectedEpisodeIds, setSelectedEpisodeIds] = useState<string[]>([]);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await apiFetch('/api/config', { timeoutMs: 10000 });
      if (res.ok) {
        const json = (await res.json()) as AppConfig;
        setConfig(json);
        setModalDir(json.defaultDownloadDir);
      }
    } catch {
      // keep default config
    }
  }, []);

  const fetchLibrary = useCallback(async (forceRefresh = false) => {
    setLibraryLoading(true);
    try {
      const res = await apiFetch(forceRefresh ? '/api/library?refresh=1' : '/api/library', {
        timeoutMs: 20000,
      });
      if (res.ok) {
        const json = (await res.json()) as LibraryResponse;
        setLibrary(json);
      }
    } catch {
      // keep previously loaded library on transient network hiccup
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  const fetchTorrents = useCallback(async (quiet = false) => {
    if (quiet && torrentsPollInFlightRef.current) return;
    torrentsPollInFlightRef.current = true;
    if (!quiet) setTorrentsLoading(true);
    try {
      const res = await apiFetch('/api/torrents', { timeoutMs: 8000 });
      if (res.ok) {
        const json = (await res.json()) as TorrentsResponse;
        setTorrents(json);
      }
    } catch {
      // ignore transient poll errors
    } finally {
      torrentsPollInFlightRef.current = false;
      if (!quiet) setTorrentsLoading(false);
    }
  }, []);

  const fetchConvertStatus = useCallback(async () => {
    if (convertPollInFlightRef.current) return;
    convertPollInFlightRef.current = true;
    try {
      const res = await apiFetch('/api/convert/status', { timeoutMs: 8000 });
      if (res.ok) {
        const json = (await res.json()) as ConverterStatusResponse;
        setConverterStatus(json);
        if (json.ffmpegAvailable) {
          setConvertError((prev) => (prev && prev.includes('ffmpeg') ? null : prev));
        }
        const latestDone = json.history.find((h) => h.status === 'done');
        if (latestDone && latestDone.id !== lastCompletedJobId) {
          setLastCompletedJobId(latestDone.id);
          setConvertFeedback(`Conversie finalizată: ${latestDone.outputFilename || latestDone.title}`);
          void fetchLibrary(true);
        }
        const latestFail = json.history[0];
        if (latestFail && latestFail.status === 'error' && latestFail.id !== lastFailedJobId) {
          setLastFailedJobId(latestFail.id);
          setConvertError(
            `Conversie eșuată (${latestFail.sourceFilename}): ${latestFail.error || 'eroare ffmpeg'}`,
          );
        }
      }
    } catch {
      // ignore status poll errors
    } finally {
      convertPollInFlightRef.current = false;
    }
  }, [fetchLibrary, lastCompletedJobId, lastFailedJobId]);

  const fetchSubtitleGenStatus = useCallback(async () => {
    if (subGenPollInFlightRef.current) return;
    subGenPollInFlightRef.current = true;
    try {
      const res = await apiFetch('/api/subtitle/generate/status', { timeoutMs: 8000 });
      if (res.ok) {
        const json = (await res.json()) as SubtitleGenStatusResponse;
        setSubtitleGenStatus(json);
        const activeSig = json.activeJob
          ? `${json.activeJob.id}:${json.activeJob.cuesCount}`
          : '';
        const latestDone = json.history.find((h) => h.status === 'done');
        const doneSig = latestDone ? `${latestDone.id}:done` : '';
        const sig = activeSig || doneSig;
        if (sig && sig !== lastSubGenSigRef.current) {
          lastSubGenSigRef.current = sig;
          if ((json.activeJob && json.activeJob.cuesCount > 0) || latestDone) {
            void fetchLibrary();
          }
        }
      }
    } catch {
      // ignore status poll errors
    } finally {
      subGenPollInFlightRef.current = false;
    }
  }, [fetchLibrary]);

  const fetchSeriesSubStatus = useCallback(async () => {
    if (seriesSubPollInFlightRef.current) return;
    seriesSubPollInFlightRef.current = true;
    try {
      const res = await apiFetch('/api/series/subtitles/status', { timeoutMs: 8000 });
      if (res.ok) {
        const json = (await res.json()) as {
          activeJob: SeriesSubtitleBatchJob | null;
          lastJob: SeriesSubtitleBatchJob | null;
        };
        setSeriesSubActiveJob(json.activeJob || null);
        setSeriesSubLastJob(json.lastJob || null);
        const dlCount = json.activeJob?.downloadedCount ?? json.lastJob?.downloadedCount ?? 0;
        if (dlCount !== lastSeriesSubCountRef.current || (!json.activeJob && json.lastJob?.finishedAt)) {
          if (dlCount > lastSeriesSubCountRef.current) {
            lastSeriesSubCountRef.current = dlCount;
            void fetchLibrary();
          }
        }
      }
    } catch {
      // ignore poll error
    } finally {
      seriesSubPollInFlightRef.current = false;
    }
  }, [fetchLibrary]);

  const checkAuthStatus = useCallback(async () => {
    setAuthChecking(true);
    setAuthError(null);
    try {
      const res = await apiFetch('/api/auth/status', { timeoutMs: 9000 });
      if (!res.ok) {
        setAuthError(`Serverul a răspuns cu eroare HTTP ${res.status}.`);
        return;
      }
      const json = (await res.json()) as AuthStatusResponse;
      setAuthStatus(json);
      if (json.username) {
        setLoginUsername((prev) => prev || json.username || '');
      }
    } catch {
      setAuthError('Nu mă pot conecta la serverul CineNAS. Verifică rețeaua locală sau Tailscale VPN.');
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthStatus((prev) =>
        prev ? { ...prev, authenticated: false, mediaToken: undefined } : prev,
      );
    });
    void checkAuthStatus();
    return () => setUnauthorizedHandler(null);
  }, [checkAuthStatus]);

  useEffect(() => {
    if (!authStatus?.authenticated || authStatus.blockedExternalUnsecured) return;
    void fetchConfig();
    void fetchLibrary();
    const timer = window.setTimeout(() => {
      void fetchConvertStatus();
      void fetchSubtitleGenStatus();
      void fetchSeriesSubStatus();
      void fetchTorrents(true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [
    authStatus?.authenticated,
    authStatus?.blockedExternalUnsecured,
    fetchConfig,
    fetchLibrary,
    fetchTorrents,
    fetchConvertStatus,
    fetchSubtitleGenStatus,
    fetchSeriesSubStatus,
  ]);

  // Poll Transmission RPC every 3s while user views Torrents tab and page is visible
  useEffect(() => {
    if (!authStatus?.authenticated || activeTab !== 'torrents') return;
    void fetchTorrents(true);
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void fetchTorrents(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [authStatus?.authenticated, activeTab, fetchTorrents]);

  // Poll video converter progress while active or queued and page is visible
  useEffect(() => {
    if (!authStatus?.authenticated || (!converterStatus.activeJob && converterStatus.queue.length === 0)) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void fetchConvertStatus();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [authStatus?.authenticated, converterStatus.activeJob, converterStatus.queue.length, fetchConvertStatus]);

  // Poll subtitle generator progress while active or queued and page is visible
  useEffect(() => {
    if (!authStatus?.authenticated || (!subtitleGenStatus.activeJob && subtitleGenStatus.queue.length === 0)) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void fetchSubtitleGenStatus();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [authStatus?.authenticated, subtitleGenStatus.activeJob, subtitleGenStatus.queue.length, fetchSubtitleGenStatus]);

  // Poll series batch subtitle downloader while active and page is visible
  useEffect(() => {
    if (!authStatus?.authenticated || !seriesSubActiveJob) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void fetchSeriesSubStatus();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [authStatus?.authenticated, seriesSubActiveJob, fetchSeriesSubStatus]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: loginUsername.trim(),
          password: loginPassword,
          rememberMe: loginRememberMe,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        username?: string;
        token?: string;
        mediaToken?: string;
        error?: string;
      };
      if (!res.ok || !json.token) {
        throw new Error(json.error || 'Autentificare eșuată');
      }
      setAuthTokens(json.token, json.mediaToken || '');
      setLoginPassword('');
      setAuthStatus((prev) => ({
        passwordEnabled: true,
        username: json.username || prev?.username,
        hasEnvCredentials: prev?.hasEnvCredentials || false,
        authenticated: true,
        viaTunnel: prev?.viaTunnel || false,
        blockedExternalUnsecured: false,
        mediaToken: json.mediaToken,
      }));
    } catch (err) {
      setLoginErr(err instanceof Error ? err.message : 'Eroare la autentificare');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    clearAuthTokens();
    setAuthStatus((prev) =>
      prev ? { ...prev, authenticated: false, mediaToken: undefined } : prev,
    );
  };

  const handleAuthUpdated = (opts: {
    username?: string;
    token?: string;
    mediaToken?: string;
    cleared?: boolean;
  }) => {
    if (opts.cleared) {
      clearAuthTokens();
      setAuthStatus((prev) =>
        prev
          ? {
              ...prev,
              passwordEnabled: false,
              username: undefined,
              authenticated: !prev.blockedExternalUnsecured,
              mediaToken: undefined,
            }
          : prev,
      );
      return;
    }
    if (opts.token) {
      setAuthTokens(opts.token, opts.mediaToken || '');
    }
    setAuthStatus((prev) =>
      prev
        ? {
            ...prev,
            passwordEnabled: true,
            username: opts.username || prev.username,
            authenticated: true,
            blockedExternalUnsecured: false,
            mediaToken: opts.mediaToken || prev.mediaToken,
          }
        : prev,
    );
  };

  const handleSaveConfig = async (next: AppConfig) => {
    const res = await apiFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (res.ok) {
      const saved = (await res.json()) as AppConfig;
      setConfig(saved);
      setModalDir(saved.defaultDownloadDir);
      void fetchLibrary();
      void fetchTorrents();
    }
  };

  const handlePlayItem = (item: MediaItem) => {
    setSelectedItemId(item.id);
    setActiveTab('player');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenItemSubtitles = (item: MediaItem) => {
    setSelectedItemId(item.id);
    setActiveTab('subtitles');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSwitchTab = (tab: NavTab) => {
    if (tab === 'library' && activeTab === 'library') {
      setOpenSeriesKey(null);
      setSeriesSeasonFilter('ALL');
    }
    exitSelectionMode();
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleTriggerTorrentSearch = (text: string) => {
    const trimmed = text.trim();
    setTorrentSearchQuery(trimmed);
    if (trimmed) {
      setTorrentSearchSeq((s) => s + 1);
    }
    handleSwitchTab('search');
  };

  const handleEnrichLibrary = async (opts?: {
    force?: boolean;
    videoId?: string;
    customQuery?: string;
  }) => {
    setEnriching(true);
    setEnrichMsg(null);
    try {
      const res = await apiFetch('/api/library/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts || {}),
      });
      const json = (await res.json()) as { ok?: boolean; updated?: number; items?: MediaItem[] };
      if (res.ok && Array.isArray(json.items)) {
        setBrokenPosters({});
        setLibrary((prev) => ({ ...prev, items: json.items || prev.items }));
        setEnrichMsg(
          json.updated && json.updated > 0
            ? `Am actualizat coperțile și genurile pentru ${json.updated} ${json.updated === 1 ? 'fișier' : 'fișiere'}.`
            : opts?.customQuery
              ? `Nu am găsit o copertă potrivită pentru „${opts.customQuery}”.`
              : 'Toate filmele și serialele au deja coperți și genuri.',
        );
      }
    } finally {
      setEnriching(false);
    }
  };

  const handleStartSeriesSubtitles = async (
    seriesKey: string,
    seriesTitle: string,
    customSource: string,
  ) => {
    setSeriesSubError(null);
    lastSeriesSubCountRef.current = 0;
    try {
      const res = await apiFetch('/api/series/subtitles/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seriesKey,
          seriesTitle,
          customSource,
          lang: 'ro',
        }),
      });
      const json = (await res.json()) as { activeJob?: SeriesSubtitleBatchJob; error?: string };
      if (!res.ok) throw new Error(json.error || 'Nu am putut porni descărcarea subtitrărilor');
      setSeriesSubActiveJob(json.activeJob || null);
    } catch (err) {
      setSeriesSubError(err instanceof Error ? err.message : 'Eroare la pornirea descărcării');
    }
  };

  const handleCancelSeriesSubtitles = async (jobId: string) => {
    try {
      await apiFetch('/api/series/subtitles/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      });
      void fetchSeriesSubStatus();
    } catch {
      // ignore cancel error
    }
  };

  const formatDurationCompact = (sec?: number) => {
    if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
    const total = Math.round(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const loadConvertCandidates = useCallback(async (autoSelectAll = false) => {
    setConvertCandidatesLoading(true);
    setConvertError(null);
    try {
      const res = await apiFetch('/api/convert/candidates');
      const json = (await res.json()) as {
        ffmpegAvailable?: boolean;
        candidates?: ConversionCandidate[];
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || 'Nu am putut detecta fișierele convertibile');
      const list = Array.isArray(json.candidates) ? json.candidates : [];
      setConvertCandidates(list);
      if (autoSelectAll) {
        setSelectedConvertIds(
          list.filter((c) => !c.isActive && !c.isQueued).map((c) => c.id),
        );
      } else {
        const validSet = new Set(list.filter((c) => !c.isActive && !c.isQueued).map((c) => c.id));
        setSelectedConvertIds((prev) => prev.filter((id) => validSet.has(id)));
      }
    } catch (err) {
      setConvertError(err instanceof Error ? err.message : 'Eroare la detectarea fișierelor');
    } finally {
      setConvertCandidatesLoading(false);
    }
  }, []);

  const handleOpenConvertPanel = async () => {
    const next = !showConvertPanel;
    setShowConvertPanel(next);
    if (next) {
      await loadConvertCandidates(true);
    }
  };

  const handleStartConvert = async (
    videoId: string,
    deleteOrig = deleteOriginalAfterConvert,
    mode: 'auto' | 'remux' | 'transcode' = convertModeChoice,
  ) => {
    setConvertError(null);
    setConvertFeedback(null);
    try {
      const res = await apiFetch('/api/convert/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, deleteOriginal: deleteOrig, mode }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut porni conversia');
      setConvertFeedback('Conversia către MP4 a început...');
      void fetchConvertStatus();
    } catch (err) {
      setConvertError(err instanceof Error ? err.message : 'Eroare la pornirea conversiei');
    }
  };

  const handleConvertSelected = async () => {
    if (selectedConvertIds.length === 0) return;
    setConvertError(null);
    setConvertFeedback(null);
    try {
      const res = await apiFetch('/api/convert/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoIds: selectedConvertIds,
          mode: convertModeChoice,
          deleteOriginal: deleteOriginalAfterConvert,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut porni conversia');
      setConvertFeedback(
        `Am pus în coadă ${json.queuedCount || selectedConvertIds.length} fișiere pentru conversie MP4 (${convertModeChoice === 'transcode' ? 'H.264 720p' : 'auto / remux rapid'}).`,
      );
      setShowConvertPanel(false);
      setSelectedConvertIds([]);
      void fetchConvertStatus();
    } catch (err) {
      setConvertError(err instanceof Error ? err.message : 'Eroare la pornirea conversiei batch');
    }
  };

  const handleCancelConvert = async (jobId: string) => {
    try {
      await apiFetch('/api/convert/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      });
      window.setTimeout(() => void fetchConvertStatus(), 350);
    } catch {
      // ignore cancel failure
    }
  };

  const handleStartSubtitleGen = async (videoId: string, lang: 'ro' | 'en', startAtSec = 0) => {
    setSubtitleGenError(null);
    try {
      const res = await apiFetch('/api/subtitle/generate/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, lang, startAtSec }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut porni generarea subtitrării');
      void fetchSubtitleGenStatus();
    } catch (err) {
      setSubtitleGenError(err instanceof Error ? err.message : 'Eroare la pornirea generării subtitrării');
    }
  };

  const handleCancelSubtitleGen = async (jobId: string) => {
    try {
      await apiFetch('/api/subtitle/generate/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      });
      void fetchSubtitleGenStatus();
    } catch {
      // ignore cancel error
    }
  };

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedMovieIds([]);
    setSelectedSeriesKeys([]);
    setSelectedEpisodeIds([]);
  }, []);

  const openDeleteMovieDialog = (item: MediaItem) => {
    setDeleteErr(null);
    setDeleteDialog({
      title: 'Șterge filmul de pe NAS',
      subtitle: `${item.filename} · ${formatBytes(item.size)}`,
      description: `Sigur vrei să ștergi definitiv „${item.title}”? Fișierul video, subtitrările și posterul asociat vor fi eliminate de pe disc.`,
      videoIds: [item.id],
    });
  };

  const openDeleteSeriesDialog = (series: SeriesFolder) => {
    setDeleteErr(null);
    setDeleteDialog({
      title: 'Șterge întregul serial de pe NAS',
      subtitle: `${series.seasons.length} ${series.seasons.length === 1 ? 'sezon' : 'sezoane'} · ${series.episodes.length} ${series.episodes.length === 1 ? 'episod' : 'episoade'} · ${formatBytes(series.totalSize)}`,
      description: `Sigur vrei să ștergi definitiv tot folderul serialului „${series.title}”? Toate cele ${series.episodes.length} episoade, subtitrările și coperțile vor fi eliminate de pe disc.`,
      videoIds: series.episodes.map((ep) => ep.item.id),
      seriesKeys: [series.key],
    });
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialog || deleteDialog.videoIds.length === 0) return;
    setDeleteBusy(true);
    setDeleteErr(null);
    setDeleteFeedback(null);
    try {
      const res = await apiFetch('/api/library/delete-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoIds: deleteDialog.videoIds,
          seriesKeys: deleteDialog.seriesKeys || [],
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        deletedCount?: number;
        failedCount?: number;
        deletedIds?: string[];
        error?: string;
        items?: MediaItem[];
        storage?: LibraryResponse['storage'];
      };
      if (!res.ok) {
        throw new Error(json.error || 'Nu s-au putut șterge fișierele');
      }
      const deletedIds = Array.isArray(json.deletedIds) ? json.deletedIds : deleteDialog.videoIds;
      for (const vid of deletedIds) {
        clearSavedProgress(vid);
      }
      if (selectedItemId && deletedIds.includes(selectedItemId)) {
        setSelectedItemId('');
        if (activeTab === 'player') {
          setActiveTab('library');
        }
      }
      if (Array.isArray(json.items)) {
        setLibrary((prev) => ({
          ...prev,
          items: json.items || [],
          storage: json.storage || prev.storage,
        }));
      } else {
        void fetchLibrary();
      }
      const count = json.deletedCount ?? deletedIds.length;
      setDeleteFeedback(
        count === 1
          ? 'Am șters 1 fișier de pe NAS.'
          : `Am șters definitiv ${count} fișiere de pe NAS.`,
      );
      setDeleteDialog(null);
      exitSelectionMode();
    } catch (err) {
      setDeleteErr(err instanceof Error ? err.message : 'Eroare la ștergere');
    } finally {
      setDeleteBusy(false);
    }
  };

  const sortedLibraryItems = useMemo(
    () => [...library.items].sort((a, b) => compareNamesRo(a.title, b.title)),
    [library.items],
  );

  const selectedItem = useMemo(
    () => library.items.find((item) => item.id === selectedItemId) || null,
    [library.items, selectedItemId],
  );

  const rootFolders = useMemo(() => {
    const unique = new Set<string>();
    for (const item of library.items) {
      unique.add(item.rootLabel);
    }
    return Array.from(unique);
  }, [library.items]);

  const folderScopedItems = useMemo(
    () =>
      folderFilter === 'ALL'
        ? library.items
        : library.items.filter((item) => item.rootLabel === folderFilter),
    [library.items, folderFilter],
  );

  const folderEntries = useMemo(
    () => buildLibraryEntries(folderScopedItems),
    [folderScopedItems],
  );

  const seriesCount = useMemo(
    () => folderEntries.filter((e) => e.kind === 'series').length,
    [folderEntries],
  );

  const moviesCount = useMemo(
    () => folderEntries.filter((e) => e.kind === 'movie').length,
    [folderEntries],
  );

  const typeScopedEntries = useMemo(() => {
    if (typeFilter === 'MOVIES') return folderEntries.filter((e) => e.kind === 'movie');
    if (typeFilter === 'SERIES') return folderEntries.filter((e) => e.kind === 'series');
    return folderEntries;
  }, [folderEntries, typeFilter]);

  const availableGenres = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of typeScopedEntries) {
      for (const g of getEntryGenres(entry)) {
        counts.set(g, (counts.get(g) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || compareNamesRo(a[0], b[0]))
      .map(([genre, count]) => ({ genre, count }));
  }, [typeScopedEntries]);

  const noGenreCount = useMemo(
    () => typeScopedEntries.filter((entry) => getEntryGenres(entry).length === 0).length,
    [typeScopedEntries],
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = typeScopedEntries.filter((entry) => {
      const genres = getEntryGenres(entry);
      if (genreFilter !== 'ALL') {
        if (genreFilter === 'NONE') {
          if (genres.length > 0) return false;
        } else if (!genres.includes(genreFilter)) {
          return false;
        }
      }
      if (!q) return true;
      if (entry.kind === 'movie') {
        const item = entry.item;
        return (
          item.title.toLowerCase().includes(q) ||
          item.filename.toLowerCase().includes(q) ||
          item.folder.toLowerCase().includes(q) ||
          genres.some((g) => g.toLowerCase().includes(q))
        );
      }
      return (
        entry.title.toLowerCase().includes(q) ||
        genres.some((g) => g.toLowerCase().includes(q)) ||
        entry.episodes.some(
          (ep) =>
            ep.item.title.toLowerCase().includes(q) ||
            ep.episodeTitle.toLowerCase().includes(q) ||
            ep.episodeCode.toLowerCase().includes(q) ||
            ep.item.filename.toLowerCase().includes(q),
        )
      );
    });
    return sortLibraryEntries(matched, sortMode);
  }, [typeScopedEntries, genreFilter, searchQuery, sortMode]);

  const continueWatchingEntries = useMemo(() => {
    const rows: Array<{ entry: LibraryEntry; pct: number; updatedAt: number }> = [];
    for (const entry of folderEntries) {
      if (entry.kind === 'series') {
        if (entry.resumePercent > 2 && entry.resumePercent < 98) {
          const prog = getSavedProgress(entry.resumeEpisode.item.id);
          rows.push({
            entry,
            pct: entry.resumePercent,
            updatedAt: prog?.updatedAt || entry.latestMtimeMs,
          });
        }
      } else {
        const prog = getSavedProgress(entry.item.id);
        if (prog && prog.duration > 0) {
          const pct = Math.min(100, Math.round((prog.time / prog.duration) * 100));
          if (pct > 2 && pct < 98) {
            rows.push({ entry, pct, updatedAt: prog.updatedAt });
          }
        }
      }
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt).map((r) => r.entry);
  }, [folderEntries]);

  const featuredEntry = useMemo<LibraryEntry | null>(() => {
    if (continueWatchingEntries[0]) return continueWatchingEntries[0];
    const withPoster =
      folderEntries.find((e) => (e.kind === 'series' ? e.posterUrl : e.item.posterUrl)) ||
      folderEntries[0] ||
      null;
    return withPoster;
  }, [continueWatchingEntries, folderEntries]);

  const nextEpisodeForPlayer = useMemo(() => {
    if (!selectedItem) return null;
    for (const entry of folderEntries) {
      if (entry.kind !== 'series') continue;
      const idx = entry.episodes.findIndex((ep) => ep.item.id === selectedItem.id);
      if (idx >= 0 && idx + 1 < entry.episodes.length) {
        const next = entry.episodes[idx + 1];
        return {
          item: next.item,
          label: next.episodeCode,
        };
      }
    }
    return null;
  }, [folderEntries, selectedItem]);

  const groupedSections = useMemo(() => {
    const seriesEntries: SeriesFolder[] = [];
    const genreMap = new Map<string, LibraryEntry[]>();

    for (const entry of filteredEntries) {
      if (entry.kind === 'series' && typeFilter === 'ALL') {
        seriesEntries.push(entry);
        continue;
      }
      const genres = getEntryGenres(entry);
      const primaryGenre = genres.length > 0 ? genres[0] : 'Alte titluri';
      const list = genreMap.get(primaryGenre) || [];
      list.push(entry);
      genreMap.set(primaryGenre, list);
    }

    const entries: Array<{ title: string; isSeriesSection?: boolean; items: LibraryEntry[] }> = [];
    if (seriesEntries.length > 0) {
      entries.push({
        title: 'Seriale',
        isSeriesSection: true,
        items: seriesEntries,
      });
    }

    const genrePairs = Array.from(genreMap.entries()).sort((a, b) => {
      if (a[0] === 'Alte titluri') return 1;
      if (b[0] === 'Alte titluri') return -1;
      return b[1].length - a[1].length || compareNamesRo(a[0], b[0]);
    });

    for (const [title, items] of genrePairs) {
      entries.push({ title, items });
    }
    return entries;
  }, [filteredEntries, typeFilter]);

  const activeSeries = useMemo(
    () =>
      openSeriesKey
        ? (folderEntries.find(
            (e): e is SeriesFolder => e.kind === 'series' && e.key === openSeriesKey,
          ) || null)
        : null,
    [folderEntries, openSeriesKey],
  );

  useEffect(() => {
    if (openSeriesKey && !activeSeries) {
      setOpenSeriesKey(null);
      setSeriesSeasonFilter('ALL');
    }
  }, [openSeriesKey, activeSeries]);

  const activeSeriesEpisodes = useMemo(() => {
    if (!activeSeries) return [];
    const q = searchQuery.trim().toLowerCase();
    const scoped = activeSeries.episodes.filter((ep) => {
      if (seriesSeasonFilter !== 'ALL' && ep.season !== seriesSeasonFilter) return false;
      if (!q) return true;
      return (
        ep.item.title.toLowerCase().includes(q) ||
        ep.episodeTitle.toLowerCase().includes(q) ||
        ep.episodeCode.toLowerCase().includes(q) ||
        ep.item.filename.toLowerCase().includes(q)
      );
    });
    return sortSeriesEpisodes(scoped, seriesSortMode);
  }, [activeSeries, seriesSeasonFilter, seriesSortMode, searchQuery]);

  const activeSeriesBySeason = useMemo(() => {
    if (seriesSeasonFilter !== 'ALL' || (seriesSortMode !== 'episode-asc' && seriesSortMode !== 'episode-desc')) {
      return null;
    }
    const groups = new Map<number, SeriesEpisode[]>();
    for (const ep of activeSeriesEpisodes) {
      const list = groups.get(ep.season) || [];
      list.push(ep);
      groups.set(ep.season, list);
    }
    return Array.from(groups.entries());
  }, [activeSeriesEpisodes, seriesSeasonFilter, seriesSortMode]);

  const activeTorrentsCount = useMemo(
    () => torrents.torrents.filter((t) => t.status === 4).length,
    [torrents.torrents],
  );

  const pendingConvertibleCount = useMemo(() => {
    const mp4Set = new Set(
      library.items
        .filter((i) => i.ext.toUpperCase() === 'MP4')
        .map((i) => `${i.folder}/${i.filename.replace(/\.[^.]+$/, '').toLowerCase()}`),
    );
    return library.items.filter((i) => {
      const extUp = i.ext.toUpperCase();
      if (extUp === 'MP4' || extUp === 'WEBM') return false;
      return !mp4Set.has(`${i.folder}/${i.filename.replace(/\.[^.]+$/, '').toLowerCase()}`);
    }).length;
  }, [library.items]);

  const handlePullRefresh = useCallback(async () => {
    if (pullRefreshing) return;
    setPullRefreshing(true);
    const minWait = new Promise((r) => window.setTimeout(r, 450));
    try {
      await Promise.all([
        fetchLibrary(true),
        fetchConvertStatus(),
        fetchTorrents(true),
        minWait,
      ]);
    } finally {
      setPullRefreshing(false);
      setPullDist(0);
    }
  }, [pullRefreshing, fetchLibrary, fetchConvertStatus, fetchTorrents]);

  const handleTouchStartPtr = (e: React.TouchEvent<HTMLDivElement>) => {
    if (
      pullRefreshing ||
      activeTab === 'player' ||
      showAddModal ||
      deleteDialog ||
      e.touches.length !== 1 ||
      window.scrollY > 2
    ) {
      pullStartYRef.current = null;
      pullActiveRef.current = false;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, video, [data-no-ptr="true"]')) {
      pullStartYRef.current = null;
      pullActiveRef.current = false;
      return;
    }
    pullStartYRef.current = e.touches[0].clientY;
    pullStartXRef.current = e.touches[0].clientX;
    pullActiveRef.current = false;
  };

  const handleTouchMovePtr = (e: React.TouchEvent<HTMLDivElement>) => {
    if (pullStartYRef.current === null || pullStartXRef.current === null || pullRefreshing) return;
    if (window.scrollY > 2) {
      pullStartYRef.current = null;
      pullActiveRef.current = false;
      if (pullDist > 0) setPullDist(0);
      return;
    }
    const dy = e.touches[0].clientY - pullStartYRef.current;
    const dx = e.touches[0].clientX - pullStartXRef.current;
    if (!pullActiveRef.current) {
      if (dy > 10 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        pullActiveRef.current = true;
      } else if (dy < -8 || Math.abs(dx) > 14) {
        pullStartYRef.current = null;
        return;
      } else {
        return;
      }
    }
    if (dy > 0) {
      setPullDist(Math.min(92, dy * 0.5));
    } else {
      setPullDist(0);
    }
  };

  const handleTouchEndPtr = () => {
    if (pullActiveRef.current && pullDist >= 54 && !pullRefreshing) {
      setPullDist(54);
      void handlePullRefresh();
    } else if (!pullRefreshing && pullDist > 0) {
      setPullDist(0);
    }
    pullStartYRef.current = null;
    pullStartXRef.current = null;
    pullActiveRef.current = false;
  };

  const handleModalSubmitMagnet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalMagnet.trim()) return;
    setModalBusy(true);
    setModalErr(null);
    try {
      const res = await apiFetch('/api/torrents/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet: modalMagnet.trim(), downloadDir: modalDir }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare Transmission');
      setModalMagnet('');
      setShowAddModal(false);
      handleSwitchTab('torrents');
      void fetchTorrents();
    } catch (err) {
      setModalErr(err instanceof Error ? err.message : 'Nu s-a putut adăuga torrentul');
    } finally {
      setModalBusy(false);
    }
  };

  const handleModalTorrentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setModalBusy(true);
    setModalErr(null);
    try {
      const metainfoBase64 = await fileToBase64(file);
      const res = await apiFetch('/api/torrents/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metainfoBase64, downloadDir: modalDir }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare fișier .torrent');
      setShowAddModal(false);
      handleSwitchTab('torrents');
      void fetchTorrents();
    } catch (err) {
      setModalErr(err instanceof Error ? err.message : 'Eroare la încărcare');
    } finally {
      setModalBusy(false);
      e.target.value = '';
    }
  };

  const existingStorage = library.storage.filter((s) => s.exists && s.totalBytes > 0);

  const toggleEntrySelection = (entry: LibraryEntry) => {
    if (entry.kind === 'series') {
      setSelectedSeriesKeys((prev) =>
        prev.includes(entry.key) ? prev.filter((k) => k !== entry.key) : [...prev, entry.key],
      );
    } else {
      setSelectedMovieIds((prev) =>
        prev.includes(entry.item.id)
          ? prev.filter((id) => id !== entry.item.id)
          : [...prev, entry.item.id],
      );
    }
  };

  const toggleEpisodeSelection = (episodeId: string) => {
    setSelectedEpisodeIds((prev) =>
      prev.includes(episodeId) ? prev.filter((id) => id !== episodeId) : [...prev, episodeId],
    );
  };

  const selectedLibrarySummary = useMemo(() => {
    const videoIdSet = new Set<string>(selectedMovieIds);
    let totalSize = 0;
    let movieCount = 0;
    let seriesCountSel = 0;

    for (const id of selectedMovieIds) {
      const m = library.items.find((i) => i.id === id);
      if (m) {
        movieCount += 1;
        totalSize += m.size;
      }
    }

    const activeSeriesKeys: string[] = [];
    for (const key of selectedSeriesKeys) {
      const s = folderEntries.find((e): e is SeriesFolder => e.kind === 'series' && e.key === key);
      if (s) {
        seriesCountSel += 1;
        activeSeriesKeys.push(s.key);
        for (const ep of s.episodes) {
          if (!videoIdSet.has(ep.item.id)) {
            videoIdSet.add(ep.item.id);
            totalSize += ep.item.size;
          }
        }
      }
    }

    return {
      movieCount,
      seriesCount: seriesCountSel,
      seriesKeys: activeSeriesKeys,
      videoIds: Array.from(videoIdSet),
      totalSize,
    };
  }, [folderEntries, library.items, selectedMovieIds, selectedSeriesKeys]);

  const selectedEpisodeSummary = useMemo(() => {
    if (!activeSeries) return { count: 0, videoIds: [] as string[], totalSize: 0 };
    const selectedSet = new Set(selectedEpisodeIds);
    const matching = activeSeries.episodes.filter((ep) => selectedSet.has(ep.item.id));
    return {
      count: matching.length,
      videoIds: matching.map((ep) => ep.item.id),
      totalSize: matching.reduce((sum, ep) => sum + ep.item.size, 0),
    };
  }, [activeSeries, selectedEpisodeIds]);

  const openDeleteSelectionDialog = () => {
    setDeleteErr(null);
    if (activeSeries) {
      if (selectedEpisodeSummary.count === 0) return;
      setDeleteDialog({
        title: `Șterge ${selectedEpisodeSummary.count} ${selectedEpisodeSummary.count === 1 ? 'episod selectat' : 'episoade selectate'}`,
        subtitle: `${activeSeries.title} · ${formatBytes(selectedEpisodeSummary.totalSize)}`,
        description: `Sigur vrei să ștergi definitiv cele ${selectedEpisodeSummary.count} episoade selectate de pe NAS?`,
        videoIds: selectedEpisodeSummary.videoIds,
      });
      return;
    }

    if (selectedLibrarySummary.videoIds.length === 0) return;
    const parts: string[] = [];
    if (selectedLibrarySummary.seriesCount > 0) {
      parts.push(
        `${selectedLibrarySummary.seriesCount} ${selectedLibrarySummary.seriesCount === 1 ? 'serial' : 'seriale'}`,
      );
    }
    if (selectedLibrarySummary.movieCount > 0) {
      parts.push(
        `${selectedLibrarySummary.movieCount} ${selectedLibrarySummary.movieCount === 1 ? 'film' : 'filme'}`,
      );
    }
    setDeleteDialog({
      title: `Șterge selecția (${parts.join(' + ')})`,
      subtitle: `${selectedLibrarySummary.videoIds.length} fișiere video · ${formatBytes(selectedLibrarySummary.totalSize)}`,
      description: `Sigur vrei să ștergi definitiv toate elementele selectate (${parts.join(' și ')}) împreună cu subtitrările și coperțile lor de pe NAS?`,
      videoIds: selectedLibrarySummary.videoIds,
      seriesKeys: selectedLibrarySummary.seriesKeys,
    });
  };

  const renderEpisodeCard = (ep: SeriesEpisode) => {
    const { item } = ep;
    const prog = getSavedProgress(item.id);
    const pct =
      prog && prog.duration > 0
        ? Math.min(100, Math.round((prog.time / prog.duration) * 100))
        : 0;
    const langs = Array.from(new Set(item.subtitles.map((s) => s.lang.toUpperCase())));
    const displayTitle = ep.episodeTitle || item.title;
    const isEpSelected = selectionMode && selectedEpisodeIds.includes(item.id);

    return (
      <article
        key={item.id}
        onClick={selectionMode ? () => toggleEpisodeSelection(item.id) : undefined}
        className={`flex flex-col justify-between gap-3 rounded-2xl sm:rounded-xl border p-3.5 sm:p-4 transition-colors ${
          selectionMode ? 'cursor-pointer select-none' : ''
        } ${
          isEpSelected
            ? 'border-red-500 bg-red-950/25 ring-2 ring-red-500/60'
            : 'border-white/10 bg-[#131722] hover:border-white/25'
        }`}
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <span className="inline-flex items-center gap-2 font-mono-tabular text-xs font-semibold text-red-400">
              {selectionMode && (
                <span
                  className={`inline-flex h-5 w-5 items-center justify-center rounded-md border ${
                    isEpSelected
                      ? 'border-red-500 bg-red-600 text-white'
                      : 'border-white/30 bg-[#090b10] text-transparent'
                  }`}
                >
                  <Check className="h-3.5 w-3.5" />
                </span>
              )}
              {ep.episodeCode}
            </span>
            <span className="font-mono-tabular text-[11px] text-slate-400">
              {item.ext} · {formatBytes(item.size)}
              {langs.length > 0 ? ` · SUB ${langs.join('/')}` : ' · Fără sub'}
            </span>
          </div>
          <h3
            className="font-display line-clamp-2 text-[15px] font-semibold leading-snug text-slate-100"
            title={item.filename}
          >
            {displayTitle}
          </h3>
          {pct > 2 && pct < 98 && (
            <div className="pt-1">
              <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                <div className="h-full bg-red-600" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/5 pt-2.5">
          <button
            type="button"
            onClick={() => handlePlayItem(item)}
            className="inline-flex min-h-[44px] sm:min-h-[34px] min-w-[112px] flex-1 items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3 py-2 sm:py-1.5 text-xs font-semibold text-white transition-colors active:scale-[0.98] hover:bg-red-500 whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {pct > 2 && pct < 98 ? `Continuă (${pct}%)` : 'Redă'}
          </button>
          {!item.browserPlayable && converterStatus.ffmpegAvailable && (() => {
            const activeForItem =
              converterStatus.activeJob?.videoId === item.id ? converterStatus.activeJob : null;
            const queuedForItem = converterStatus.queue.some((q) => q.videoId === item.id);
            return (
              <button
                type="button"
                disabled={Boolean(activeForItem || queuedForItem)}
                onClick={() => void handleStartConvert(item.id)}
                title="Convertește în MP4 compatibil cu telefon, browser și Smart TV"
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] px-3 sm:px-2.5 py-2 sm:py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-70 whitespace-nowrap"
              >
                <FileVideo className="h-3.5 w-3.5 text-amber-400" />
                {activeForItem
                  ? `${activeForItem.progress}%`
                  : queuedForItem
                    ? 'Coadă'
                    : 'MP4'}
              </button>
            );
          })()}
          <button
            type="button"
            onClick={() => handleOpenItemSubtitles(item)}
            aria-label={`Subtitrări pentru ${ep.episodeCode}`}
            className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5"
          >
            <Subtitles className="h-3.5 w-3.5 text-red-400" />
            Sub
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openDeleteMovieDialog(item);
            }}
            aria-label={`Șterge ${ep.episodeCode}`}
            title="Șterge episodul de pe NAS"
            className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] text-slate-400 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </article>
    );
  };

  const renderPosterCard = (entry: LibraryEntry) => {
    const isSeries = entry.kind === 'series';
    const title = isSeries ? entry.title : entry.item.title;
    const posterUrl = isSeries ? entry.posterUrl : entry.item.posterUrl;
    const year = isSeries ? entry.year : entry.item.year;
    const rating = isSeries ? entry.rating : entry.item.rating;
    const pct = isSeries
      ? entry.resumePercent
      : (() => {
          const prog = getSavedProgress(entry.item.id);
          return prog && prog.duration > 0
            ? Math.min(100, Math.round((prog.time / prog.duration) * 100))
            : 0;
        })();
    const langs = isSeries
      ? entry.subtitledCount > 0
        ? [`${entry.subtitledCount}/${entry.episodes.length} SUB`]
        : []
      : Array.from(new Set(entry.item.subtitles.map((s) => `SUB ${s.lang.toUpperCase()}`)));

    const isSelected =
      selectionMode &&
      (isSeries ? selectedSeriesKeys.includes(entry.key) : selectedMovieIds.includes(entry.item.id));

    const handlePrimary = () => {
      if (selectionMode) {
        toggleEntrySelection(entry);
        return;
      }
      if (isSeries) {
        setOpenSeriesKey(entry.key);
        setSeriesSeasonFilter('ALL');
        setSeriesSortMode('episode-asc');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        handlePlayItem(entry.item);
      }
    };

    return (
      <article
        key={isSeries ? `series-${entry.key}` : `movie-${entry.item.id}`}
        className="group relative w-[148px] sm:w-[172px] lg:w-[186px] shrink-0 snap-start space-y-2"
      >
        <div
          className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl border bg-[#131722] transition-transform duration-200 ${
            isSelected
              ? 'border-red-500 ring-2 ring-red-500 scale-[0.98]'
              : 'border-white/10 group-hover:scale-[1.03] group-hover:border-white/30'
          }`}
        >
          <button
            type="button"
            onClick={handlePrimary}
            className="block h-full w-full text-left focus:outline-none"
            aria-label={
              selectionMode
                ? `Selectează ${title}`
                : isSeries
                  ? `Deschide serialul ${title}`
                  : `Redă filmul ${title}`
            }
          >
            {posterUrl && !brokenPosters[posterUrl] ? (
              <img
                src={withMediaToken(posterUrl)}
                alt={title}
                loading="lazy"
                decoding="async"
                onError={() =>
                  setBrokenPosters((prev) => (posterUrl ? { ...prev, [posterUrl]: true } : prev))
                }
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#191f2e] via-[#10141f] to-[#090b10] p-3 text-center">
                {isSeries ? (
                  <Tv className="h-8 w-8 text-red-500/80" />
                ) : (
                  <Film className="h-8 w-8 text-slate-500" />
                )}
                <span className="font-display line-clamp-3 text-xs font-semibold text-slate-200">
                  {title}
                </span>
              </div>
            )}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-black/20 opacity-75 transition-opacity group-hover:opacity-95" />
          </button>

          {selectionMode ? (
            <button
              type="button"
              onClick={handlePrimary}
              aria-label={isSelected ? `Deselectează ${title}` : `Selectează ${title}`}
              className={`absolute left-2.5 top-2.5 flex h-7 w-7 items-center justify-center rounded-full border-2 shadow-lg transition-colors ${
                isSelected
                  ? 'border-red-400 bg-red-600 text-white'
                  : 'border-white/80 bg-black/70 text-transparent hover:border-white'
              }`}
            >
              <Check className="h-4 w-4" />
            </button>
          ) : (
            <>
              {/* Subtle center Play button on hover/focus */}
              <button
                type="button"
                onClick={() =>
                  isSeries ? handlePlayItem(entry.resumeEpisode.item) : handlePlayItem(entry.item)
                }
                aria-label={isSeries ? `Redă ${entry.resumeEpisode.episodeCode}` : `Redă ${title}`}
                className="absolute left-1/2 top-1/2 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-red-600/95 text-white opacity-0 shadow-lg transition-all group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-red-500"
              >
                <Play className="h-5 w-5 fill-current pl-0.5" />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isSeries) {
                    openDeleteSeriesDialog(entry);
                  } else {
                    openDeleteMovieDialog(entry.item);
                  }
                }}
                aria-label={isSeries ? `Șterge serialul ${title}` : `Șterge filmul ${title}`}
                title={isSeries ? 'Șterge tot serialul de pe NAS' : 'Șterge filmul de pe NAS'}
                className="absolute left-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg bg-black/75 text-slate-200 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-red-600 hover:text-white"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>

              {!isSeries && (
                <button
                  type="button"
                  onClick={() => handleOpenItemSubtitles(entry.item)}
                  aria-label={`Subtitrări ${title}`}
                  className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg bg-black/75 text-slate-200 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-red-600 hover:text-white"
                >
                  <Subtitles className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}

          {pct > 2 && pct < 98 && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
              <div className="h-full bg-red-600" style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>

        <div className="space-y-0.5 px-0.5">
          <button
            type="button"
            onClick={handlePrimary}
            className="font-display block w-full truncate text-left text-xs sm:text-sm font-semibold text-slate-100 hover:text-white"
            title={title}
          >
            {title}
          </button>
          <p className="font-mono-tabular truncate text-[11px] text-slate-400">
            {[
              isSeries ? `${entry.episodes.length} ep.` : '',
              year ? String(year) : '',
              langs[0] || '',
            ]
              .filter(Boolean)
              .join(' · ')}
            {typeof rating === 'number' && rating > 0 && (
              <span className="ml-1 inline-flex items-center gap-0.5 text-amber-400">
                · ★ {rating.toFixed(1)}
              </span>
            )}
          </p>
        </div>
      </article>
    );
  };

  const renderCarouselSection = (sectionTitle: string, entries: LibraryEntry[], sectionKey: string) => {
    const scrollRow = (dir: -1 | 1) => {
      const container = document.getElementById(`carousel-${sectionKey}`);
      if (!container) return;
      container.scrollBy({ left: dir * Math.max(320, container.clientWidth * 0.78), behavior: 'smooth' });
    };

    return (
      <section key={sectionKey} className="group/row space-y-2.5">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-base sm:text-lg font-semibold tracking-tight text-slate-100">
            {sectionTitle}
          </h2>
          <span className="font-mono-tabular text-xs text-slate-500">
            {entries.length} {entries.length === 1 ? 'titlu' : 'titluri'}
          </span>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => scrollRow(-1)}
            aria-label={`Derulează stânga ${sectionTitle}`}
            className="hidden md:flex absolute left-1 top-[36%] z-20 h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/75 text-white opacity-0 shadow-lg backdrop-blur transition-opacity group-hover/row:opacity-100 hover:bg-red-600"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>

          <div
            id={`carousel-${sectionKey}`}
            className="-mx-4 px-4 sm:mx-0 sm:px-0 flex gap-3 sm:gap-4 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-2"
          >
            {entries.map((entry) => renderPosterCard(entry))}
          </div>

          <button
            type="button"
            onClick={() => scrollRow(1)}
            aria-label={`Derulează dreapta ${sectionTitle}`}
            className="hidden md:flex absolute right-1 top-[36%] z-20 h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/75 text-white opacity-0 shadow-lg backdrop-blur transition-opacity group-hover/row:opacity-100 hover:bg-red-600"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      </section>
    );
  };

  const renderSeriesCard = (series: SeriesFolder) => {
    const isSeriesSelected = selectionMode && selectedSeriesKeys.includes(series.key);
    const handleOpenFolder = () => {
      if (selectionMode) {
        setSelectedSeriesKeys((prev) =>
          prev.includes(series.key)
            ? prev.filter((k) => k !== series.key)
            : [...prev, series.key],
        );
        return;
      }
      setOpenSeriesKey(series.key);
      setSeriesSeasonFilter('ALL');
      setSeriesSortMode('episode-asc');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    return (
      <article
        key={series.key}
        onClick={selectionMode ? handleOpenFolder : undefined}
        className={`cv-card flex gap-3 sm:gap-4 rounded-2xl sm:rounded-xl border p-3.5 sm:p-4 transition-colors ${
          selectionMode ? 'cursor-pointer select-none' : ''
        } ${
          isSeriesSelected
            ? 'border-red-500 bg-red-950/25 ring-2 ring-red-500/60'
            : 'border-white/10 bg-[#131722] hover:border-red-500/40'
        }`}
      >
        <button
          type="button"
          onClick={handleOpenFolder}
          className="relative h-[116px] w-[78px] sm:h-32 sm:w-[86px] shrink-0 overflow-hidden rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] text-left"
          title={selectionMode ? `Selectează ${series.title}` : `Deschide folderul ${series.title}`}
        >
          {series.posterUrl && !brokenPosters[series.posterUrl] ? (
            <img
              src={withMediaToken(series.posterUrl)}
              alt={series.title}
              loading="lazy"
              decoding="async"
              onError={() =>
                setBrokenPosters((prev) =>
                  series.posterUrl ? { ...prev, [series.posterUrl]: true } : prev,
                )
              }
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-red-400/80">
              <FolderOpen className="h-7 w-7" />
              <span className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Serial
              </span>
            </div>
          )}
          {selectionMode && (
            <span
              className={`absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 shadow ${
                isSeriesSelected
                  ? 'border-red-400 bg-red-600 text-white'
                  : 'border-white/80 bg-black/75 text-transparent'
              }`}
            >
              <Check className="h-3.5 w-3.5" />
            </span>
          )}
        </button>

        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-red-400">
              <FolderOpen className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                Serial · {series.seasons.length}{' '}
                {series.seasons.length === 1 ? 'sezon' : 'sezoane'} · {series.episodes.length}{' '}
                {series.episodes.length === 1 ? 'episod' : 'episoade'}
              </span>
            </div>
            <h3
              onClick={selectionMode ? undefined : handleOpenFolder}
              className="font-display cursor-pointer line-clamp-2 text-[15px] sm:text-base font-semibold leading-snug text-slate-100 hover:text-white"
            >
              {series.title}
            </h3>
            {(series.year || series.rating || series.genres.length > 0) && (
              <p className="truncate text-xs text-slate-300">
                {[
                  series.year ? String(series.year) : '',
                  series.genres.slice(0, 3).join(', ') || '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                {typeof series.rating === 'number' && series.rating > 0 && (
                  <span className="font-mono-tabular ml-1.5 inline-flex items-center gap-0.5 text-amber-400">
                    · <Star className="h-3 w-3 fill-amber-400 text-amber-400" />{' '}
                    {series.rating.toFixed(1)}
                  </span>
                )}
              </p>
            )}
            <p className="font-mono-tabular truncate text-xs text-slate-400">
              {formatBytes(series.totalSize)}
              {series.subtitledCount > 0
                ? ` · ${series.subtitledCount}/${series.episodes.length} cu sub`
                : ' · Fără sub'}
            </p>
            {series.resumePercent > 2 && series.resumePercent < 98 && (
              <div className="pt-1">
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-red-600"
                    style={{ width: `${series.resumePercent}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/5 pt-2.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenFolder();
              }}
              className="inline-flex min-h-[44px] sm:min-h-[34px] min-w-[116px] flex-1 items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3 py-2 sm:py-1.5 text-xs font-semibold text-white transition-colors active:scale-[0.98] hover:bg-red-500 whitespace-nowrap"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Deschide ({series.episodes.length})
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePlayItem(series.resumeEpisode.item);
              }}
              title={`Redă ${series.resumeEpisode.episodeCode}`}
              className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5 fill-current text-red-500" />
              {series.resumePercent > 2 && series.resumePercent < 98
                ? `${series.resumeEpisode.episodeCode} (${series.resumePercent}%)`
                : series.resumeEpisode.episodeCode}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openDeleteSeriesDialog(series);
              }}
              aria-label={`Șterge tot serialul ${series.title}`}
              title="Șterge tot folderul serialului de pe NAS"
              className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] text-slate-400 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </article>
    );
  };

  const renderMovieCard = (item: MediaItem, showFolderInMeta = false) => {
    const prog = getSavedProgress(item.id);
    const pct =
      prog && prog.duration > 0
        ? Math.min(100, Math.round((prog.time / prog.duration) * 100))
        : 0;
    const langs = Array.from(new Set(item.subtitles.map((s) => s.lang.toUpperCase())));
    const isMovieSelected = selectionMode && selectedMovieIds.includes(item.id);

    return (
      <article
        key={item.id}
        onClick={
          selectionMode
            ? () =>
                setSelectedMovieIds((prev) =>
                  prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id],
                )
            : undefined
        }
        className={`cv-card flex gap-3 sm:gap-4 rounded-2xl sm:rounded-xl border p-3.5 sm:p-4 transition-colors ${
          selectionMode ? 'cursor-pointer select-none' : ''
        } ${
          isMovieSelected
            ? 'border-red-500 bg-red-950/25 ring-2 ring-red-500/60'
            : 'border-white/10 bg-[#131722] hover:border-white/25'
        }`}
      >
        <div className="relative h-[116px] w-[78px] sm:h-32 sm:w-[86px] shrink-0 overflow-hidden rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10]">
          {item.posterUrl && !brokenPosters[item.posterUrl] ? (
            <img
              src={withMediaToken(item.posterUrl)}
              alt={item.title}
              loading="lazy"
              decoding="async"
              onError={() =>
                setBrokenPosters((prev) =>
                  item.posterUrl ? { ...prev, [item.posterUrl]: true } : prev,
                )
              }
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-slate-600">
              <Film className="h-7 w-7" />
            </div>
          )}
          {selectionMode && (
            <span
              className={`absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 shadow ${
                isMovieSelected
                  ? 'border-red-400 bg-red-600 text-white'
                  : 'border-white/80 bg-black/75 text-transparent'
              }`}
            >
              <Check className="h-3.5 w-3.5" />
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div className="space-y-1.5">
            <h3
              className="font-display line-clamp-2 text-[15px] sm:text-base font-semibold leading-snug text-slate-100"
              title={item.filename}
            >
              {item.title}
            </h3>
            {(item.year || item.rating || (item.genres && item.genres.length > 0)) && (
              <p className="truncate text-xs text-slate-300">
                {[
                  item.year ? String(item.year) : '',
                  item.genres?.slice(0, 3).join(', ') || '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                {typeof item.rating === 'number' && item.rating > 0 && (
                  <span className="font-mono-tabular ml-1.5 inline-flex items-center gap-0.5 text-amber-400">
                    · <Star className="h-3 w-3 fill-amber-400 text-amber-400" /> {item.rating.toFixed(1)}
                  </span>
                )}
              </p>
            )}
            <p className="font-mono-tabular truncate text-xs text-slate-400">
              {item.ext} · {formatBytes(item.size)}
              {showFolderInMeta ? ` · ${item.folder}` : ''}
              {langs.length > 0 ? ` · SUB ${langs.join('/')}` : ' · Fără sub'}
            </p>

            {pct > 2 && pct < 98 && (
              <div className="pt-1">
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-red-600"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 pt-2.5 border-t border-white/5">
            <button
              type="button"
              onClick={() => handlePlayItem(item)}
              className="inline-flex min-h-[44px] sm:min-h-[34px] min-w-[112px] flex-1 items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3 py-2 sm:py-1.5 text-xs font-semibold text-white transition-colors active:scale-[0.98] hover:bg-red-500 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {pct > 2 && pct < 98 ? `Continuă (${pct}%)` : 'Redă'}
            </button>
            {!item.browserPlayable && converterStatus.ffmpegAvailable && (() => {
              const activeForItem =
                converterStatus.activeJob?.videoId === item.id ? converterStatus.activeJob : null;
              const queuedForItem = converterStatus.queue.some((q) => q.videoId === item.id);
              return (
                <button
                  type="button"
                  disabled={Boolean(activeForItem || queuedForItem)}
                  onClick={() => void handleStartConvert(item.id)}
                  title="Convertește în MP4 compatibil cu telefon, browser și Smart TV"
                  className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] px-3 sm:px-2.5 py-2 sm:py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-70 whitespace-nowrap"
                >
                  <FileVideo className="h-3.5 w-3.5 text-amber-400" />
                  {activeForItem
                    ? `${activeForItem.progress}%`
                    : queuedForItem
                      ? 'Coadă'
                      : 'MP4'}
                </button>
              );
            })()}
            <button
              type="button"
              onClick={() => handleOpenItemSubtitles(item)}
              aria-label={`Subtitrări pentru ${item.title}`}
              className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5"
            >
              <Subtitles className="h-3.5 w-3.5 text-red-400" />
              Sub
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openDeleteMovieDialog(item);
              }}
              aria-label={`Șterge ${item.title}`}
              title="Șterge filmul de pe NAS"
              className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] text-slate-400 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </article>
    );
  };

  const renderLibraryEntry = (entry: LibraryEntry, showFolderInMeta = false) =>
    entry.kind === 'series'
      ? renderSeriesCard(entry)
      : renderMovieCard(entry.item, showFolderInMeta);

  if (authChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090b10] text-slate-300">
        <div className="flex items-center gap-2.5 text-sm">
          <RefreshCw className="h-4 w-4 animate-spin text-red-500" />
          <span>Se verifică accesul privat CineNAS...</span>
        </div>
      </div>
    );
  }

  if (authError && !authStatus) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090b10] px-4 text-slate-100">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-red-500/30 bg-[#131722] p-6 text-center shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-500/15 text-red-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="font-display text-lg font-semibold text-slate-100">
            Nu s-a putut conecta la NAS
          </h1>
          <p className="text-sm leading-relaxed text-slate-300">{authError}</p>
          <button
            type="button"
            onClick={() => void checkAuthStatus()}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-500"
          >
            <RefreshCw className="h-4 w-4" />
            Reîncearcă conexiunea
          </button>
        </div>
      </div>
    );
  }

  if (authStatus?.blockedExternalUnsecured) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090b10] px-4 text-slate-100">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-red-500/30 bg-[#131722] p-6 text-center shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-500/15 text-red-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="font-display text-xl font-semibold text-slate-100">
            Acces extern blocat temporar
          </h1>
          <p className="text-sm leading-relaxed text-slate-300">
            Pentru siguranța NAS-ului tău, accesul din exterior este blocat până setezi un{' '}
            <strong className="text-white">utilizator și o parolă</strong> din rețeaua locală de acasă (Setări → Server Privat).
          </p>
        </div>
      </div>
    );
  }

  if (authStatus?.passwordEnabled && !authStatus.authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090b10] px-4 text-slate-100">
        <form
          onSubmit={handleLoginSubmit}
          className="w-full max-w-sm space-y-5 rounded-2xl border border-white/10 bg-[#131722] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-600 text-white shrink-0">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-slate-100">
                CineNAS Privat
              </h1>
              <p className="text-xs text-slate-400">
                Introdu utilizatorul și parola pentru a intra pe server.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Utilizator
              </label>
              <input
                type="text"
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                autoComplete="username"
                placeholder="ex: catalin"
                required
                className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#090b10] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Parolă
              </label>
              <input
                type="password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="••••••"
                required
                className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#090b10] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
              />
            </div>

            <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2.5 text-xs text-slate-300 select-none">
              <input
                type="checkbox"
                checked={loginRememberMe}
                onChange={(e) => setLoginRememberMe(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-[#090b10] accent-red-600 shrink-0"
              />
              <span>Ține-mă minte pe acest dispozitiv (30 zile)</span>
            </label>
          </div>

          {loginErr && (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-300">
              {loginErr}
            </p>
          )}

          <button
            type="submit"
            disabled={loginBusy || !loginUsername.trim() || !loginPassword}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-500 disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            {loginBusy ? 'Se verifică...' : 'Intră în CineNAS'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen bg-[#090b10] text-slate-100"
      onTouchStart={handleTouchStartPtr}
      onTouchMove={handleTouchMovePtr}
      onTouchEnd={handleTouchEndPtr}
      onTouchCancel={handleTouchEndPtr}
    >
      {/* Mobile Pull-to-Refresh indicator */}
      {(pullDist > 0 || pullRefreshing) && (
        <div
          className="pointer-events-none fixed left-1/2 top-2 z-50 -translate-x-1/2 transition-transform duration-150 md:hidden"
          style={{
            transform: `translate(-50%, ${Math.max(0, pullDist - 12)}px)`,
          }}
        >
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-[#131722]/95 px-3.5 py-2 text-xs font-medium text-slate-100 shadow-2xl backdrop-blur">
            <RefreshCw
              className={`h-3.5 w-3.5 text-red-500 ${
                pullRefreshing ? 'animate-spin' : ''
              }`}
              style={
                pullRefreshing
                  ? undefined
                  : { transform: `rotate(${Math.min(360, pullDist * 5)}deg)` }
              }
            />
            <span>
              {pullRefreshing
                ? 'Se actualizează...'
                : pullDist >= 54
                  ? 'Eliberează pentru refresh'
                  : 'Trage pentru refresh'}
            </span>
          </div>
        </div>
      )}
      {/* Top Bar: 3 clean zones (Brand — Nav — Actions) */}
      <header className="border-b border-white/10 bg-[#090b10]/95 backdrop-blur md:sticky md:top-0 md:z-30">
        <div className="mx-auto flex h-14 sm:h-16 max-w-7xl items-center justify-between gap-3 sm:gap-8 px-4 sm:px-6">
          {/* Brand */}
          <button
            type="button"
            onClick={() => handleSwitchTab('library')}
            className="flex min-h-[44px] items-center gap-2.5 text-left whitespace-nowrap shrink-0"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-600 text-white shadow-sm">
              <Film className="h-4 w-4" />
            </div>
            <span className="font-display text-lg font-extrabold tracking-tight text-white">
              Cine<span className="text-red-500">NAS</span>
            </span>
          </button>

          {/* Desktop navigation links */}
          <nav className="hidden md:flex items-center gap-6">
            {NAV_ITEMS.map((nav) => {
              const active = activeTab === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => handleSwitchTab(nav.id)}
                  className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'border-red-600 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {nav.label}
                </button>
              );
            })}
          </nav>

          {/* Right actions */}
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            {authStatus?.passwordEnabled && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                aria-label="Blochează / Deconectare"
                title="Blochează CineNAS"
                className="inline-flex h-11 sm:h-9 items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 text-xs font-medium text-slate-300 hover:bg-white/5 hover:text-white whitespace-nowrap"
              >
                <LogOut className="h-4 w-4 text-red-400" />
                <span className="hidden sm:inline">Ieșire</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleSwitchTab('settings')}
              aria-label="Setări NAS"
              className={`md:hidden inline-flex h-11 w-11 items-center justify-center rounded-xl border transition-colors ${
                activeTab === 'settings'
                  ? 'border-red-500/40 bg-red-500/15 text-red-400'
                  : 'border-white/10 bg-[#131722] text-slate-300 hover:text-white'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setModalErr(null);
                setShowAddModal(true);
              }}
              className="inline-flex h-11 sm:h-9 items-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 text-xs sm:text-sm font-semibold text-white transition-colors hover:bg-red-500 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">Adaugă Torrent</span>
              <span className="sm:hidden">Torrent</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 pt-5 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-6 sm:pt-7 md:pb-12">
        {activeTab === 'library' && (
          <div className="space-y-6">
            {/* Compact Cinema Header + Storage + Tools */}
            <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div>
                <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-white">
                  Streaming NAS
                </h1>
                <p className="mt-0.5 text-xs sm:text-sm text-slate-400">
                  {library.items.length > 0
                    ? `${library.items.length} fișiere indexate · subtitrări salvate automat`
                    : 'Streaming direct cu subtitrări română/engleză și sincronizare live.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                {existingStorage.map((st) => (
                  <div
                    key={st.path}
                    className="flex min-h-[38px] sm:min-h-[34px] items-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-xs"
                  >
                    <HardDrive className="h-3.5 w-3.5 text-red-400 shrink-0" />
                    <span className="font-medium text-slate-200">{st.label}</span>
                    <span className="font-mono-tabular text-slate-400">
                      {formatBytes(st.freeBytes)} liber
                      <span className="hidden sm:inline"> / {formatBytes(st.totalBytes)}</span>
                    </span>
                  </div>
                ))}
                {library.items.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={enriching}
                      onClick={() => void handleEnrichLibrary()}
                      className="inline-flex min-h-[44px] sm:min-h-[34px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/15 bg-[#131722] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 disabled:opacity-50 whitespace-nowrap"
                    >
                      <ImagePlus className="h-3.5 w-3.5 text-red-400" />
                      {enriching ? 'Se caută coperți...' : 'Coperți & Genuri'}
                    </button>
                    <button
                      type="button"
                      disabled={enriching}
                      title="Re-caută și corectează toate coperțile după numele exact al filmelor"
                      onClick={() => void handleEnrichLibrary({ force: true })}
                      className="inline-flex min-h-[44px] sm:min-h-[34px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/10 disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 text-amber-400 ${enriching ? 'animate-spin' : ''}`} />
                      Re-verifică toate
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void fetchLibrary(true)}
                  className="inline-flex min-h-[44px] sm:min-h-[34px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${libraryLoading ? 'animate-spin' : ''}`} />
                  Scanează
                </button>
              </div>
            </div>

            {enrichMsg && (
              <p className="text-xs font-medium text-emerald-400">{enrichMsg}</p>
            )}
            {deleteFeedback && (
              <p className="text-xs font-medium text-emerald-400">{deleteFeedback}</p>
            )}

            {/* Smart Auto-Detect MKV / AVI -> MP4 Converter Banner & Selector */}
            {(pendingConvertibleCount > 0 || converterStatus.activeJob || converterStatus.queue.length > 0 || convertError || convertFeedback) && (
              <div className="space-y-3 rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-4">
                {pendingConvertibleCount > 0 && (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-slate-100">
                        {pendingConvertibleCount}{' '}
                        {pendingConvertibleCount === 1
                          ? 'fișier video non-MP4 detectat'
                          : 'fișiere video non-MP4 detectate'}{' '}
                        (.mkv / .avi / .mov)
                      </div>
                      {converterStatus.ffmpegAvailable ? (
                        <p className="text-xs text-slate-400">
                          Modul rapid păstrează video-ul H.264/HEVC și transformă doar audio în AAC (1–2 min pe NAS).
                        </p>
                      ) : (
                        <p className="text-xs text-slate-400">
                          Pentru conversie automată pe NAS instalează o singură dată pe SSH:{' '}
                          <code className="text-slate-200">apt-get update && apt-get install -y ffmpeg</code>
                        </p>
                      )}
                    </div>
                    {converterStatus.ffmpegAvailable ? (
                      <button
                        type="button"
                        onClick={() => void handleOpenConvertPanel()}
                        className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 whitespace-nowrap shrink-0"
                      >
                        <FileVideo className="h-4 w-4" />
                        {showConvertPanel
                          ? 'Ascunde lista'
                          : `Detectează și alege (${pendingConvertibleCount})`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void fetchConvertStatus()}
                        className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className="h-3.5 w-3.5 text-red-400" />
                        Verifică ffmpeg
                      </button>
                    )}
                  </div>
                )}

                {showConvertPanel && (
                  <div className="space-y-3 rounded-xl border border-white/10 bg-[#090b10] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedConvertIds(
                              convertCandidates
                                .filter((c) => !c.isActive && !c.isQueued)
                                .map((c) => c.id),
                            )
                          }
                          className="min-h-[36px] rounded-lg border border-white/15 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                        >
                          Selectează toate ({convertCandidates.filter((c) => !c.isActive && !c.isQueued).length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedConvertIds([])}
                          className="min-h-[36px] rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-400 hover:bg-white/5 hover:text-slate-200"
                        >
                          Deselectează
                        </button>
                        <button
                          type="button"
                          disabled={convertCandidatesLoading}
                          onClick={() => void loadConvertCandidates(false)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/5 disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${convertCandidatesLoading ? 'animate-spin' : ''}`} />
                          Re-scanează codec-uri
                        </button>
                      </div>

                      <select
                        aria-label="Mod conversie"
                        value={convertModeChoice}
                        onChange={(e) => setConvertModeChoice(e.target.value as 'auto' | 'transcode')}
                        className="min-h-[36px] rounded-lg border border-white/15 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 focus:border-red-500 focus:outline-none"
                      >
                        <option value="auto">Rapid / Auto (recomandat NAS)</option>
                        <option value="transcode">H.264 720p (compatibilitate maximă)</option>
                      </select>
                    </div>

                    {convertCandidatesLoading ? (
                      <div className="flex items-center gap-2 py-6 text-xs text-slate-400 justify-center">
                        <RefreshCw className="h-4 w-4 animate-spin text-red-500" />
                        <span>Se analizează codec-urile cu ffprobe...</span>
                      </div>
                    ) : convertCandidates.length === 0 ? (
                      <p className="py-4 text-center text-xs text-slate-400">
                        Toate fișierele au deja variantă MP4.
                      </p>
                    ) : (
                      <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                        {convertCandidates.map((cand) => {
                          const disabled = cand.isActive || cand.isQueued;
                          const checked = selectedConvertIds.includes(cand.id);
                          return (
                            <label
                              key={cand.id}
                              className={`flex items-start gap-3 rounded-lg border p-2.5 text-xs transition-colors ${
                                disabled
                                  ? 'border-white/5 bg-white/[0.02] opacity-60'
                                  : checked
                                    ? 'cursor-pointer border-red-500/50 bg-red-950/20'
                                    : 'cursor-pointer border-white/10 bg-[#131722] hover:border-white/25'
                              }`}
                            >
                              <input
                                type="checkbox"
                                disabled={disabled}
                                checked={checked}
                                onChange={() =>
                                  setSelectedConvertIds((prev) =>
                                    prev.includes(cand.id)
                                      ? prev.filter((id) => id !== cand.id)
                                      : [...prev, cand.id],
                                  )
                                }
                                className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#090b10] accent-red-600 shrink-0"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-medium text-slate-100 break-all">
                                    {cand.filename}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                                      cand.isActive
                                        ? 'bg-red-500/20 text-red-300'
                                        : cand.isQueued
                                          ? 'bg-white/10 text-slate-300'
                                          : cand.recommendedMode === 'remux'
                                            ? 'bg-emerald-500/15 text-emerald-300'
                                            : 'bg-amber-500/15 text-amber-300'
                                    }`}
                                  >
                                    {cand.isActive
                                      ? 'Activ'
                                      : cand.isQueued
                                        ? 'În coadă'
                                        : cand.recommendedMode === 'remux'
                                          ? 'Remux rapid'
                                          : 'H.264 720p'}
                                  </span>
                                </div>
                                <div className="font-mono-tabular text-[11px] text-slate-400">
                                  {cand.ext} · {formatBytes(cand.size)}
                                  {cand.width > 0 && cand.height > 0 ? ` · ${cand.width}×${cand.height}` : ''}
                                  {cand.durationSec > 0 ? ` · ${formatDurationCompact(cand.durationSec)}` : ''}
                                </div>
                                <p className="text-[11px] text-slate-400">{cand.reason}</p>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex flex-col gap-3 border-t border-white/10 pt-3 sm:flex-row sm:items-center sm:justify-between">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300 select-none">
                        <input
                          type="checkbox"
                          checked={deleteOriginalAfterConvert}
                          onChange={(e) => setDeleteOriginalAfterConvert(e.target.checked)}
                          className="h-4 w-4 rounded border-white/20 bg-[#090b10] accent-red-600 shrink-0"
                        />
                        <span>Șterge originalul după conversie reușită</span>
                      </label>
                      <button
                        type="button"
                        disabled={selectedConvertIds.length === 0}
                        onClick={() => void handleConvertSelected()}
                        className="inline-flex min-h-[42px] sm:min-h-[36px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 whitespace-nowrap"
                      >
                        <FileVideo className="h-4 w-4" />
                        Convertește selectate ({selectedConvertIds.length})
                      </button>
                    </div>
                  </div>
                )}

                {converterStatus.activeJob && (
                  <div className="space-y-2 border-t border-white/10 pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-semibold text-red-400">
                          {converterStatus.activeJob.status === 'probing'
                            ? 'Se analizează fișierul:'
                            : converterStatus.activeJob.mode === 'remux'
                              ? 'Remux rapid MP4 (fără re-encodare video):'
                              : 'Conversie MP4 (H.264 720p + AAC):'}
                        </span>{' '}
                        <span className="font-medium text-slate-100 break-all">
                          {converterStatus.activeJob.sourceFilename}
                        </span>
                        {(converterStatus.activeJob.videoCodec || converterStatus.activeJob.audioCodec) && (
                          <span className="ml-2 font-mono-tabular text-[11px] text-slate-400">
                            [{(converterStatus.activeJob.videoCodec || '?').toUpperCase()} + {(converterStatus.activeJob.audioCodec || '?').toUpperCase()}]
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono-tabular text-slate-200">
                          {converterStatus.activeJob.progress}%
                          {converterStatus.activeJob.speed ? ` · ${converterStatus.activeJob.speed}` : ''}
                          {converterStatus.activeJob.outTimeSec
                            ? ` · ${formatDurationCompact(converterStatus.activeJob.outTimeSec)}${converterStatus.activeJob.durationSec ? `/${formatDurationCompact(converterStatus.activeJob.durationSec)}` : ''}`
                            : ''}
                          {converterStatus.activeJob.etaSec && converterStatus.activeJob.etaSec > 0
                            ? ` · ~${formatDurationCompact(converterStatus.activeJob.etaSec)} rămas`
                            : ''}
                          {converterStatus.queue.length > 0 ? ` · +${converterStatus.queue.length} în coadă` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCancelConvert(converterStatus.activeJob!.id)}
                          className="min-h-[40px] sm:min-h-[30px] rounded-xl sm:rounded-lg border border-white/10 px-3 py-1 text-xs text-slate-300 hover:bg-white/10 hover:text-white"
                        >
                          Oprește
                        </button>
                      </div>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full transition-all ${
                          converterStatus.activeJob.mode === 'remux' ? 'bg-emerald-500' : 'bg-red-600'
                        }`}
                        style={{ width: `${Math.max(4, converterStatus.activeJob.progress)}%` }}
                      />
                    </div>
                    {converterStatus.activeJob.mode === 'transcode' &&
                      converterStatus.activeJob.speed &&
                      parseFloat(converterStatus.activeJob.speed) > 0 &&
                      parseFloat(converterStatus.activeJob.speed) < 0.25 && (
                        <p className="text-[11px] text-amber-300/90">
                          Viteză mică pe procesorul NAS-ului pentru re-encodare video. Dacă fișierul e H.264/HEVC, apasă „Oprește” și alege modul „Rapid / Auto”.
                        </p>
                      )}
                  </div>
                )}

                {convertFeedback && !converterStatus.activeJob && (
                  <p className="text-xs font-medium text-emerald-400">{convertFeedback}</p>
                )}
                {convertError && (
                  <div className="flex items-start justify-between gap-2 text-xs font-medium text-red-400">
                    <span className="break-words">{convertError}</span>
                    <button
                      type="button"
                      onClick={() => setConvertError(null)}
                      aria-label="Închide mesajul"
                      className="rounded p-1 text-red-300 hover:bg-white/10 shrink-0"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Active Series Folder View OR Netflix Library Overview */}
            {activeSeries ? (
              <div className="space-y-5">
                {/* Series Folder Header */}
                <div className="flex flex-col gap-4 rounded-2xl sm:rounded-xl border border-white/15 bg-[#131722] p-4 sm:p-5">
                  <div className="flex flex-col gap-2.5 border-b border-white/10 pb-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenSeriesKey(null);
                        setSeriesSeasonFilter('ALL');
                        exitSelectionMode();
                      }}
                      className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center sm:justify-start gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5"
                    >
                      <ArrowLeft className="h-3.5 w-3.5 text-red-400" />
                      Înapoi la bibliotecă
                    </button>

                    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                      <button
                        type="button"
                        onClick={() => {
                          setSeriesSubSourceInput((prev) => prev || activeSeries.title);
                          setShowSeriesSubPanel((v) => !v);
                          setShowSeriesCoverSearch(false);
                        }}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/35 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/15"
                      >
                        <Subtitles className="h-3.5 w-3.5" />
                        Subtitrări serial
                      </button>
                      <button
                        type="button"
                        disabled={enriching}
                        onClick={() => {
                          setSeriesCoverInput(activeSeries.title);
                          setShowSeriesCoverSearch((v) => !v);
                          setShowSeriesSubPanel(false);
                        }}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
                      >
                        <ImagePlus className="h-3.5 w-3.5 text-red-400" />
                        Caută copertă
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (selectionMode) {
                            exitSelectionMode();
                          } else {
                            setSelectionMode(true);
                            setSelectedEpisodeIds([]);
                          }
                        }}
                        className={`inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                          selectionMode
                            ? 'border-red-500 bg-red-600/20 text-red-200'
                            : 'border-white/15 bg-[#090b10] text-slate-200 hover:bg-white/5'
                        }`}
                      >
                        <CheckSquare className="h-3.5 w-3.5 text-red-400" />
                        {selectionMode ? 'Anulează selecția' : 'Selectează'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openDeleteSeriesDialog(activeSeries)}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/35 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-600 hover:text-white"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Șterge serial
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePlayItem(activeSeries.resumeEpisode.item)}
                        className="col-span-2 sm:col-span-1 inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-500"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        {activeSeries.resumePercent > 2 && activeSeries.resumePercent < 98
                          ? `Continuă ${activeSeries.resumeEpisode.episodeCode} (${activeSeries.resumePercent}%)`
                          : `Redă ${activeSeries.resumeEpisode.episodeCode}`}
                      </button>
                    </div>
                  </div>

                  {selectionMode && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/35 bg-red-950/20 px-3.5 py-2.5">
                      <span className="text-xs font-medium text-slate-200">
                        {selectedEpisodeSummary.count > 0
                          ? `Selectate: ${selectedEpisodeSummary.count} ${selectedEpisodeSummary.count === 1 ? 'episod' : 'episoade'} (${formatBytes(selectedEpisodeSummary.totalSize)})`
                          : 'Apasă pe episoadele pe care vrei să le ștergi'}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedEpisodeIds(activeSeriesEpisodes.map((ep) => ep.item.id))
                          }
                          className="min-h-[34px] rounded-lg border border-white/15 bg-[#090b10] px-3 py-1 text-xs font-medium text-slate-200 hover:bg-white/10"
                        >
                          Selectează tot ({activeSeriesEpisodes.length})
                        </button>
                        {selectedEpisodeSummary.count > 0 && (
                          <>
                            <button
                              type="button"
                              onClick={() => setSelectedEpisodeIds([])}
                              className="min-h-[34px] rounded-lg border border-white/15 bg-[#090b10] px-3 py-1 text-xs font-medium text-slate-300 hover:bg-white/10"
                            >
                              Deselectează
                            </button>
                            <button
                              type="button"
                              onClick={openDeleteSelectionDialog}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1 text-xs font-semibold text-white hover:bg-red-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Șterge ({selectedEpisodeSummary.count})
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {showSeriesSubPanel && (
                    <div className="space-y-2.5 rounded-xl sm:rounded-lg border border-red-500/25 bg-[#090b10] p-3.5">
                      <div className="text-xs text-slate-300">
                        Descarcă subtitrări în română pentru toate episoadele fără subtitrare din{' '}
                        <strong className="text-white">RegieLive</strong> și{' '}
                        <strong className="text-white">SubtitleCat</strong> (se traduc automat și se salvează direct în fișierele video).
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleStartSeriesSubtitles(
                            activeSeries.key,
                            activeSeries.title,
                            seriesSubSourceInput,
                          );
                        }}
                        className="flex flex-col gap-2 sm:flex-row sm:items-center"
                      >
                        <input
                          type="text"
                          value={seriesSubSourceInput}
                          onChange={(e) => setSeriesSubSourceInput(e.target.value)}
                          placeholder="Titlu serial sau link SubtitleCat / RegieLive"
                          className="min-h-[44px] sm:min-h-[38px] flex-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
                        />
                        {seriesSubActiveJob ? (
                          <button
                            type="button"
                            onClick={() => void handleCancelSeriesSubtitles(seriesSubActiveJob.id)}
                            className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 whitespace-nowrap"
                          >
                            <Square className="h-3.5 w-3.5 fill-current" />
                            Oprește ({seriesSubActiveJob.processedEpisodes}/{seriesSubActiveJob.totalEpisodes || '?'})
                          </button>
                        ) : (
                          <button
                            type="submit"
                            className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 whitespace-nowrap"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Descarcă & Tradu RO
                          </button>
                        )}
                      </form>
                      {seriesSubError && <p className="text-xs font-medium text-red-400">{seriesSubError}</p>}
                    </div>
                  )}

                  {(seriesSubActiveJob?.seriesKey === activeSeries.key ||
                    (!seriesSubActiveJob && seriesSubLastJob?.seriesKey === activeSeries.key)) && (() => {
                    const job =
                      seriesSubActiveJob?.seriesKey === activeSeries.key
                        ? seriesSubActiveJob
                        : seriesSubLastJob;
                    if (!job) return null;
                    const pct =
                      job.totalEpisodes > 0
                        ? Math.round((job.processedEpisodes / job.totalEpisodes) * 100)
                        : 5;
                    return (
                      <div className="space-y-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3.5 py-2.5">
                        {job.status === 'running' && (
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full bg-red-500 transition-all"
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        )}
                        <p className="text-xs font-medium text-red-300">{job.stage || 'Procesare...'}</p>
                        <p className="font-mono-tabular text-[11px] text-slate-400">
                          Procesate: {job.processedEpisodes}/{job.totalEpisodes || '?'} · Descărcate:{' '}
                          {job.downloadedCount} ({job.translatedCount} traduse RO) · Existente:{' '}
                          {job.skippedExistingCount}
                          {job.failedCount > 0 ? ` · Negăsite: ${job.failedCount}` : ''}
                        </p>
                        {job.error && <p className="text-xs font-medium text-red-400">{job.error}</p>}
                      </div>
                    );
                  })()}

                  {showSeriesCoverSearch && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const q = seriesCoverInput.trim();
                        if (!q || !activeSeries.episodes[0]) return;
                        void handleEnrichLibrary({
                          force: true,
                          videoId: activeSeries.episodes[0].item.id,
                          customQuery: q,
                        });
                      }}
                      className="flex flex-col gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] p-3 sm:flex-row sm:items-center"
                    >
                      <input
                        type="text"
                        value={seriesCoverInput}
                        onChange={(e) => setSeriesCoverInput(e.target.value)}
                        placeholder="Nume serial pentru copertă (ex. Captain Planet)"
                        className="min-h-[44px] sm:min-h-[38px] flex-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-base sm:text-sm text-slate-100 focus:border-red-500 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={enriching || !seriesCoverInput.trim()}
                        className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Search className="h-3.5 w-3.5" />
                        {enriching ? 'Se caută...' : 'Aplică copertă'}
                      </button>
                    </form>
                  )}

                  <div className="flex gap-3.5 sm:gap-4">
                    {activeSeries.posterUrl && !brokenPosters[activeSeries.posterUrl] ? (
                      <img
                        src={withMediaToken(activeSeries.posterUrl)}
                        alt={activeSeries.title}
                        decoding="async"
                        onError={() =>
                          setBrokenPosters((prev) =>
                            activeSeries.posterUrl ? { ...prev, [activeSeries.posterUrl]: true } : prev,
                          )
                        }
                        className="h-28 w-20 shrink-0 rounded-xl sm:rounded-lg border border-white/10 object-cover bg-[#090b10]"
                      />
                    ) : (
                      <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] text-red-400">
                        <FolderOpen className="h-7 w-7" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-red-400">
                        <Tv className="h-3.5 w-3.5 shrink-0" />
                        <span>Folder Serial</span>
                      </div>
                      <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                        {activeSeries.title}
                      </h2>
                      <p className="font-mono-tabular text-xs text-slate-400">
                        {activeSeries.seasons.length}{' '}
                        {activeSeries.seasons.length === 1 ? 'sezon' : 'sezoane'} ·{' '}
                        {activeSeries.episodes.length}{' '}
                        {activeSeries.episodes.length === 1 ? 'episod' : 'episoade'} ·{' '}
                        {formatBytes(activeSeries.totalSize)}
                        {activeSeries.genres.length > 0
                          ? ` · ${activeSeries.genres.slice(0, 3).join(', ')}`
                          : ''}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Season tabs + Episode search & sort */}
                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                  <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 md:flex-wrap md:overflow-visible">
                    <button
                      type="button"
                      onClick={() => setSeriesSeasonFilter('ALL')}
                      className={`min-h-[40px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                        seriesSeasonFilter === 'ALL'
                          ? 'bg-red-600 text-white font-semibold'
                          : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                      }`}
                    >
                      Toate sezoanele ({activeSeries.episodes.length})
                    </button>
                    {activeSeries.seasons.map((seasonNum) => {
                      const count = activeSeries.episodes.filter((e) => e.season === seasonNum).length;
                      return (
                        <button
                          key={seasonNum}
                          type="button"
                          onClick={() => setSeriesSeasonFilter(seasonNum)}
                          className={`min-h-[40px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                            seriesSeasonFilter === seasonNum
                              ? 'bg-red-600 text-white font-semibold'
                              : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                          }`}
                        >
                          Sezon {seasonNum} ({count})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[160px] sm:w-56 sm:flex-none">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Caută episod..."
                        className="min-h-[44px] sm:min-h-[34px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] py-1.5 pl-9 pr-8 text-base sm:text-xs text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          aria-label="Șterge căutarea"
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="relative inline-flex items-center">
                      <ArrowUpDown className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-red-400" />
                      <select
                        aria-label="Așezare episoade"
                        value={seriesSortMode}
                        onChange={(e) => setSeriesSortMode(e.target.value as SeriesSortMode)}
                        className="min-h-[44px] sm:min-h-[34px] rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] pl-8 pr-3 py-1.5 text-base sm:text-xs font-medium text-slate-200 focus:border-red-500 focus:outline-none"
                      >
                        <option value="episode-asc">Episod: 1 → N</option>
                        <option value="episode-desc">Episod: N → 1</option>
                        <option value="name-asc">Nume: A → Z</option>
                        <option value="name-desc">Nume: Z → A</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Episodes grid (grouped by season or flat) */}
                {activeSeriesEpisodes.length === 0 ? (
                  <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-8 text-center text-sm text-slate-400">
                    Niciun episod nu corespunde filtrului curent.
                  </div>
                ) : activeSeriesBySeason ? (
                  <div className="space-y-7">
                    {activeSeriesBySeason.map(([seasonNum, eps]) => (
                      <section key={seasonNum} className="space-y-3">
                        <div className="flex items-baseline justify-between border-b border-white/10 pb-2">
                          <h3 className="font-display text-base font-semibold text-slate-100">
                            Sezonul {seasonNum}
                          </h3>
                          <span className="font-mono-tabular text-xs text-slate-400">
                            {eps.length} {eps.length === 1 ? 'episod' : 'episoade'}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-3.5 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
                          {eps.map((ep) => renderEpisodeCard(ep))}
                        </div>
                      </section>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {activeSeriesEpisodes.map((ep) => renderEpisodeCard(ep))}
                  </div>
                )}
              </div>
            ) : (
              <>
                {/* Featured Netflix Hero Banner */}
                {featuredEntry &&
                  !searchQuery.trim() &&
                  genreFilter === 'ALL' &&
                  typeFilter === 'ALL' &&
                  (() => {
                    const isSeries = featuredEntry.kind === 'series';
                    const heroTitle = isSeries ? featuredEntry.title : featuredEntry.item.title;
                    const heroPoster = isSeries ? featuredEntry.posterUrl : featuredEntry.item.posterUrl;
                    const heroYear = isSeries ? featuredEntry.year : featuredEntry.item.year;
                    const heroRating = isSeries ? featuredEntry.rating : featuredEntry.item.rating;
                    const heroGenres = isSeries
                      ? featuredEntry.genres
                      : featuredEntry.item.genres || [];
                    const heroOverview = isSeries
                      ? featuredEntry.overview
                      : featuredEntry.item.overview;
                    const playTarget = isSeries
                      ? featuredEntry.resumeEpisode.item
                      : featuredEntry.item;
                    const hasResume = isSeries
                      ? featuredEntry.resumePercent > 2 && featuredEntry.resumePercent < 98
                      : (() => {
                          const p = getSavedProgress(featuredEntry.item.id);
                          return Boolean(p && p.duration > 0 && p.time / p.duration > 0.02 && p.time / p.duration < 0.98);
                        })();

                    return (
                      <section className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#131722] shadow-2xl">
                        {heroPoster && !brokenPosters[heroPoster] && (
                          <img
                            src={withMediaToken(heroPoster)}
                            alt=""
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-md"
                          />
                        )}
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#090b10] via-[#090b10]/85 to-[#090b10]/35" />
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090b10] via-transparent to-transparent" />

                        <div className="relative z-10 flex flex-col gap-5 p-5 sm:p-8 sm:flex-row sm:items-end">
                          {heroPoster && !brokenPosters[heroPoster] && (
                            <img
                              src={withMediaToken(heroPoster)}
                              alt={heroTitle}
                              decoding="async"
                              className="hidden sm:block h-44 w-32 shrink-0 rounded-xl border border-white/15 object-cover shadow-2xl"
                            />
                          )}

                          <div className="min-w-0 flex-1 space-y-3">
                            <p className="font-mono-tabular text-[11px] font-semibold uppercase tracking-widest text-red-500">
                              {hasResume
                                ? 'Continuă vizionarea'
                                : isSeries
                                  ? 'Serial recomandat'
                                  : 'Film recomandat'}
                            </p>
                            <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                              {heroTitle}
                            </h2>
                            <p className="font-mono-tabular text-xs sm:text-sm text-slate-300">
                              {[
                                heroYear ? String(heroYear) : '',
                                heroGenres.slice(0, 3).join(' · '),
                                isSeries
                                  ? `${featuredEntry.seasons.length} sez · ${featuredEntry.episodes.length} ep`
                                  : featuredEntry.item.ext,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                              {typeof heroRating === 'number' && heroRating > 0 && (
                                <span className="ml-2 inline-flex items-center gap-1 text-amber-400">
                                  ★ {heroRating.toFixed(1)}
                                </span>
                              )}
                            </p>
                            {heroOverview && (
                              <p className="line-clamp-2 max-w-2xl text-xs sm:text-sm leading-relaxed text-slate-300">
                                {heroOverview}
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-2.5 pt-1">
                              <button
                                type="button"
                                onClick={() => handlePlayItem(playTarget)}
                                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-500"
                              >
                                <Play className="h-4 w-4 fill-current" />
                                {hasResume
                                  ? isSeries
                                    ? `Continuă ${featuredEntry.resumeEpisode.episodeCode}`
                                    : 'Continuă filmul'
                                  : isSeries
                                    ? `Redă ${featuredEntry.resumeEpisode.episodeCode}`
                                    : 'Redă acum'}
                              </button>

                              {isSeries ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenSeriesKey(featuredEntry.key);
                                    setSeriesSeasonFilter('ALL');
                                  }}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/10 px-4 py-2.5 text-sm font-medium text-white backdrop-blur hover:bg-white/15"
                                >
                                  <FolderOpen className="h-4 w-4" />
                                  Toate episoadele ({featuredEntry.episodes.length})
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleOpenItemSubtitles(featuredEntry.item)}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/10 px-4 py-2.5 text-sm font-medium text-white backdrop-blur hover:bg-white/15"
                                >
                                  <Subtitles className="h-4 w-4" />
                                  Subtitrări
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </section>
                    );
                  })()}

                {/* Search, Type, Sort, View Mode & Genre filters */}
                <div className="space-y-3">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (library.items.length === 0 || (searchQuery.trim() && filteredEntries.length === 0)) {
                          handleTriggerTorrentSearch(searchQuery);
                        }
                      }}
                      className="flex flex-1 max-w-xl items-center gap-2"
                    >
                      <div className="relative flex-1 min-w-0">
                        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Caută film, serial sau episod..."
                          className="min-h-[44px] sm:min-h-[38px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] py-2 pl-10 pr-9 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            aria-label="Șterge căutarea"
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:text-slate-100"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleTriggerTorrentSearch(searchQuery)}
                        className="inline-flex min-h-[44px] sm:min-h-[38px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/15 bg-[#131722] px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/10 whitespace-nowrap shrink-0"
                      >
                        <Search className="h-3.5 w-3.5 text-red-400" />
                        <span className="hidden sm:inline">Caută pe Torrent</span>
                        <span className="sm:hidden">Pe Torrent</span>
                      </button>
                    </form>

                    <div className="flex flex-wrap items-center gap-2">
                      {library.items.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => setTypeFilter('ALL')}
                            className={`min-h-[42px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                              typeFilter === 'ALL'
                                ? 'bg-red-600 text-white font-semibold'
                                : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                            }`}
                          >
                            Toate ({folderEntries.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setTypeFilter(typeFilter === 'MOVIES' ? 'ALL' : 'MOVIES')}
                            className={`inline-flex min-h-[42px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                              typeFilter === 'MOVIES'
                                ? 'bg-red-600 text-white font-semibold'
                                : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                            }`}
                          >
                            <Film className="h-3.5 w-3.5" />
                            Filme ({moviesCount})
                          </button>
                          {seriesCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setTypeFilter(typeFilter === 'SERIES' ? 'ALL' : 'SERIES')}
                              className={`inline-flex min-h-[42px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                                typeFilter === 'SERIES'
                                  ? 'bg-red-600 text-white font-semibold'
                                  : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                              }`}
                            >
                              <Tv className="h-3.5 w-3.5" />
                              Seriale ({seriesCount})
                            </button>
                          )}

                          <div className="relative inline-flex items-center shrink-0">
                            <ArrowUpDown className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-red-400" />
                            <select
                              aria-label="Așezare bibliotecă"
                              value={sortMode}
                              onChange={(e) => setSortMode(e.target.value as LibrarySortMode)}
                              className="min-h-[42px] sm:min-h-[34px] rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] pl-8 pr-3 py-1.5 text-base sm:text-xs font-medium text-slate-200 focus:border-red-500 focus:outline-none"
                            >
                              <option value="name-asc">Nume: A → Z</option>
                              <option value="name-desc">Nume: Z → A</option>
                              <option value="newest">Cele mai noi</option>
                              <option value="size-desc">Mărime: mare → mic</option>
                              <option value="size-asc">Mărime: mic → mare</option>
                            </select>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              if (viewMode === 'rows') {
                                setViewMode('grid');
                                setGroupByGenre(false);
                              } else {
                                setViewMode('rows');
                                setGroupByGenre(true);
                              }
                            }}
                            className="inline-flex min-h-[42px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap shrink-0"
                          >
                            {viewMode === 'rows' ? (
                              <>
                                <Layers className="h-3.5 w-3.5 text-red-400" />
                                Rânduri Netflix
                              </>
                            ) : (
                              <>
                                <LayoutGrid className="h-3.5 w-3.5 text-red-400" />
                                Grilă detaliată
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              if (selectionMode) {
                                exitSelectionMode();
                              } else {
                                setSelectionMode(true);
                                setSelectedMovieIds([]);
                                setSelectedSeriesKeys([]);
                              }
                            }}
                            className={`inline-flex min-h-[42px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              selectionMode
                                ? 'border-red-500 bg-red-600 text-white font-semibold'
                                : 'border-white/10 bg-[#131722] text-slate-200 hover:bg-white/10'
                            }`}
                          >
                            <CheckSquare className={`h-3.5 w-3.5 ${selectionMode ? 'text-white' : 'text-red-400'}`} />
                            {selectionMode ? 'Gata selecția' : 'Selectează'}
                          </button>
                        </>
                      )}

                      {rootFolders.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => setFolderFilter('ALL')}
                            className={`min-h-[42px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              folderFilter === 'ALL'
                                ? 'bg-red-600 text-white'
                                : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                            }`}
                          >
                            Toate discurile
                          </button>
                          {rootFolders.map((folder) => (
                            <button
                              key={folder}
                              type="button"
                              onClick={() => setFolderFilter(folder)}
                              className={`min-h-[42px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                folderFilter === folder
                                  ? 'bg-red-600 text-white'
                                  : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                              }`}
                            >
                              {folder}
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  </div>

                  {(availableGenres.length > 0 || noGenreCount > 0) && (
                    <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 md:flex-wrap md:overflow-visible">
                      <button
                        type="button"
                        onClick={() => setGenreFilter('ALL')}
                        className={`min-h-[40px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                          genreFilter === 'ALL'
                            ? 'bg-red-600 text-white font-semibold'
                            : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                        }`}
                      >
                        Toate genurile ({typeScopedEntries.length})
                      </button>
                      {availableGenres.map(({ genre, count }) => (
                        <button
                          key={genre}
                          type="button"
                          onClick={() => setGenreFilter(genreFilter === genre ? 'ALL' : genre)}
                          aria-pressed={genreFilter === genre}
                          className={`min-h-[40px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                            genreFilter === genre
                              ? 'bg-red-600 text-white font-semibold'
                              : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                          }`}
                        >
                          {genre} ({count})
                        </button>
                      ))}
                      {noGenreCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setGenreFilter(genreFilter === 'NONE' ? 'ALL' : 'NONE')}
                          aria-pressed={genreFilter === 'NONE'}
                          className={`min-h-[40px] sm:min-h-[34px] rounded-xl sm:rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 font-mono-tabular ${
                            genreFilter === 'NONE'
                              ? 'bg-red-600 text-white font-semibold'
                              : 'border border-white/10 bg-[#131722] text-slate-300 hover:bg-white/5'
                          }`}
                        >
                          Fără gen ({noGenreCount})
                        </button>
                      )}
                    </div>
                  )}
                  {selectionMode && library.items.length > 0 && (
                    <div className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl sm:rounded-xl border border-red-500/40 bg-[#131722]/95 px-4 py-3 shadow-xl backdrop-blur">
                      <div className="text-xs sm:text-sm font-medium text-slate-100">
                        {selectedLibrarySummary.videoIds.length > 0 ? (
                          <span>
                            Selectate:{' '}
                            <strong className="text-white">
                              {[
                                selectedLibrarySummary.seriesCount > 0
                                  ? `${selectedLibrarySummary.seriesCount} ${selectedLibrarySummary.seriesCount === 1 ? 'serial' : 'seriale'}`
                                  : '',
                                selectedLibrarySummary.movieCount > 0
                                  ? `${selectedLibrarySummary.movieCount} ${selectedLibrarySummary.movieCount === 1 ? 'film' : 'filme'}`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' + ')}
                            </strong>{' '}
                            <span className="font-mono-tabular text-xs text-slate-400">
                              ({selectedLibrarySummary.videoIds.length} fișiere ·{' '}
                              {formatBytes(selectedLibrarySummary.totalSize)})
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-300">
                            Apasă pe filme sau pe folderele de seriale pe care vrei să le ștergi.
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const movieIds = filteredEntries
                              .filter((e): e is Extract<LibraryEntry, { kind: 'movie' }> => e.kind === 'movie')
                              .map((e) => e.item.id);
                            const seriesKeys = filteredEntries
                              .filter((e): e is SeriesFolder => e.kind === 'series')
                              .map((e) => e.key);
                            setSelectedMovieIds(movieIds);
                            setSelectedSeriesKeys(seriesKeys);
                          }}
                          className="min-h-[38px] sm:min-h-[34px] rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                        >
                          Selectează tot ({filteredEntries.length})
                        </button>
                        {selectedLibrarySummary.videoIds.length > 0 && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedMovieIds([]);
                                setSelectedSeriesKeys([]);
                              }}
                              className="min-h-[38px] sm:min-h-[34px] rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10"
                            >
                              Deselectează
                            </button>
                            <button
                              type="button"
                              onClick={openDeleteSelectionDialog}
                              className="inline-flex min-h-[38px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Șterge selecția ({selectedLibrarySummary.videoIds.length})
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={exitSelectionMode}
                          className="min-h-[38px] sm:min-h-[34px] rounded-xl sm:rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/5"
                        >
                          Anulează
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Loading / Empty / Netflix Carousels / Grid */}
                {libraryLoading && library.items.length === 0 ? (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 md:grid-cols-6">
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <div
                        key={n}
                        className="aspect-[2/3] animate-pulse rounded-xl border border-white/10 bg-[#131722]"
                      />
                    ))}
                  </div>
                ) : library.items.length === 0 ? (
                  <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-6 sm:p-10">
                    <div className="max-w-2xl space-y-4">
                      <h2 className="font-display text-lg sm:text-xl font-semibold text-slate-100">
                        {library.runningOnNas
                          ? 'Nu am găsit încă fișiere video în folderele NAS'
                          : 'Previzualizare aplicație CineNAS (neconectată încă la discurile NAS326)'}
                      </h2>
                      <p className="text-sm leading-relaxed text-slate-400">
                        {library.runningOnNas
                          ? 'Adaugă un film în /Cinema sau descarcă unul din tab-ul Caută, apoi apasă „Scanează”.'
                          : 'În mediul de previzualizare nu sunt montate discurile /srv/dev-disk-by-uuid-... de pe Zyxel NAS326. Poți testa Player-ul și subtitrările local sau poți căuta filme pe torrent.'}
                      </p>
                      <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3 pt-2">
                        <button
                          type="button"
                          onClick={() => handleSwitchTab('search')}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500"
                        >
                          <Search className="h-4 w-4" />
                          Caută Filme & Desene
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSwitchTab('player')}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5"
                        >
                          <Play className="h-4 w-4 text-red-500" />
                          Testează Player local
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSwitchTab('settings')}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5"
                        >
                          <Settings className="h-4 w-4 text-red-400" />
                          Setări NAS326
                        </button>
                      </div>
                    </div>
                  </div>
                ) : filteredEntries.length === 0 ? (
                  <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-8 sm:p-10 text-center space-y-4">
                    <p className="text-sm text-slate-300">
                      {searchQuery.trim()
                        ? `Niciun rezultat în bibliotecă pentru „${searchQuery.trim()}”.`
                        : 'Niciun rezultat în bibliotecă pentru filtrul selectat.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      {(genreFilter !== 'ALL' ||
                        folderFilter !== 'ALL' ||
                        typeFilter !== 'ALL' ||
                        searchQuery.trim()) && (
                        <button
                          type="button"
                          onClick={() => {
                            setGenreFilter('ALL');
                            setFolderFilter('ALL');
                            setTypeFilter('ALL');
                            setSearchQuery('');
                          }}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-4 py-2.5 text-xs font-medium text-slate-200 hover:bg-white/5"
                        >
                          Resetează filtrele
                        </button>
                      )}
                      {searchQuery.trim() && (
                        <button
                          type="button"
                          onClick={() => handleTriggerTorrentSearch(searchQuery)}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-500"
                        >
                          <Search className="h-4 w-4" />
                          Caută „{searchQuery.trim()}” pe Torrent
                        </button>
                      )}
                    </div>
                  </div>
                ) : viewMode === 'rows' &&
                  groupByGenre &&
                  typeFilter !== 'SERIES' &&
                  genreFilter === 'ALL' &&
                  !searchQuery.trim() &&
                  groupedSections.length > 0 ? (
                  <div className="space-y-8">
                    {continueWatchingEntries.length > 0 &&
                      typeFilter === 'ALL' &&
                      renderCarouselSection('Continuă vizionarea', continueWatchingEntries, 'continue-watching')}
                    {groupedSections.map((section, idx) =>
                      renderCarouselSection(
                        section.title,
                        section.items,
                        `sec-${idx}-${section.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                      ),
                    )}
                  </div>
                ) : groupByGenre &&
                  typeFilter !== 'SERIES' &&
                  genreFilter === 'ALL' &&
                  groupedSections.length > 0 ? (
                  <div className="space-y-7 sm:space-y-8">
                    {groupedSections.map((section) => (
                      <section key={section.title} className="space-y-3">
                        <div className="flex items-baseline justify-between border-b border-white/10 pb-2">
                          <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                            {section.title}
                          </h2>
                          <span className="font-mono-tabular text-xs text-slate-400">
                            {section.items.length}{' '}
                            {section.isSeriesSection
                              ? section.items.length === 1
                                ? 'serial'
                                : 'seriale'
                              : section.items.length === 1
                                ? 'film'
                                : 'filme'}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-3.5 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
                          {section.items.map((entry) => renderLibraryEntry(entry, false))}
                        </div>
                      </section>
                    ))}
                  </div>
                ) : (
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                      <div className="flex items-baseline gap-2.5">
                        <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                          {typeFilter === 'SERIES'
                            ? 'Seriale'
                            : genreFilter === 'ALL'
                              ? typeFilter === 'MOVIES'
                                ? 'Toate filmele'
                                : 'Bibliotecă completă'
                              : genreFilter === 'NONE'
                                ? 'Fără gen asociat'
                                : `Gen: ${genreFilter}`}
                        </h2>
                        <span className="font-mono-tabular text-xs text-slate-400">
                          {filteredEntries.length}{' '}
                          {typeFilter === 'SERIES'
                            ? filteredEntries.length === 1
                              ? 'serial'
                              : 'seriale'
                            : filteredEntries.length === 1
                              ? 'titlu'
                              : 'titluri'}
                        </span>
                      </div>
                      {genreFilter !== 'ALL' && (
                        <button
                          type="button"
                          onClick={() => setGenreFilter('ALL')}
                          className="text-xs font-medium text-red-400 hover:text-red-300"
                        >
                          Arată toate genurile
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-3.5 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
                      {filteredEntries.map((entry) => renderLibraryEntry(entry, true))}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        )}

        <Suspense
          fallback={
            <div className="flex min-h-[260px] items-center justify-center rounded-2xl border border-white/10 bg-[#131722] text-sm text-slate-300">
              <div className="flex items-center gap-2.5">
                <RefreshCw className="h-4 w-4 animate-spin text-red-500" />
                <span>Se încarcă secțiunea...</span>
              </div>
            </div>
          }
        >
          {activeTab === 'search' && (
            <TorrentSearchView
              initialQuery={torrentSearchQuery}
              initialSearchSeq={torrentSearchSeq}
              defaultDownloadDir={config.defaultDownloadDir}
              mediaDirs={config.mediaDirs}
              filelistConfigured={Boolean(config.filelistUsername && config.hasFilelistPasskey)}
              onOpenSettings={() => handleSwitchTab('settings')}
              onAddedTorrent={() => void fetchTorrents(true)}
              onGoToTorrents={() => handleSwitchTab('torrents')}
            />
          )}

          {activeTab === 'player' && (
            <PlayerView
              item={selectedItem}
              libraryItems={sortedLibraryItems}
              nextEpisode={nextEpisodeForPlayer}
              onSelectItem={(movie) => setSelectedItemId(movie.id)}
              converterStatus={converterStatus}
              convertError={convertError}
              onClearConvertError={() => setConvertError(null)}
              onConvertVideo={(videoId, deleteOrig) => void handleStartConvert(videoId, deleteOrig)}
              onCancelConvert={(jobId) => void handleCancelConvert(jobId)}
              subtitleGenStatus={subtitleGenStatus}
              subtitleGenError={subtitleGenError}
              onStartSubtitleGen={(videoId, lang, startAtSec) =>
                void handleStartSubtitleGen(videoId, lang, startAtSec)
              }
              onCancelSubtitleGen={(jobId) => void handleCancelSubtitleGen(jobId)}
              onRefreshLibrary={() => void fetchLibrary()}
              onBackToLibrary={() => handleSwitchTab('library')}
              onOpenSubtitlesTab={() => handleSwitchTab('subtitles')}
              onDeleteItem={(movie) => openDeleteMovieDialog(movie)}
            />
          )}

          {activeTab === 'torrents' && (
            <TorrentsView
              data={torrents}
              loading={torrentsLoading}
              onRefresh={() => void fetchTorrents()}
              onOpenAddModal={() => {
                setModalErr(null);
                setShowAddModal(true);
              }}
              onOpenSearch={() => handleSwitchTab('search')}
              defaultDownloadDir={config.defaultDownloadDir}
            />
          )}

          {activeTab === 'subtitles' && (
            <SubtitlesView
              items={sortedLibraryItems}
              selectedItemId={selectedItemId}
              onSelectItemId={setSelectedItemId}
              hasOpenSubtitlesKey={Boolean(config.openSubtitlesApiKey)}
              subtitleGenStatus={subtitleGenStatus}
              subtitleGenError={subtitleGenError}
              onStartSubtitleGen={(videoId, lang) => void handleStartSubtitleGen(videoId, lang, 0)}
              onCancelSubtitleGen={(jobId) => void handleCancelSubtitleGen(jobId)}
              onRefreshSubGenStatus={() => void fetchSubtitleGenStatus()}
              onRefreshLibrary={() => void fetchLibrary()}
              onOpenSettings={() => handleSwitchTab('settings')}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              config={config}
              runningOnNas={library.runningOnNas}
              authStatus={authStatus}
              onAuthUpdated={handleAuthUpdated}
              onSaveConfig={handleSaveConfig}
            />
          )}
        </Suspense>
      </main>

      {/* Fixed Bottom Tab Bar for Mobile (< md) */}
      <nav
        aria-label="Navigare principală mobil"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-white/10 bg-[#090b10]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <div className="grid h-[60px] grid-cols-5 items-center">
          {MOBILE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSwitchTab(tab.id)}
                className={`relative flex min-h-[48px] flex-col items-center justify-center gap-1 transition-colors ${
                  active ? 'text-red-500' : 'text-slate-400 active:text-slate-200'
                }`}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" />
                  {tab.id === 'torrents' && activeTorrentsCount > 0 && (
                    <span className="font-mono-tabular absolute -right-2.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                      {activeTorrentsCount}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-medium tracking-tight leading-none">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Add Torrent Modal / Mobile Bottom Sheet */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/10 bg-[#121824] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-xl sm:p-6">
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/15 sm:hidden" />

            <div className="flex items-center justify-between border-b border-white/10 pb-3.5 sm:pb-4">
              <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                Adaugă Torrent în Transmission
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label="Închide"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/5 hover:text-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleModalSubmitMagnet} className="mt-4 sm:mt-5 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Link Magnet
                </label>
                <input
                  type="text"
                  value={modalMagnet}
                  onChange={(e) => setModalMagnet(e.target.value)}
                  placeholder="magnet:?xt=urn:btih:..."
                  className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Folder destinație pe NAS
                </label>
                <input
                  type="text"
                  value={modalDir}
                  onChange={(e) => setModalDir(e.target.value)}
                  className="font-mono-tabular min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                />
              </div>

              {modalErr && <p className="text-xs font-medium text-red-400">{modalErr}</p>}

              <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:items-center sm:justify-between">
                <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5">
                  <Upload className="h-4 w-4 text-amber-400" />
                  <span>Încarcă fișier .torrent</span>
                  <input
                    type="file"
                    accept=".torrent"
                    disabled={modalBusy}
                    onChange={handleModalTorrentUpload}
                    className="hidden"
                  />
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="min-h-[44px] flex-1 sm:flex-none rounded-xl sm:rounded-lg border border-white/10 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-white/5"
                  >
                    Anulează
                  </button>
                  <button
                    type="submit"
                    disabled={modalBusy || !modalMagnet.trim()}
                    className="min-h-[44px] flex-1 sm:flex-none rounded-xl sm:rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    {modalBusy ? 'Se adaugă...' : 'Pornește descărcarea'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unified Delete Confirmation Modal (Single movie, entire series folder, or batch selection) */}
      {deleteDialog && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/10 bg-[#131722] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-xl sm:p-6">
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/15 sm:hidden" />

            <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
              <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                {deleteDialog.title}
              </h2>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteDialog(null)}
                aria-label="Închide"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/5 hover:text-slate-100 disabled:opacity-50"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <p className="text-sm leading-relaxed text-slate-200">{deleteDialog.description}</p>
              <p className="font-mono-tabular break-all text-xs text-slate-400">
                {deleteDialog.subtitle}
              </p>

              {deleteErr && <p className="text-xs font-medium text-red-400">{deleteErr}</p>}

              <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  disabled={deleteBusy}
                  onClick={() => setDeleteDialog(null)}
                  className="min-h-[44px] sm:min-h-[38px] rounded-xl sm:rounded-lg border border-white/10 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-white/5 disabled:opacity-50"
                >
                  Anulează
                </button>
                <button
                  type="button"
                  disabled={deleteBusy}
                  onClick={() => void handleConfirmDelete()}
                  className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-60"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deleteBusy ? 'Se șterge...' : 'Șterge definitiv'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
