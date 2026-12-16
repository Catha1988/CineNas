import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  AudioLines,
  Check,
  Copy,
  Download,
  FileVideo,
  Languages,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  SkipForward,
  Square,
  Subtitles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ConverterStatusResponse,
  GeneratedSubtitleCue,
  MediaItem,
  SubtitleGenStatusResponse,
} from '../types';
import { apiFetch, withMediaToken } from '../utils/auth';
import {
  fileToBase64,
  formatBytes,
  formatDuration,
  getSavedProgress,
  savePlaybackProgress,
} from '../utils/format';

interface PlayerViewProps {
  item: MediaItem | null;
  libraryItems?: MediaItem[];
  nextEpisode?: { item: MediaItem; label: string } | null;
  onSelectItem?: (item: MediaItem) => void;
  converterStatus?: ConverterStatusResponse;
  convertError?: string | null;
  onClearConvertError?: () => void;
  onConvertVideo?: (videoId: string, deleteOriginal: boolean) => void;
  onCancelConvert?: (jobId: string) => void;
  subtitleGenStatus?: SubtitleGenStatusResponse;
  subtitleGenError?: string | null;
  onStartSubtitleGen?: (videoId: string, lang: 'ro' | 'en', startAtSec?: number) => void;
  onCancelSubtitleGen?: (jobId: string) => void;
  onRefreshLibrary: () => void;
  onBackToLibrary: () => void;
  onOpenSubtitlesTab: () => void;
  onDeleteItem?: (item: MediaItem) => void;
}

type SubSize = 'sm' | 'md' | 'lg';

type FullscreenEl = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDoc = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
};

type IosVideoElement = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
  webkitRequestFullscreen?: () => Promise<void> | void;
};

const SUB_PREF_STORAGE_KEY = 'cinenas_sub_pref_v1';

function readSubPrefsMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SUB_PREF_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function getSavedSubPref(videoId: string): string | null {
  const map = readSubPrefsMap();
  return typeof map[videoId] === 'string' ? map[videoId] : null;
}

function saveSubPref(videoId: string, subId: string): void {
  if (typeof window === 'undefined' || !videoId) return;
  try {
    const map = readSubPrefsMap();
    map[videoId] = subId;
    const keys = Object.keys(map);
    if (keys.length > 400) {
      for (const k of keys.slice(0, keys.length - 400)) {
        delete map[k];
      }
    }
    window.localStorage.setItem(SUB_PREF_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function isAiSubtitleName(filename: string): boolean {
  return /(^|[._-])ai([._-]|$)/i.test(filename);
}

function pickBestDefaultSubtitle(
  subtitles: MediaItem['subtitles'],
): MediaItem['subtitles'][number] | null {
  if (!subtitles || subtitles.length === 0) return null;
  return (
    subtitles.find((s) => s.lang === 'ro' && !isAiSubtitleName(s.filename)) ||
    subtitles.find((s) => s.lang === 'ro') ||
    subtitles.find((s) => !isAiSubtitleName(s.filename)) ||
    subtitles[0] ||
    null
  );
}

async function tryNativeRequestFullscreen(target: FullscreenEl): Promise<boolean> {
  if (typeof target.requestFullscreen === 'function') {
    try {
      await target.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
      return true;
    } catch {
      try {
        await target.requestFullscreen();
        return true;
      } catch {
        // continue to vendor prefixes
      }
    }
  }
  const vendorFn =
    target.webkitRequestFullscreen || target.mozRequestFullScreen || target.msRequestFullscreen;
  if (typeof vendorFn === 'function') {
    try {
      await vendorFn.call(target);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function formatMsVtt(ms: number): string {
  const c = Math.max(0, Math.round(ms));
  const h = Math.floor(c / 3600000);
  const m = Math.floor((c % 3600000) / 60000);
  const s = Math.floor((c % 60000) / 1000);
  const rem = c % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rem).padStart(3, '0')}`;
}

function buildLocalVttFromCues(cues: GeneratedSubtitleCue[], offsetSec: number): string {
  const sorted = [...cues].sort((a, b) => a.startSec - b.startSec);
  const body = sorted
    .map((cue) => {
      const start = formatMsVtt((cue.startSec + offsetSec) * 1000);
      const end = formatMsVtt((Math.max(cue.endSec, cue.startSec + 0.5) + offsetSec) * 1000);
      return `${start} --> ${end}\n${cue.text}\n`;
    })
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

function getNativeFullscreenEl(): Element | null {
  const doc = document as FullscreenDoc;
  return (
    document.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
}

export function PlayerView({
  item,
  libraryItems,
  nextEpisode,
  onSelectItem,
  converterStatus,
  convertError,
  onClearConvertError,
  onConvertVideo,
  onCancelConvert,
  subtitleGenStatus,
  subtitleGenError,
  onStartSubtitleGen,
  onCancelSubtitleGen,
  onRefreshLibrary,
  onBackToLibrary,
  onOpenSubtitlesTab,
  onDeleteItem,
}: PlayerViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSavedSecRef = useRef<number>(0);
  const osdTimerRef = useRef<number | null>(null);

  // Universal fullscreen + Cinema OSD state
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isTheaterFullscreen, setIsTheaterFullscreen] = useState(false);
  const [iosNativeFs, setIosNativeFs] = useState(false);
  const [showOsd, setShowOsd] = useState(true);
  const [showSubDrawer, setShowSubDrawer] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);

  // Local browser preview state
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localVideoName, setLocalVideoName] = useState<string>('');
  const [localSubBase64, setLocalSubBase64] = useState<string | null>(null);
  const [localSubName, setLocalSubName] = useState<string>('');
  const [localSubBlobUrl, setLocalSubBlobUrl] = useState<string | null>(null);
  const [localSubCues, setLocalSubCues] = useState<GeneratedSubtitleCue[]>([]);
  const [liveLocalActive, setLiveLocalActive] = useState(false);
  const [liveLocalBusy, setLiveLocalBusy] = useState(false);
  const [localAiCues, setLocalAiCues] = useState<GeneratedSubtitleCue[]>([]);
  const [localAiBlobUrl, setLocalAiBlobUrl] = useState<string | null>(null);

  // NAS Subtitle cues & controls
  const [selectedSubId, setSelectedSubId] = useState<string>('none');
  const [lastActiveSubId, setLastActiveSubId] = useState<string>('none');
  const [nasCues, setNasCues] = useState<GeneratedSubtitleCue[]>([]);
  const [offsetSec, setOffsetSec] = useState<number>(0);
  const [subSize, setSubSize] = useState<SubSize>('md');
  const [uploadLang, setUploadLang] = useState<'ro' | 'en'>('ro');
  const [autoLang, setAutoLang] = useState<'ro' | 'en'>('ro');
  const [busyAction, setBusyAction] = useState<'upload' | 'auto' | 'translate' | 'delete-sub' | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [resumePromptSec, setResumePromptSec] = useState<number | null>(null);
  const [deleteOrigConvert, setDeleteOrigConvert] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [isVideoElementFullscreen, setIsVideoElementFullscreen] = useState(false);

  const isAnyFullscreen = isNativeFullscreen || isTheaterFullscreen;
  const isSmartTvBrowser =
    typeof navigator !== 'undefined' &&
    /Tizen|SamsungBrowser|Web0S|WebOS|SmartTV|SMART-TV|HbbTV|BRAVIA|NetCast|Viera/i.test(
      navigator.userAgent,
    );

  const currentItemRef = useRef<MediaItem | null>(item);
  currentItemRef.current = item;
  const currentItemId = item?.id || '';

  const pokeOsd = useCallback(() => {
    setShowOsd(true);
    if (osdTimerRef.current) {
      window.clearTimeout(osdTimerRef.current);
      osdTimerRef.current = null;
    }
    osdTimerRef.current = window.setTimeout(() => {
      const el = videoRef.current;
      if (el && !el.paused && !showSubDrawer) {
        setShowOsd(false);
      }
    }, 4000);
  }, [showSubDrawer]);

  useEffect(() => {
    if (!isPlaying || showSubDrawer) {
      setShowOsd(true);
      if (osdTimerRef.current) {
        window.clearTimeout(osdTimerRef.current);
        osdTimerRef.current = null;
      }
    } else {
      pokeOsd();
    }
    return () => {
      if (osdTimerRef.current) {
        window.clearTimeout(osdTimerRef.current);
      }
    };
  }, [isPlaying, showSubDrawer, pokeOsd]);

  // Lock body scroll during CSS Theater Fullscreen
  useEffect(() => {
    if (!isTheaterFullscreen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [isTheaterFullscreen]);

  // Listen to native Fullscreen API changes across desktop, Android, and Smart TVs
  useEffect(() => {
    const onFsChange = () => {
      const fsEl = getNativeFullscreenEl();
      setIsNativeFullscreen(Boolean(fsEl));
      setIsVideoElementFullscreen(Boolean(fsEl && fsEl === videoRef.current));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('mozfullscreenchange', onFsChange);
    document.addEventListener('MSFullscreenChange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('mozfullscreenchange', onFsChange);
      document.removeEventListener('MSFullscreenChange', onFsChange);
    };
  }, []);

  // Initialize player & subtitle choice ONLY when switching to a different movie ID (never on background library refresh!)
  useEffect(() => {
    const active = currentItemRef.current;
    setOffsetSec(0);
    setStatusMsg(null);
    setErrorMsg(null);
    setIsPlaying(false);
    setCurrentTimeSec(0);
    setDurationSec(0);
    setNasCues([]);
    setShowSubDrawer(false);
    lastSavedSecRef.current = 0;

    if (!active) {
      setSelectedSubId('none');
      setLastActiveSubId('none');
      setResumePromptSec(null);
      return;
    }

    const savedSubPref = getSavedSubPref(active.id);
    let nextId = 'none';
    if (savedSubPref === 'none') {
      nextId = 'none';
    } else if (savedSubPref && active.subtitles.some((s) => s.id === savedSubPref)) {
      nextId = savedSubPref;
    } else {
      const best = pickBestDefaultSubtitle(active.subtitles);
      nextId = best ? best.id : 'none';
    }
    setSelectedSubId(nextId);
    setLastActiveSubId(nextId);

    const saved = getSavedProgress(active.id);
    if (saved && saved.time > 10 && saved.duration > 0 && saved.time / saved.duration < 0.96) {
      setResumePromptSec(saved.time);
    } else {
      setResumePromptSec(null);
    }
  }, [currentItemId]);

  // If the currently chosen subtitle track gets deleted from disk, fall back cleanly without overriding user picks
  useEffect(() => {
    if (!item || selectedSubId === 'none') return;
    if (item.subtitles.some((s) => s.id === selectedSubId)) return;
    const fallback = pickBestDefaultSubtitle(item.subtitles);
    const nextId = fallback ? fallback.id : 'none';
    setSelectedSubId(nextId);
    saveSubPref(item.id, nextId);
  }, [item, selectedSubId]);

  const handleSelectSubtitle = useCallback(
    (subId: string) => {
      setSelectedSubId(subId);
      if (item) {
        saveSubPref(item.id, subId);
      }
    },
    [item],
  );

  // Remember last non-'none' track so user can quickly toggle ON/OFF
  useEffect(() => {
    if (selectedSubId !== 'none') {
      setLastActiveSubId(selectedSubId);
    }
  }, [selectedSubId]);

  // Clean up object URLs
  useEffect(() => {
    return () => {
      if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
    };
  }, [localVideoUrl]);

  useEffect(() => {
    return () => {
      if (localAiBlobUrl) URL.revokeObjectURL(localAiBlobUrl);
    };
  }, [localAiBlobUrl]);

  // Build local WebVTT blob whenever live local AI cues update
  useEffect(() => {
    if (localAiCues.length === 0) {
      setLocalAiBlobUrl(null);
      return;
    }
    const vtt = buildLocalVttFromCues(localAiCues, offsetSec);
    const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
    const nextUrl = URL.createObjectURL(blob);
    setLocalAiBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  }, [localAiCues, offsetSec]);

  // Live audio capture loop for local browser video playback
  useEffect(() => {
    if (!liveLocalActive || item || !localVideoUrl) return;
    let cancelled = false;
    let activeRecorder: MediaRecorder | null = null;

    const runLoop = async () => {
      const el = videoRef.current as
        | (HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream })
        | null;
      if (!el) return;

      const captureFn = el.captureStream || el.mozCaptureStream;
      if (!captureFn) {
        setErrorMsg('Browserul nu suportă captarea audio live din player.');
        setLiveLocalActive(false);
        return;
      }

      const stream = captureFn.call(el);
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        setErrorMsg('Video-ul local nu are pistă audio detectabilă.');
        setLiveLocalActive(false);
        return;
      }

      const audioStream = new MediaStream(audioTracks);
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';

      while (!cancelled) {
        if (el.paused || el.ended) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        const sliceOffset = el.currentTime;
        const blob = await new Promise<Blob | null>((resolve) => {
          const chunks: Blob[] = [];
          const rec = mimeType
            ? new MediaRecorder(audioStream, { mimeType, audioBitsPerSecond: 32000 })
            : new MediaRecorder(audioStream);
          activeRecorder = rec;
          rec.ondataavailable = (ev) => {
            if (ev.data.size > 0) chunks.push(ev.data);
          };
          rec.onstop = () => {
            resolve(chunks.length > 0 ? new Blob(chunks, { type: rec.mimeType || 'audio/webm' }) : null);
          };
          rec.start();
          window.setTimeout(() => {
            if (rec.state === 'recording') rec.stop();
          }, 9000);
        });

        if (cancelled || !blob || blob.size < 500) continue;

        const sliceDur = Math.max(2, el.currentTime - sliceOffset);
        setLiveLocalBusy(true);
        try {
          const b64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const s = String(reader.result || '');
              resolve(s.includes(',') ? s.split(',')[1] : s);
            };
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
          const res = await apiFetch('/api/subtitle/generate-chunk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64: b64,
              mimeType: (blob.type || 'audio/webm').split(';')[0],
              chunkDurationSec: sliceDur,
              offsetSec: sliceOffset,
              lang: autoLang,
            }),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || 'Eroare transcriere segment');
          if (!cancelled && Array.isArray(json.cues) && json.cues.length > 0) {
            setLocalAiCues((prev) => [...prev, ...json.cues]);
          }
        } catch (err) {
          if (!cancelled) {
            setErrorMsg(err instanceof Error ? err.message : 'Eroare subtitrare live');
            setLiveLocalActive(false);
          }
        } finally {
          if (!cancelled) setLiveLocalBusy(false);
        }
      }
    };

    void runLoop();

    return () => {
      cancelled = true;
      if (activeRecorder && activeRecorder.state === 'recording') {
        activeRecorder.stop();
      }
    };
  }, [liveLocalActive, item, localVideoUrl, autoLang]);

  // Convert local .srt -> WebVTT + JSON cues whenever localSubBase64 changes
  useEffect(() => {
    if (!localSubBase64) {
      setLocalSubBlobUrl(null);
      setLocalSubCues([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/subtitle/convert-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contentBase64: localSubBase64, offsetSeconds: 0 }),
        });
        const json = await res.json();
        if (!res.ok || cancelled) return;
        if (Array.isArray(json.cues)) {
          setLocalSubCues(json.cues);
        }
        const blob = new Blob([json.vtt], { type: 'text/vtt;charset=utf-8' });
        const nextUrl = URL.createObjectURL(blob);
        setLocalSubBlobUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return nextUrl;
        });
      } catch {
        // ignore conversion preview failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [localSubBase64]);

  const activeSubGenForItem =
    item && subtitleGenStatus?.activeJob?.videoId === item.id ? subtitleGenStatus.activeJob : null;
  const queuedSubGenForItem = Boolean(
    item && subtitleGenStatus?.queue.some((q) => q.videoId === item.id),
  );
  const lastSubGenHistoryForItem = useMemo(
    () => (item ? subtitleGenStatus?.history.find((h) => h.videoId === item.id) || null : null),
    [item, subtitleGenStatus?.history],
  );

  // Auto-select live generated NAS subtitle track as soon as first cues arrive
  useEffect(() => {
    if (!item || !activeSubGenForItem || activeSubGenForItem.cuesCount === 0) return;
    if (selectedSubId === 'none') {
      setSelectedSubId(activeSubGenForItem.outputSubId);
    }
  }, [item, activeSubGenForItem, selectedSubId]);

  const liveSubRevision =
    activeSubGenForItem && activeSubGenForItem.outputSubId === selectedSubId
      ? activeSubGenForItem.cuesCount
      : 0;

  // Fetch parsed cues from NAS for rock-solid in-stage HTML subtitle rendering (works on all TVs & Fullscreen)
  useEffect(() => {
    if (!item || selectedSubId === 'none') {
      setNasCues([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(
          `/api/subtitle/cues?id=${encodeURIComponent(selectedSubId)}&v=${liveSubRevision}`,
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as { cues?: GeneratedSubtitleCue[] };
        if (!cancelled && Array.isArray(json.cues)) {
          setNasCues(json.cues);
        }
      } catch {
        // Fallback still exists via <track>
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [item, selectedSubId, liveSubRevision]);

  const videoSrc = useMemo(() => {
    if (item) return withMediaToken(`/api/stream?id=${encodeURIComponent(item.id)}`) || null;
    return localVideoUrl;
  }, [item, localVideoUrl]);

  const trackSrc = useMemo(() => {
    if (item) {
      if (selectedSubId === 'none') return null;
      return (
        withMediaToken(
          `/api/subtitle?id=${encodeURIComponent(selectedSubId)}&offset=${offsetSec.toFixed(1)}&v=${liveSubRevision}`,
        ) || null
      );
    }
    return localSubBlobUrl || localAiBlobUrl;
  }, [item, selectedSubId, offsetSec, liveSubRevision, localSubBlobUrl, localAiBlobUrl]);

  const activeCuesSource = useMemo(() => {
    if (item) return selectedSubId === 'none' ? [] : nasCues;
    return localSubCues.length > 0 ? localSubCues : localAiCues;
  }, [item, selectedSubId, nasCues, localSubCues, localAiCues]);

  const useCustomCueOverlay = activeCuesSource.length > 0 && !iosNativeFs && !isVideoElementFullscreen;
  const shouldRenderNativeTrack = Boolean(
    trackSrc && (!useCustomCueOverlay || iosNativeFs || isVideoElementFullscreen),
  );

  // Force native HTML5 TextTrack showing when native video fullscreen is active
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !el.textTracks) return;
    const applyShowing = () => {
      for (let i = 0; i < el.textTracks.length; i++) {
        el.textTracks[i].mode = shouldRenderNativeTrack && trackSrc ? 'showing' : 'disabled';
      }
    };
    applyShowing();
    const timer = window.setTimeout(applyShowing, 250);
    return () => window.clearTimeout(timer);
  }, [trackSrc, shouldRenderNativeTrack, iosNativeFs, isVideoElementFullscreen]);

  // Listen to iOS / WebKit webkitbeginfullscreen / webkitendfullscreen on <video>
  useEffect(() => {
    const el = videoRef.current as IosVideoElement | null;
    if (!el) return;
    const onBegin = () => {
      setIosNativeFs(true);
      setIsVideoElementFullscreen(true);
    };
    const onEnd = () => {
      setIosNativeFs(false);
      setIsVideoElementFullscreen(Boolean(getNativeFullscreenEl() === el));
    };
    el.addEventListener('webkitbeginfullscreen', onBegin);
    el.addEventListener('webkitendfullscreen', onEnd);
    return () => {
      el.removeEventListener('webkitbeginfullscreen', onBegin);
      el.removeEventListener('webkitendfullscreen', onEnd);
    };
  }, [videoSrc]);

  const activeSubtitleLines = useMemo(() => {
    if (!useCustomCueOverlay) return [];
    const adjustedTime = currentTimeSec - offsetSec;
    const hits: string[] = [];
    for (const cue of activeCuesSource) {
      if (adjustedTime >= cue.startSec && adjustedTime <= cue.endSec) {
        hits.push(cue.text);
      }
    }
    return hits.slice(0, 2);
  }, [useCustomCueOverlay, activeCuesSource, currentTimeSec, offsetSec]);

  const directStreamUrl = useMemo(() => {
    if (!item || typeof window === 'undefined') return '';
    return withMediaToken(`${window.location.origin}/api/stream?id=${encodeURIComponent(item.id)}`) || '';
  }, [item]);

  const syncNativeTrackModes = useCallback(() => {
    const el = videoRef.current;
    if (!el || !el.textTracks) return;
    const targetMode: TextTrackMode = shouldRenderNativeTrack && trackSrc ? 'showing' : 'disabled';
    for (let i = 0; i < el.textTracks.length; i++) {
      if (el.textTracks[i].mode !== targetMode) {
        el.textTracks[i].mode = targetMode;
      }
    }
  }, [shouldRenderNativeTrack, trackSrc]);

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    syncNativeTrackModes();
    setCurrentTimeSec(el.currentTime || 0);
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDurationSec(el.duration);
    }
    if (!item || !Number.isFinite(el.duration) || el.duration <= 0) return;
    const sec = Math.floor(el.currentTime);
    if (Math.abs(sec - lastSavedSecRef.current) >= 3) {
      lastSavedSecRef.current = sec;
      savePlaybackProgress(item.id, el.currentTime, el.duration);
    }
  };

  const handleTogglePlayPause = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    pokeOsd();
    if (el.paused || el.ended) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [pokeOsd]);

  const handleSeekBy = useCallback(
    (deltaSec: number) => {
      const el = videoRef.current;
      if (!el) return;
      pokeOsd();
      const maxDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 999999;
      el.currentTime = Math.max(0, Math.min(maxDur, el.currentTime + deltaSec));
      setCurrentTimeSec(el.currentTime);
    },
    [pokeOsd],
  );

  const handleSeekTo = (sec: number) => {
    const el = videoRef.current;
    if (!el) return;
    pokeOsd();
    el.currentTime = sec;
    setCurrentTimeSec(sec);
  };

  const handleToggleMute = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    const nextMuted = !el.muted;
    el.muted = nextMuted;
    setIsMuted(nextMuted);
    pokeOsd();
  }, [pokeOsd]);

  const handleStopPlayback = () => {
    const el = videoRef.current;
    if (el) {
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        // ignore seek error before metadata loads
      }
    }
    setIsPlaying(false);
    setCurrentTimeSec(0);
    setResumePromptSec(null);
    setLiveLocalActive(false);
    lastSavedSecRef.current = 0;
    if (item) {
      savePlaybackProgress(item.id, 0, durationSec || 1);
    }
    setStatusMsg('Redare oprită.');
  };

  const handleResumePlayback = () => {
    const el = videoRef.current;
    if (!el || resumePromptSec === null) return;
    el.currentTime = resumePromptSec;
    setResumePromptSec(null);
    void el.play().catch(() => {});
  };

  // Launch native hardware <video> fullscreen (hides stubborn Smart TV top browser chrome on Tizen/WebOS/iOS)
  const handleNativeTvVideoFullscreen = useCallback(async () => {
    const vidEl = videoRef.current as IosVideoElement | null;
    if (!vidEl) return;
    setIsVideoElementFullscreen(true);
    if (vidEl.textTracks) {
      for (let i = 0; i < vidEl.textTracks.length; i++) {
        vidEl.textTracks[i].mode = trackSrc ? 'showing' : 'disabled';
      }
    }
    const okDom = await tryNativeRequestFullscreen(vidEl as unknown as FullscreenEl);
    if (okDom) return;
    if (typeof vidEl.webkitEnterFullscreen === 'function') {
      try {
        vidEl.webkitEnterFullscreen();
        return;
      } catch {
        // ignore if unsupported
      }
    }
    setIsVideoElementFullscreen(false);
  }, [trackSrc]);

  // Universal Fullscreen (Stage Native -> DocumentElement Native -> iOS Safari -> Smart TV CSS Theater Fullscreen)
  const handleToggleFullscreen = useCallback(async () => {
    pokeOsd();
    const doc = document as FullscreenDoc;
    const stageEl = stageRef.current as FullscreenEl | null;
    const vidEl = videoRef.current as IosVideoElement | null;

    if (isTheaterFullscreen || getNativeFullscreenEl()) {
      setIsTheaterFullscreen(false);
      setIsVideoElementFullscreen(false);
      if (getNativeFullscreenEl()) {
        try {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
          else if (doc.mozCancelFullScreen) await doc.mozCancelFullScreen();
          else if (doc.msExitFullscreen) await doc.msExitFullscreen();
        } catch {
          // ignore exit failure
        }
      }
      return;
    }

    if (stageEl) {
      const okStage = await tryNativeRequestFullscreen(stageEl);
      if (okStage) {
        window.setTimeout(() => {
          if (!getNativeFullscreenEl()) {
            setIsTheaterFullscreen(true);
          }
        }, 380);
        return;
      }
    }

    // Try fullscreening the whole root document paired with Theater mode (many TV browsers allow documentElement even when <div> fails)
    const okRoot = await tryNativeRequestFullscreen(document.documentElement as FullscreenEl);
    if (okRoot) {
      setIsTheaterFullscreen(true);
      return;
    }

    // iOS Safari fallback when DOM requestFullscreen is absent
    const isIos =
      typeof navigator !== 'undefined' &&
      (/iPad|iPhone|iPod/i.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
    if (isIos && vidEl && typeof vidEl.webkitEnterFullscreen === 'function') {
      await handleNativeTvVideoFullscreen();
      return;
    }

    // Universal TV & WebView theater fullscreen
    setIsTheaterFullscreen(true);
  }, [isTheaterFullscreen, pokeOsd, handleNativeTvVideoFullscreen]);

  // TV Remote / Keyboard navigation inside Player
  useEffect(() => {
    if (!videoSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        if (showSubDrawer) {
          setShowSubDrawer(false);
          e.preventDefault();
          return;
        }
        if (isTheaterFullscreen) {
          setIsTheaterFullscreen(false);
          e.preventDefault();
          return;
        }
      }

      if (isAnyFullscreen) {
        if (e.key === ' ' || e.key === 'MediaPlayPause') {
          e.preventDefault();
          handleTogglePlayPause();
        } else if (e.key === 'ArrowLeft' || e.key === 'MediaRewind') {
          e.preventDefault();
          handleSeekBy(-10);
        } else if (e.key === 'ArrowRight' || e.key === 'MediaFastForward') {
          e.preventDefault();
          handleSeekBy(10);
        } else if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          void handleToggleFullscreen();
        } else if (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 's') {
          e.preventDefault();
          setShowSubDrawer((v) => !v);
          pokeOsd();
        } else if (e.key.toLowerCase() === 'm') {
          e.preventDefault();
          handleToggleMute();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    videoSrc,
    isAnyFullscreen,
    isTheaterFullscreen,
    showSubDrawer,
    handleTogglePlayPause,
    handleSeekBy,
    handleToggleFullscreen,
    handleToggleMute,
    pokeOsd,
  ]);

  const handleLocalVideoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setLocalVideoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
    setLocalVideoName(file.name);
    setStatusMsg(`Redare locală: ${file.name}`);
    setErrorMsg(null);
    e.target.value = '';
  };

  const handleLocalSubSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const base64 = await fileToBase64(file);
    setLocalSubBase64(base64);
    setLocalSubName(file.name);
    setStatusMsg(`Subtitrare locală încărcată și convertită UTF-8: ${file.name}`);
    setErrorMsg(null);
    e.target.value = '';
  };

  const handleUploadSubToNas = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !item) return;
    setBusyAction('upload');
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const contentBase64 = await fileToBase64(file);
      const res = await apiFetch('/api/subtitle/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: item.id,
          lang: uploadLang,
          contentBase64,
          originalFilename: file.name,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare la salvarea subtitrării');
      setStatusMsg(
        json.embeddedQueued
          ? `Subtitrarea „${json.filename}” a fost salvată lângă film și se integrează automat în video.`
          : `Subtitrarea „${json.filename}” a fost salvată lângă film.`,
      );
      if (json.id) {
        handleSelectSubtitle(json.id);
      }
      onRefreshLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la încărcare');
    } finally {
      setBusyAction(null);
      e.target.value = '';
    }
  };

  const handleAutoSubliminal = async () => {
    if (!item) return;
    setBusyAction('auto');
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/subtitle/auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: item.id,
          lang: autoLang,
          autoTranslate: autoLang === 'ro',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Nu am găsit subtitrare online');
      const embedNote = json.embeddedQueued ? ' și salvată automat în film' : ' lângă film';
      setStatusMsg(
        json.translated
          ? `Subtitrare descărcată (${json.provider || 'online'}), tradusă în română${embedNote}.`
          : `Subtitrarea a fost descărcată (${json.provider || 'online'})${embedNote}.`,
      );
      if (Array.isArray(json.subtitles) && json.subtitles.length > 0) {
        const subs = json.subtitles as MediaItem['subtitles'];
        const match =
          subs.find((s) => s.lang === autoLang && !isAiSubtitleName(s.filename)) ||
          subs.find((s) => s.lang === autoLang) ||
          subs[0];
        handleSelectSubtitle(match.id);
      }
      onRefreshLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la descărcarea automată');
    } finally {
      setBusyAction(null);
    }
  };

  const selectedSubtitleObj = useMemo(
    () => (item ? item.subtitles.find((s) => s.id === selectedSubId) || null : null),
    [item, selectedSubId],
  );

  const handleTranslateActiveSubtitle = async () => {
    if (!item || !selectedSubtitleObj) return;
    setBusyAction('translate');
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/subtitle/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subtitleId: selectedSubtitleObj.id,
          videoId: item.id,
          targetLang: 'ro',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Traducerea a eșuat');
      setStatusMsg(
        json.embeddedQueued
          ? `Subtitrare tradusă în română (${json.filename}) și salvată automat în film.`
          : `Subtitrare tradusă și salvată în română: ${json.filename}`,
      );
      if (json.id) handleSelectSubtitle(json.id);
      onRefreshLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la traducere');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteActiveSubtitle = async () => {
    if (!item || !selectedSubtitleObj) return;
    setBusyAction('delete-sub');
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/subtitle/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subtitleId: selectedSubtitleObj.id,
          videoId: item.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut șterge subtitrarea');
      const remaining = Array.isArray(json.subtitles) ? (json.subtitles as MediaItem['subtitles']) : [];
      const best = pickBestDefaultSubtitle(remaining);
      handleSelectSubtitle(best ? best.id : 'none');
      setStatusMsg(`Am șters subtitrarea „${selectedSubtitleObj.filename}”.`);
      onRefreshLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la ștergerea subtitrării');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyStreamUrl = async () => {
    if (!directStreamUrl) return;
    await navigator.clipboard.writeText(directStreamUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const handleQuickToggleSubtitles = () => {
    pokeOsd();
    if (!item) return;
    if (selectedSubId !== 'none') {
      handleSelectSubtitle('none');
    } else if (lastActiveSubId !== 'none' && item.subtitles.some((s) => s.id === lastActiveSubId)) {
      handleSelectSubtitle(lastActiveSubId);
    } else if (item.subtitles.length > 0) {
      const best = pickBestDefaultSubtitle(item.subtitles);
      if (best) handleSelectSubtitle(best.id);
    } else {
      setShowSubDrawer(true);
    }
  };

  const sizeClass =
    subSize === 'sm' ? 'sub-size-sm' : subSize === 'lg' ? 'sub-size-lg' : 'sub-size-md';

  const overlayFontClass =
    subSize === 'sm'
      ? 'text-sm sm:text-base md:text-lg'
      : subSize === 'lg'
        ? 'text-lg sm:text-2xl md:text-3xl'
        : 'text-base sm:text-xl md:text-2xl';

  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (currentTimeSec / durationSec) * 100)) : 0;

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Header bar */}
      <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToLibrary}
            className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
            Înapoi
          </button>
          <div className="min-w-0">
            <h1 className="font-display truncate text-base sm:text-xl font-semibold text-slate-100">
              {item ? item.title : localVideoName || 'Player Video & Subtitrări'}
            </h1>
            <p className="font-mono-tabular truncate text-xs text-slate-400">
              {item
                ? `${item.ext} · ${formatBytes(item.size)} · ${item.folder}`
                : 'Alege un video local sau din Bibliotecă'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          {videoSrc && (
            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-500 whitespace-nowrap"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Ecran complet
            </button>
          )}
          {nextEpisode && onSelectItem && (
            <button
              type="button"
              onClick={() => onSelectItem(nextEpisode.item)}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/15 bg-[#131722] px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-white/10 whitespace-nowrap"
            >
              <SkipForward className="h-3.5 w-3.5 text-red-400" />
              {nextEpisode.label}
            </button>
          )}
          {item && (
            <button
              type="button"
              onClick={handleCopyStreamUrl}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
            >
              {copiedUrl ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
              {copiedUrl ? 'Link copiat' : 'Link VLC / TV'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSubtitlesTab}
            className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
          >
            <Subtitles className="h-3.5 w-3.5 text-red-400" />
            Subtitrări
          </button>
          {item && onDeleteItem && (
            <button
              type="button"
              onClick={() => onDeleteItem(item)}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/30 bg-[#131722] px-3.5 py-2 text-xs font-medium text-red-300 hover:bg-red-500/15 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Șterge
            </button>
          )}
        </div>
      </div>

      {/* Warning & MP4 Converter for AVI/MKV containers */}
      {item && !item.browserPlayable && (() => {
        const activeForItem =
          converterStatus?.activeJob?.videoId === item.id ? converterStatus.activeJob : null;
        const queuedForItem = converterStatus?.queue.some((q) => q.videoId === item.id) ?? false;
        const ffmpegReady = converterStatus ? converterStatus.ffmpegAvailable : true;
        return (
          <div className="space-y-3 rounded-2xl sm:rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3.5 text-xs text-amber-200">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1.5">
                <p>
                  Fișierul este <strong className="font-semibold">{item.ext}</strong> — telefoanele și televizoarele nu redau întotdeauna codec-uri Xvid/AC3/DTS direct. Îl poți converti în <strong className="text-slate-100">MP4 (H.264 + AAC)</strong> ca să meargă pe orice dispozitiv.
                </p>
                {!ffmpegReady && (
                  <p className="text-xs text-amber-100/80">
                    Pentru conversie direct pe NAS instalează o singură dată pachetul <code className="text-white">ffmpeg</code> pe SSH (<code className="text-white">apt-get update && apt-get install -y ffmpeg</code>).
                  </p>
                )}
                {ffmpegReady && onConvertVideo && !activeForItem && !queuedForItem && (
                  <label className="inline-flex min-h-[40px] sm:min-h-0 cursor-pointer items-center gap-2 text-xs text-amber-100/80 select-none">
                    <input
                      type="checkbox"
                      checked={deleteOrigConvert}
                      onChange={(e) => setDeleteOrigConvert(e.target.checked)}
                      className="h-4 w-4 rounded border-white/20 bg-[#090b10] accent-red-600 shrink-0"
                    />
                    <span>Șterge fișierul {item.ext} original după conversie</span>
                  </label>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onConvertVideo && ffmpegReady && (
                  activeForItem ? (
                    <button
                      type="button"
                      onClick={() => onCancelConvert?.(activeForItem.id)}
                      className="inline-flex min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-2 font-semibold text-white hover:bg-red-500 whitespace-nowrap"
                    >
                      Se convertește {activeForItem.progress}% · Oprește
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={queuedForItem}
                      onClick={() => onConvertVideo(item.id, deleteOrigConvert)}
                      className="inline-flex min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-2 font-semibold text-white hover:bg-red-500 disabled:opacity-60 whitespace-nowrap"
                    >
                      <FileVideo className="h-4 w-4" />
                      {queuedForItem ? 'În coadă pentru MP4...' : 'Convertește în MP4'}
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={handleCopyStreamUrl}
                  className="min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none rounded-xl sm:rounded-lg border border-white/15 bg-[#090b10] px-3.5 py-2 font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap"
                >
                  {copiedUrl ? 'Copiat pentru VLC' : 'Copiază URL VLC'}
                </button>
              </div>
            </div>

            {activeForItem && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/40">
                  <div
                    className="h-full bg-red-500 transition-all"
                    style={{ width: `${Math.max(4, activeForItem.progress)}%` }}
                  />
                </div>
                <div className="font-mono-tabular text-[11px] text-amber-100/80">
                  {activeForItem.mode === 'remux' ? 'Remux rapid H.264' : 'Re-codare H.264 + AAC'}
                  {activeForItem.speed ? ` · viteză ${activeForItem.speed}` : ''}
                </div>
              </div>
            )}

            {convertError && (
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-red-300">
                <span>{convertError}</span>
                {onClearConvertError && (
                  <button
                    type="button"
                    onClick={onClearConvertError}
                    aria-label="Închide mesajul"
                    className="rounded p-1.5 text-red-200 hover:bg-white/10"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Universal Cinema Video Stage (supports Native Fullscreen, iOS Safari, & TV CSS Theater Fullscreen) */}
      <div className={`-mx-4 sm:mx-0 overflow-hidden border-y sm:border border-white/10 bg-black sm:rounded-xl ${sizeClass}`}>
        {videoSrc ? (
          <div>
            <div
              ref={stageRef}
              onMouseMove={pokeOsd}
              onTouchStart={pokeOsd}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('[data-osd-panel="true"]')) return;
                if (showSubDrawer) {
                  setShowSubDrawer(false);
                  return;
                }
                pokeOsd();
              }}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest('[data-osd-panel="true"]')) return;
                void handleToggleFullscreen();
              }}
              className={
                isTheaterFullscreen
                  ? 'fixed inset-0 z-[100] flex h-[100dvh] w-screen flex-col items-center justify-center bg-black select-none'
                  : isNativeFullscreen
                    ? 'relative flex h-screen w-screen flex-col items-center justify-center bg-black select-none'
                    : 'relative flex w-full items-center justify-center bg-black select-none aspect-video max-h-[58vh] sm:max-h-[68vh]'
              }
            >
              <video
                ref={videoRef}
                key={videoSrc || 'empty'}
                src={videoSrc}
                playsInline
                autoPlay
                onPlay={() => {
                  setIsPlaying(true);
                  syncNativeTrackModes();
                }}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onSeeked={() => syncNativeTrackModes()}
                onLoadedMetadata={() => {
                  const el = videoRef.current;
                  if (el) {
                    if (Number.isFinite(el.duration)) setDurationSec(el.duration);
                    syncNativeTrackModes();
                  }
                }}
                onTimeUpdate={handleTimeUpdate}
                onClick={() => handleTogglePlayPause()}
                className={`h-full w-full bg-black object-contain ${
                  useCustomCueOverlay ? 'cinenas-hide-native-cue' : ''
                }`}
              >
                {shouldRenderNativeTrack && trackSrc && (
                  <track
                    key={trackSrc}
                    kind="subtitles"
                    src={trackSrc}
                    srcLang="ro"
                    label={item ? 'Subtitrare activă' : localSubName || 'Subtitrare live'}
                    default
                  />
                )}
              </video>

              {/* Synchronized Cinema HTML Subtitle Overlay (reliable across Smart TVs, Fullscreen, Phones, Desktops) */}
              {activeSubtitleLines.length > 0 && (
                <div
                  className={`pointer-events-none absolute inset-x-4 sm:inset-x-10 z-20 flex flex-col items-center text-center transition-all duration-200 ${
                    showOsd ? 'bottom-24 sm:bottom-24' : 'bottom-6 sm:bottom-10'
                  }`}
                >
                  <div className="max-w-4xl rounded-lg bg-black/80 px-3.5 py-1.5 backdrop-blur-sm shadow-[0_4px_24px_rgba(0,0,0,0.85)]">
                    {activeSubtitleLines.map((line, i) => (
                      <p
                        key={i}
                        className={`whitespace-pre-line font-semibold leading-snug text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)] ${overlayFontClass}`}
                      >
                        {line}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {/* Top Overlay Bar inside Player Stage */}
              <div
                data-osd-panel="true"
                className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 py-3.5 transition-opacity duration-200 ${
                  showOsd || !isPlaying ? 'opacity-100' : 'pointer-events-none opacity-0'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {isAnyFullscreen && (
                    <button
                      type="button"
                      onClick={() => void handleToggleFullscreen()}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white hover:bg-white/20 shrink-0"
                      aria-label="Ieși din ecran complet"
                    >
                      <ArrowLeft className="h-5 w-5" />
                    </button>
                  )}
                  <div className="min-w-0">
                    <div className="truncate font-display text-sm sm:text-base font-semibold text-white drop-shadow">
                      {item ? item.title : localVideoName || 'Redare video'}
                    </div>
                    {selectedSubtitleObj && (
                      <div className="truncate text-[11px] text-slate-300">
                        Subtitrare: {selectedSubtitleObj.filename}
                        {offsetSec !== 0 ? ` (${offsetSec > 0 ? '+' : ''}${offsetSec.toFixed(1)}s)` : ''}
                      </div>
                    )}
                  </div>
                </div>

                {nextEpisode && onSelectItem && (
                  <button
                    type="button"
                    onClick={() => onSelectItem(nextEpisode.item)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur hover:bg-red-600 whitespace-nowrap shrink-0"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    Următorul: {nextEpisode.label}
                  </button>
                )}
              </div>

              {/* In-Player Subtitle Popover Drawer (accessible directly inside Fullscreen on TV & Mobile) */}
              {showSubDrawer && (
                <div
                  data-osd-panel="true"
                  className="absolute bottom-20 right-3 left-3 sm:left-auto sm:right-5 z-40 sm:w-[390px] max-h-[68vh] overflow-y-auto rounded-2xl border border-white/15 bg-[#11141d]/95 p-4 text-left shadow-2xl backdrop-blur-md space-y-3.5"
                >
                  <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-white">
                      <Subtitles className="h-4 w-4 text-red-500" />
                      Subtitrare & Sincronizare
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowSubDrawer(false)}
                      aria-label="Închide panoul subtitrări"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {item ? (
                    <div className="space-y-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-400">
                          Pistă subtitrare
                        </label>
                        <select
                          value={selectedSubId}
                          onChange={(e) => handleSelectSubtitle(e.target.value)}
                          className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#090b10] px-3 py-2 text-sm text-white focus:border-red-500 focus:outline-none"
                        >
                          <option value="none">Fără subtitrare (Oprit)</option>
                          {item.subtitles.map((sub) => (
                            <option key={sub.id} value={sub.id}>
                              {sub.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#090b10] px-3 py-2">
                        <div>
                          <div className="text-[11px] text-slate-400">Sincronizare</div>
                          <div className="font-mono-tabular text-xs font-semibold text-white">
                            {offsetSec > 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setOffsetSec((v) => Math.round((v - 0.5) * 10) / 10)}
                            className="min-h-[36px] rounded-lg border border-white/15 bg-[#171c29] px-2.5 text-xs font-semibold text-white hover:bg-white/15"
                          >
                            -0.5s
                          </button>
                          <button
                            type="button"
                            onClick={() => setOffsetSec((v) => Math.round((v + 0.5) * 10) / 10)}
                            className="min-h-[36px] rounded-lg border border-white/15 bg-[#171c29] px-2.5 text-xs font-semibold text-white hover:bg-white/15"
                          >
                            +0.5s
                          </button>
                          <button
                            type="button"
                            onClick={() => setOffsetSec(0)}
                            className="min-h-[36px] rounded-lg border border-white/10 px-2 text-xs text-slate-300 hover:bg-white/10"
                          >
                            0s
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/10 bg-[#090b10] p-1">
                        {(['sm', 'md', 'lg'] as const).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => setSubSize(sz)}
                            className={`min-h-[34px] rounded-lg text-xs font-semibold transition-colors ${
                              subSize === sz ? 'bg-red-600 text-white' : 'text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {sz === 'sm' ? 'Mic' : sz === 'md' ? 'Normal' : 'Mare'}
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-col gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleAutoSubliminal()}
                          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          <Download className="h-4 w-4" />
                          {busyAction === 'auto'
                            ? 'Se descarcă și salvează...'
                            : 'Descarcă automat RO (salvează în film)'}
                        </button>

                        {selectedSubtitleObj && selectedSubtitleObj.lang !== 'ro' && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleTranslateActiveSubtitle()}
                            className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#171c29] px-3 py-2 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-50"
                          >
                            <Languages className="h-4 w-4 text-red-400" />
                            {busyAction === 'translate'
                              ? 'Se traduce în română...'
                              : 'Tradu în Română și salvează în film'}
                          </button>
                        )}

                        {selectedSubtitleObj && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleDeleteActiveSubtitle()}
                            className="inline-flex min-h-[38px] w-full items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {busyAction === 'delete-sub'
                              ? 'Se șterge subtitrarea...'
                              : 'Șterge această subtitrare de pe NAS'}
                          </button>
                        )}
                      </div>

                      {statusMsg && <p className="text-xs font-medium text-emerald-400">{statusMsg}</p>}
                      {errorMsg && <p className="text-xs font-medium text-red-400">{errorMsg}</p>}
                    </div>
                  ) : (
                    <div className="space-y-2 text-xs text-slate-300">
                      <p>Deschide un .srt/.vtt local sau activează generarea live din audio.</p>
                    </div>
                  )}
                </div>
              )}

              {/* Bottom Cinema OSD Control Bar */}
              <div
                data-osd-panel="true"
                className={`absolute inset-x-0 bottom-0 z-30 space-y-2 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3 sm:px-5 pt-8 pb-3 transition-opacity duration-200 ${
                  showOsd || !isPlaying || showSubDrawer ? 'opacity-100' : 'pointer-events-none opacity-0'
                }`}
              >
                {/* Seek bar */}
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-tabular text-[11px] font-medium text-slate-200 min-w-[44px]">
                    {formatDuration(currentTimeSec)}
                  </span>
                  <div className="relative flex-1 flex items-center h-6">
                    <input
                      type="range"
                      min={0}
                      max={durationSec > 0 ? durationSec : 100}
                      step={0.5}
                      value={Math.min(currentTimeSec, durationSec > 0 ? durationSec : 100)}
                      onChange={(e) => handleSeekTo(Number(e.target.value))}
                      aria-label="Derulează"
                      className="w-full h-1.5 cursor-pointer appearance-none rounded-full bg-white/25 accent-red-600"
                      style={{
                        background: `linear-gradient(to right, #dc2626 0%, #dc2626 ${progressPct}%, rgba(255,255,255,0.25) ${progressPct}%, rgba(255,255,255,0.25) 100%)`,
                      }}
                    />
                  </div>
                  <span className="font-mono-tabular text-[11px] text-slate-300 min-w-[44px] text-right">
                    {durationSec > 0 ? formatDuration(durationSec) : '--:--'}
                  </span>
                </div>

                {/* Primary OSD buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 sm:gap-2">
                    <button
                      type="button"
                      onClick={handleTogglePlayPause}
                      aria-label={isPlaying ? 'Pauză' : 'Redă'}
                      className="inline-flex h-10 min-w-[44px] items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-500"
                    >
                      {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
                      <span className="hidden sm:inline">{isPlaying ? 'Pauză' : 'Redă'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSeekBy(-10)}
                      aria-label="Înapoi 10 secunde"
                      className="inline-flex h-10 min-w-[42px] items-center justify-center gap-1 rounded-lg bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>10s</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSeekBy(10)}
                      aria-label="Înainte 10 secunde"
                      className="inline-flex h-10 min-w-[42px] items-center justify-center gap-1 rounded-lg bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      <span>10s</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleStopPlayback}
                      aria-label="Stop"
                      className="hidden sm:inline-flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-slate-200 hover:bg-white/20"
                    >
                      <Square className="h-3.5 w-3.5 fill-current text-red-400" />
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      aria-label={isMuted ? 'Pornește sunetul' : 'Mut'}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20"
                    >
                      {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={isMuted ? 0 : volume}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVolume(v);
                        setIsMuted(v === 0);
                        if (videoRef.current) {
                          videoRef.current.volume = v;
                          videoRef.current.muted = v === 0;
                        }
                      }}
                      aria-label="Volum"
                      className="hidden md:block w-20 h-1 cursor-pointer accent-red-600"
                    />
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2">
                    {item && (
                      <button
                        type="button"
                        onClick={handleQuickToggleSubtitles}
                        title="Comută subtitrarea Pornit/Oprit"
                        className={`inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                          selectedSubId !== 'none'
                            ? 'bg-white text-slate-950 hover:bg-slate-200'
                            : 'bg-white/10 text-slate-200 hover:bg-white/20'
                        }`}
                      >
                        <span>CC</span>
                        <span className="hidden sm:inline">
                          {selectedSubId !== 'none' ? 'Pornită' : 'Oprită'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setShowSubDrawer((v) => !v);
                        pokeOsd();
                      }}
                      className={`inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                        showSubDrawer
                          ? 'bg-red-600 text-white'
                          : 'bg-white/15 text-white hover:bg-white/25'
                      }`}
                    >
                      <Subtitles className="h-4 w-4" />
                      <span>Subtitrări</span>
                    </button>

                    {(isSmartTvBrowser || (isTheaterFullscreen && !isNativeFullscreen)) && (
                      <button
                        type="button"
                        onClick={() => void handleNativeTvVideoFullscreen()}
                        title="Deschide playerul nativ al televizorului pentru a ascunde complet bara browserului"
                        className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/25 px-3 text-xs font-semibold text-white hover:bg-red-600"
                      >
                        <Maximize2 className="h-4 w-4" />
                        <span>TV Nativ</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleToggleFullscreen()}
                      aria-label={isAnyFullscreen ? 'Ieși din ecran complet' : 'Ecran complet'}
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white hover:bg-red-600"
                    >
                      {isAnyFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                      <span className="hidden sm:inline">
                        {isAnyFullscreen ? 'Ieși' : 'Ecran complet'}
                      </span>
                    </button>
                  </div>
                </div>
                {isTheaterFullscreen && !isNativeFullscreen && isSmartTvBrowser && (
                  <p className="text-[11px] text-slate-300/90 text-right">
                    Dacă bara de sus a browserului TV rămâne vizibilă, apasă <strong className="text-white">TV Nativ</strong> sau activează din meniul browserului TV (<strong className="text-white">≡ → Setări → Ascunde automat barele</strong>).
                  </p>
                )}
              </div>
            </div>

            {resumePromptSec !== null && (
              <div className="flex flex-col gap-2.5 border-t border-white/10 bg-[#131722] px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
                <span className="text-slate-300">
                  Ai rămas ultima dată la{' '}
                  <strong className="font-mono-tabular text-red-400">
                    {formatDuration(resumePromptSec)}
                  </strong>
                  .
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleResumePlayback}
                    className="min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 font-semibold text-white hover:bg-red-500"
                  >
                    Reia de acolo
                  </button>
                  <button
                    type="button"
                    onClick={() => setResumePromptSec(null)}
                    className="min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none rounded-xl sm:rounded-lg border border-white/10 px-3 py-1.5 text-slate-300 hover:text-white"
                  >
                    De la început
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex aspect-video min-h-[240px] max-h-[55vh] flex-col items-center justify-center bg-[#0e1119] p-5 sm:p-8 text-center">
            <FileVideo className="h-11 w-11 text-slate-500" />
            <h2 className="font-display mt-3.5 text-base sm:text-lg font-semibold text-slate-200">
              Niciun film selectat pentru redare
            </h2>
            <p className="mt-1.5 max-w-md text-xs sm:text-sm text-slate-400">
              Alege un film din Bibliotecă sau deschide un fișier video și un .srt de pe dispozitiv.
            </p>
            <div className="mt-5 flex w-full max-w-sm flex-col gap-2.5 sm:max-w-none sm:flex-row sm:flex-wrap sm:justify-center">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500">
                <Upload className="h-4 w-4" />
                <span>Alege video (.mp4 / .webm)</span>
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.m4v,.mov"
                  onChange={handleLocalVideoSelect}
                  className="hidden"
                />
              </label>
              <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5">
                <Subtitles className="h-4 w-4 text-red-400" />
                <span>Alege subtitrare (.srt / .vtt)</span>
                <input
                  type="file"
                  accept=".srt,.vtt,.ass,.sub"
                  onChange={handleLocalSubSelect}
                  className="hidden"
                />
              </label>
            </div>
            {libraryItems && libraryItems.length > 0 && onSelectItem && (
              <div className="mt-6 w-full max-w-xl border-t border-white/10 pt-4">
                <p className="mb-2.5 text-xs font-medium text-slate-400">
                  Sau pornește direct un film de pe NAS:
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {libraryItems.slice(0, 6).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onSelectItem(m)}
                      className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-red-500/40 hover:text-white"
                    >
                      <Play className="h-3 w-3 fill-current text-red-500" />
                      <span className="max-w-[180px] truncate">{m.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Controls grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Track + Sync + Size */}
        <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-4 sm:p-5 lg:col-span-6">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            Subtitrare & Sincronizare Live
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label className="mb-1.5 block text-xs text-slate-400">Pistă activă</label>
              {item ? (
                <div className="space-y-2">
                  <select
                    value={selectedSubId}
                    onChange={(e) => handleSelectSubtitle(e.target.value)}
                    className="min-h-[44px] sm:min-h-[38px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 text-base sm:text-sm text-slate-100 focus:border-red-500 focus:outline-none"
                  >
                    <option value="none">Fără subtitrare</option>
                    {item.subtitles.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {sub.label}
                      </option>
                    ))}
                  </select>
                  {selectedSubtitleObj && selectedSubtitleObj.lang !== 'ro' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleTranslateActiveSubtitle()}
                      className="inline-flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                    >
                      <Languages className="h-3.5 w-3.5" />
                      {busyAction === 'translate'
                        ? 'Se traduce în română...'
                        : 'Tradu pista activă în română'}
                    </button>
                  )}
                  {selectedSubtitleObj && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleDeleteActiveSubtitle()}
                      className="inline-flex min-h-[40px] sm:min-h-[34px] w-full items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/25 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/15 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {busyAction === 'delete-sub'
                        ? 'Se șterge...'
                        : 'Șterge subtitrarea selectată'}
                    </button>
                  )}
                </div>
              ) : (
                <label className="flex min-h-[44px] sm:min-h-[38px] w-full cursor-pointer items-center justify-between rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 text-xs text-slate-200 hover:bg-white/5">
                  <span className="truncate">{localSubName || 'Încarcă .srt / .vtt local...'}</span>
                  <Upload className="h-4 w-4 shrink-0 text-red-400" />
                  <input type="file" accept=".srt,.vtt,.ass,.sub" onChange={handleLocalSubSelect} className="hidden" />
                </label>
              )}
            </div>

            <div className="min-w-0">
              <label className="mb-1.5 block text-xs text-slate-400">Dimensiune text</label>
              <div className="grid grid-cols-3 gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] p-1">
                {(['sm', 'md', 'lg'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setSubSize(sz)}
                    className={`min-h-[40px] sm:min-h-[32px] rounded-lg sm:rounded-md py-1.5 text-xs font-medium transition-colors ${
                      subSize === sz
                        ? 'bg-red-600 text-white font-semibold'
                        : 'text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    {sz === 'sm' ? 'Mic' : sz === 'md' ? 'Normal' : 'Mare'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-4 py-3">
            <div>
              <div className="text-xs text-slate-400">Decalaj timp (Offset)</div>
              <div className="font-mono-tabular text-sm font-semibold text-red-400">
                {offsetSec > 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center">
              <button
                type="button"
                onClick={() => setOffsetSec((v) => Math.round((v - 0.5) * 10) / 10)}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
              >
                <Minus className="h-3.5 w-3.5" />
                0.5s
              </button>
              <button
                type="button"
                onClick={() => setOffsetSec((v) => Math.round((v + 0.5) * 10) / 10)}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
              >
                <Plus className="h-3.5 w-3.5" />
                0.5s
              </button>
              <button
                type="button"
                onClick={() => setOffsetSec(0)}
                title="Resetează offset-ul"
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#131722] sm:bg-transparent px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
          </div>
        </div>

        {/* Add or auto-fetch subtitles onto NAS (and auto-embed inside video file) */}
        <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-4 sm:p-5 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              {item ? 'Subtitrare pe NAS & integrare în film' : 'Testare video locală'}
            </h2>
            {item && (
              <span className="text-[11px] text-slate-400">Se salvează automat și în video</span>
            )}
          </div>

          {item ? (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
                <select
                  value={uploadLang}
                  onChange={(e) => setUploadLang(e.target.value as 'ro' | 'en')}
                  className="min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-red-500 focus:outline-none"
                >
                  <option value="ro">Română (.ro.srt)</option>
                  <option value="en">Engleză (.en.srt)</option>
                </select>
                <label className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5">
                  <Upload className="h-3.5 w-3.5 text-red-400" />
                  <span>{busyAction === 'upload' ? 'Se încarcă...' : 'Încarcă .srt / .vtt'}</span>
                  <input
                    type="file"
                    accept=".srt,.vtt,.ass,.sub"
                    disabled={busyAction !== null}
                    onChange={handleUploadSubToNas}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 border-t border-white/10 pt-3">
                <select
                  value={autoLang}
                  onChange={(e) => setAutoLang(e.target.value as 'ro' | 'en')}
                  className="min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-red-500 focus:outline-none"
                >
                  <option value="ro">Română (ron)</option>
                  <option value="en">Engleză (eng)</option>
                </select>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleAutoSubliminal}
                  className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 text-red-400" />
                  {busyAction === 'auto' ? 'Se caută online...' : 'Descarcă automat online'}
                </button>
              </div>

              {onStartSubtitleGen && (
                <div className="space-y-2.5 border-t border-white/10 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-300">
                      Generează subtitrare live din sunet{' '}
                      {subtitleGenStatus?.engine === 'whisper-local' ? '(Whisper NAS)' : '(AI)'}
                    </span>
                    {subtitleGenStatus?.aiConfigured === false ? (
                      <button
                        type="button"
                        onClick={onOpenSubtitlesTab}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/35 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/15"
                      >
                        <AudioLines className="h-3.5 w-3.5" />
                        Activează pe NAS
                      </button>
                    ) : activeSubGenForItem ? (
                      <button
                        type="button"
                        onClick={() => onCancelSubtitleGen?.(activeSubGenForItem.id)}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        Oprește ({activeSubGenForItem.progress}%)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={queuedSubGenForItem}
                        onClick={() =>
                          onStartSubtitleGen(item.id, autoLang, videoRef.current?.currentTime || 0)
                        }
                        className="inline-flex min-h-[44px] sm:min-h-[34px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                      >
                        <AudioLines className="h-3.5 w-3.5" />
                        {queuedSubGenForItem ? 'În coadă...' : 'Generează din sunet'}
                      </button>
                    )}
                  </div>

                  {activeSubGenForItem && (
                    <div className="space-y-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-red-500 transition-all"
                          style={{ width: `${Math.max(4, activeSubGenForItem.progress)}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span className="truncate">{activeSubGenForItem.stage || 'Se transcrie...'}</span>
                        <span className="font-mono-tabular">
                          Calup {activeSubGenForItem.chunksDone}/{activeSubGenForItem.totalChunks || '?'} ·{' '}
                          {activeSubGenForItem.cuesCount} replici
                        </span>
                      </div>
                    </div>
                  )}

                  {!activeSubGenForItem && lastSubGenHistoryForItem?.status === 'error' && lastSubGenHistoryForItem.error && (
                    <p className="text-xs font-medium text-red-400">{lastSubGenHistoryForItem.error}</p>
                  )}

                  {subtitleGenError && (
                    <p className="text-xs font-medium text-red-400">{subtitleGenError}</p>
                  )}
                </div>
              )}

              {statusMsg && <p className="text-xs font-medium text-emerald-400">{statusMsg}</p>}
              {errorMsg && <p className="text-xs font-medium text-red-400">{errorMsg}</p>}
            </div>
          ) : (
            <div className="space-y-3 text-xs text-slate-400">
              {localVideoUrl && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <span className="text-slate-300">
                    Generează subtitrare live din sunet ({autoLang.toUpperCase()}):
                  </span>
                  <button
                    type="button"
                    onClick={() => setLiveLocalActive((v) => !v)}
                    className={`inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      liveLocalActive
                        ? 'bg-red-600 text-white'
                        : 'border border-white/15 bg-[#090b10] text-slate-100 hover:bg-white/10'
                    }`}
                  >
                    <AudioLines className="h-3.5 w-3.5" />
                    {liveLocalActive
                      ? liveLocalBusy
                        ? 'Transcriere live...'
                        : 'Live activ (Oprește)'
                      : 'Pornește subtitrare live'}
                  </button>
                </div>
              )}
              <p className="leading-relaxed">
                Poți încărca orice film MP4/WebM local și un fișier <code className="text-slate-200">.srt</code> de test, iar subtitrarea va fi convertită automat cu diacritice corecte (<code className="text-slate-200">ș, ț, ă, î, â</code>).
              </p>
              {statusMsg && <p className="text-xs font-medium text-emerald-400">{statusMsg}</p>}
              {errorMsg && <p className="text-xs font-medium text-red-400">{errorMsg}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
