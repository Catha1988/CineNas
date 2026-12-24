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
  Minus,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Square,
  Subtitles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AudioTrackInfo,
  ConverterStatusResponse,
  EmbeddedSubtitleInfo,
  GeneratedSubtitleCue,
  MediaItem,
  SubtitleGenStatusResponse,
} from '../types';
import { apiFetch, readJsonSafe, withMediaToken } from '../utils/auth';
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

const AUDIO_PREF_STORAGE_KEY = 'cinenas_audio_pref_v1';

function readAudioPrefsMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(AUDIO_PREF_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function getSavedAudioPref(videoId: string): number | null {
  const val = readAudioPrefsMap()[videoId];
  return typeof val === 'number' && Number.isInteger(val) && val >= 0 ? val : null;
}

function saveAudioPref(videoId: string, audioIdx: number): void {
  if (typeof window === 'undefined' || !videoId) return;
  try {
    const map = readAudioPrefsMap();
    map[videoId] = audioIdx;
    const keys = Object.keys(map);
    if (keys.length > 400) {
      for (const k of keys.slice(0, keys.length - 400)) {
        delete map[k];
      }
    }
    window.localStorage.setItem(AUDIO_PREF_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

interface NativeAudioTrack {
  enabled: boolean;
  language?: string;
  label?: string;
}

type VideoWithAudioTracks = HTMLVideoElement & {
  audioTracks?: ArrayLike<NativeAudioTrack>;
};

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

const BROWSER_PLAYABLE_AUDIO_CODECS = new Set([
  'aac',
  'mp3',
  'opus',
  'vorbis',
  'pcm_u8',
  'alac',
]);

function pickBestDefaultEmbeddedSubtitle(
  subs: EmbeddedSubtitleInfo[],
): EmbeddedSubtitleInfo | null {
  if (!subs || subs.length === 0) return null;
  const isRo = (lang: string) => /^(ro|ron|rum)$/i.test(lang.split(/[-_]/)[0] || '');
  return (
    subs.find((s) => isRo(s.language)) ||
    subs.find((s) => s.isDefault) ||
    subs[0] ||
    null
  );
}

const ACTIVE_TRACK_LABEL = 'CineNAS Subtitrare';

function trySyncFullscreen(target: FullscreenEl): Promise<void> | null {
  try {
    if (typeof target.requestFullscreen === 'function') {
      const p = target.requestFullscreen();
      if (p && typeof (p as Promise<void>).then === 'function') {
        return p;
      }
      return Promise.resolve();
    }
    const vendorFn =
      target.webkitRequestFullscreen || target.mozRequestFullScreen || target.msRequestFullscreen;
    if (typeof vendorFn === 'function') {
      const p = vendorFn.call(target);
      if (p && typeof (p as Promise<void>).then === 'function') {
        return p;
      }
      return Promise.resolve();
    }
  } catch {
    return null;
  }
  return null;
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

  // Local browser preview state
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localVideoName, setLocalVideoName] = useState<string>('');
  const [localSubBase64, setLocalSubBase64] = useState<string | null>(null);
  const [localSubName, setLocalSubName] = useState<string>('');
  const [localSubBlobUrl, setLocalSubBlobUrl] = useState<string | null>(null);
  const [liveLocalActive, setLiveLocalActive] = useState(false);
  const [liveLocalBusy, setLiveLocalBusy] = useState(false);
  const [localAiCues, setLocalAiCues] = useState<GeneratedSubtitleCue[]>([]);
  const [localAiBlobUrl, setLocalAiBlobUrl] = useState<string | null>(null);

  // NAS Audio tracks (multi-language) & embedded subtitles
  const [audioTracks, setAudioTracks] = useState<AudioTrackInfo[]>([]);
  const [embeddedSubtitles, setEmbeddedSubtitles] = useState<EmbeddedSubtitleInfo[]>([]);
  const [ffprobeMissing, setFfprobeMissing] = useState<boolean>(false);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number>(0);
  const [audioStreamMode, setAudioStreamMode] = useState<boolean>(false);
  const [audioStreamOffsetSec, setAudioStreamOffsetSec] = useState<number>(0);
  const [audioTotalDurationSec, setAudioTotalDurationSec] = useState<number>(0);
  const [pendingSeekSec, setPendingSeekSec] = useState<number | null>(null);
  const [liveTimeSec, setLiveTimeSec] = useState<number>(0);

  // NAS Subtitle cues & controls
  const [selectedSubId, setSelectedSubId] = useState<string>('none');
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
  const [durationSec, setDurationSec] = useState(0);
  const [showAdvancedPanel, setShowAdvancedPanel] = useState(false);

  const isIosBrowser =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  const currentItemRef = useRef<MediaItem | null>(item);
  currentItemRef.current = item;
  const currentItemId = item?.id || '';

  // Initialize player & subtitle choice ONLY when switching to a different movie ID (never on background library refresh!)
  useEffect(() => {
    const active = currentItemRef.current;
    setOffsetSec(0);
    setStatusMsg(null);
    setErrorMsg(null);
    setDurationSec(0);
    setAudioTracks([]);
    setEmbeddedSubtitles([]);
    setFfprobeMissing(false);
    setSelectedAudioIdx(0);
    setAudioStreamMode(false);
    setAudioStreamOffsetSec(0);
    setAudioTotalDurationSec(0);
    setPendingSeekSec(null);
    setLiveTimeSec(0);
    lastSavedSecRef.current = 0;

    if (!active) {
      setSelectedSubId('none');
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

    const saved = getSavedProgress(active.id);
    if (saved && saved.time > 10 && saved.duration > 0 && saved.time / saved.duration < 0.96) {
      setResumePromptSec(saved.time);
    } else {
      setResumePromptSec(null);
    }

    let cancelled = false;
    void apiFetch(`/api/media/tracks?id=${encodeURIComponent(active.id)}`, { timeoutMs: 20000 })
      .then((res) =>
        res.ok
          ? readJsonSafe<{
              audioTracks?: AudioTrackInfo[];
              embeddedSubtitles?: EmbeddedSubtitleInfo[];
              durationSec?: number;
              ffprobeAvailable?: boolean;
            }>(res)
          : null,
      )
      .then((data) => {
        if (cancelled || !data) return;
        if (data.ffprobeAvailable === false) {
          setFfprobeMissing(true);
        }
        const tracks = Array.isArray(data.audioTracks) ? data.audioTracks : [];
        const embSubs = Array.isArray(data.embeddedSubtitles) ? data.embeddedSubtitles : [];
        setAudioTracks(tracks);
        setEmbeddedSubtitles(embSubs);
        if (typeof data.durationSec === 'number' && data.durationSec > 0) {
          setAudioTotalDurationSec(data.durationSec);
        }
        if (tracks.length > 0) {
          const pref = getSavedAudioPref(active.id);
          const defaultIdx = tracks.find((t) => t.isDefault)?.index ?? tracks[0].index;
          const nextIdx =
            pref !== null && tracks.some((t) => t.index === pref) ? pref : defaultIdx;
          setSelectedAudioIdx(nextIdx);
          const pickedTrack = tracks.find((t) => t.index === nextIdx) || tracks[0];
          const codecLower = (pickedTrack?.codec || '').toLowerCase();
          const needsAudioTranscode = Boolean(
            codecLower && !BROWSER_PLAYABLE_AUDIO_CODECS.has(codecLower),
          );
          if (needsAudioTranscode || (!active.browserPlayable && nextIdx !== defaultIdx)) {
            setAudioStreamMode(true);
          }
        }
        if (embSubs.length > 0) {
          if (savedSubPref && savedSubPref.startsWith('emb:')) {
            const prefIdx = Number(savedSubPref.slice(4));
            if (embSubs.some((s) => s.index === prefIdx)) {
              setSelectedSubId(savedSubPref);
            }
          } else if (active.subtitles.length === 0 && savedSubPref !== 'none') {
            const bestEmb = pickBestDefaultEmbeddedSubtitle(embSubs);
            if (bestEmb) {
              setSelectedSubId(`emb:${bestEmb.index}`);
            }
          }
        }
      })
      .catch(() => {
        // tracks probe is best-effort
      });

    return () => {
      cancelled = true;
    };
  }, [currentItemId]);

  // If the currently chosen external subtitle track gets deleted from disk, fall back cleanly without overriding user picks or embedded subs
  useEffect(() => {
    if (!item || selectedSubId === 'none' || selectedSubId.startsWith('emb:')) return;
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

  const syncNativeAudioTrack = useCallback((targetIdx: number): boolean => {
    const el = videoRef.current as VideoWithAudioTracks | null;
    if (!el || !el.audioTracks || el.audioTracks.length < 2) return false;
    let applied = false;
    for (let i = 0; i < el.audioTracks.length; i++) {
      const isTarget = i === targetIdx;
      try {
        el.audioTracks[i].enabled = isTarget;
        if (isTarget) applied = true;
      } catch {
        // ignore read-only track
      }
    }
    return applied;
  }, []);

  const handleSelectAudioTrack = useCallback(
    (nextIdx: number) => {
      if (!item) return;
      saveAudioPref(item.id, nextIdx);
      const el = videoRef.current;
      const currentPos = el
        ? Math.max(0, (audioStreamMode ? audioStreamOffsetSec : 0) + (el.currentTime || 0))
        : 0;
      setSelectedAudioIdx(nextIdx);

      // Safari/iOS/Edge: switch audio natively with zero CPU on NAS
      if (!audioStreamMode && syncNativeAudioTrack(nextIdx)) {
        const picked = audioTracks.find((t) => t.index === nextIdx);
        if (picked) setStatusMsg(`Audio schimbat pe: ${picked.label}`);
        return;
      }

      // Default track on browser-playable file with browser-playable audio codec: return to fast zero-CPU native stream
      const defaultIdx = audioTracks.find((t) => t.isDefault)?.index ?? 0;
      const pickedTrack = audioTracks.find((t) => t.index === nextIdx);
      const pickedCodec = (pickedTrack?.codec || '').toLowerCase();
      const codecIsPlayable = !pickedCodec || BROWSER_PLAYABLE_AUDIO_CODECS.has(pickedCodec);
      if (nextIdx === defaultIdx && item.browserPlayable && codecIsPlayable) {
        setAudioStreamMode(false);
        setAudioStreamOffsetSec(0);
        setPendingSeekSec(currentPos > 1 ? currentPos : null);
        if (pickedTrack) setStatusMsg(`Audio schimbat pe: ${pickedTrack.label}`);
        return;
      }

      // Chrome/Android/Firefox: lightweight on-the-fly ffmpeg audio-switched stream (-c:v copy)
      setAudioStreamMode(true);
      setAudioStreamOffsetSec(Math.floor(currentPos));
      setLiveTimeSec(Math.floor(currentPos));
      setPendingSeekSec(null);
      const picked = audioTracks.find((t) => t.index === nextIdx);
      if (picked) {
        setStatusMsg(`Audio schimbat pe: ${picked.label}`);
      }
    },
    [item, audioStreamMode, audioStreamOffsetSec, audioTracks, syncNativeAudioTrack],
  );

  const handleJumpAudioStream = useCallback(
    (deltaSec: number) => {
      const el = videoRef.current;
      const currentPos = (audioStreamMode ? audioStreamOffsetSec : 0) + (el?.currentTime || 0);
      const maxDur = audioTotalDurationSec > 0 ? audioTotalDurationSec : durationSec;
      const nextPos = Math.max(0, maxDur > 0 ? Math.min(maxDur - 2, currentPos + deltaSec) : currentPos + deltaSec);
      if (audioStreamMode) {
        setAudioStreamOffsetSec(Math.floor(nextPos));
        setLiveTimeSec(Math.floor(nextPos));
      } else if (el) {
        el.currentTime = nextPos;
      }
    },
    [audioStreamMode, audioStreamOffsetSec, audioTotalDurationSec, durationSec],
  );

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

  // Convert local .srt -> WebVTT whenever localSubBase64 or offsetSec changes
  useEffect(() => {
    if (!localSubBase64) {
      setLocalSubBlobUrl(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/subtitle/convert-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contentBase64: localSubBase64, offsetSeconds: offsetSec }),
        });
        const json = await res.json();
        if (!res.ok || cancelled) return;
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
  }, [localSubBase64, offsetSec]);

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

  const videoSrc = useMemo(() => {
    if (item) {
      if (audioStreamMode) {
        return (
          withMediaToken(
            `/api/stream?id=${encodeURIComponent(item.id)}&audio=${selectedAudioIdx}&t=${Math.floor(audioStreamOffsetSec)}`,
          ) || null
        );
      }
      return withMediaToken(`/api/stream?id=${encodeURIComponent(item.id)}`) || null;
    }
    return localVideoUrl;
  }, [item, localVideoUrl, audioStreamMode, selectedAudioIdx, audioStreamOffsetSec]);

  const effectiveSubOffsetSec = audioStreamMode
    ? offsetSec - audioStreamOffsetSec
    : offsetSec;

  const trackSrc = useMemo(() => {
    if (item) {
      if (selectedSubId === 'none') return null;
      if (selectedSubId.startsWith('emb:')) {
        const subIdx = Number(selectedSubId.slice(4));
        if (!Number.isInteger(subIdx) || subIdx < 0) return null;
        return (
          withMediaToken(
            `/api/subtitle/embedded?id=${encodeURIComponent(item.id)}&sub=${subIdx}&offset=${effectiveSubOffsetSec.toFixed(1)}`,
          ) || null
        );
      }
      return (
        withMediaToken(
          `/api/subtitle?id=${encodeURIComponent(selectedSubId)}&offset=${effectiveSubOffsetSec.toFixed(1)}&v=${liveSubRevision}`,
        ) || null
      );
    }
    return localSubBlobUrl || localAiBlobUrl;
  }, [item, selectedSubId, effectiveSubOffsetSec, liveSubRevision, localSubBlobUrl, localAiBlobUrl]);

  const activeTrackLang = useMemo(() => {
    if (!item || selectedSubId === 'none') return 'ro';
    if (selectedSubId.startsWith('emb:')) {
      const subIdx = Number(selectedSubId.slice(4));
      return embeddedSubtitles.find((s) => s.index === subIdx)?.language || 'ro';
    }
    return item.subtitles.find((s) => s.id === selectedSubId)?.lang || 'ro';
  }, [item, selectedSubId, embeddedSubtitles]);

  const syncNativeTrackModes = useCallback(() => {
    const el = videoRef.current;
    if (!el || !el.textTracks) return;
    const enableTrack = Boolean(trackSrc);
    let matchedCustom = false;
    for (let i = 0; i < el.textTracks.length; i++) {
      const t = el.textTracks[i];
      const isOurs = t.label === ACTIVE_TRACK_LABEL;
      if (isOurs) matchedCustom = true;
      const desired: TextTrackMode = enableTrack && isOurs ? 'showing' : 'disabled';
      if (t.mode !== desired) {
        t.mode = desired;
      }
    }
    if (enableTrack && !matchedCustom && el.textTracks.length > 0) {
      el.textTracks[el.textTracks.length - 1].mode = 'showing';
    }
  }, [trackSrc]);

  // Force native HTML5 TextTrack sync whenever subtitle changes
  useEffect(() => {
    syncNativeTrackModes();
    const timer = window.setTimeout(syncNativeTrackModes, 250);
    return () => window.clearTimeout(timer);
  }, [syncNativeTrackModes]);

  const directStreamUrl = useMemo(() => {
    if (!item || typeof window === 'undefined') return '';
    return withMediaToken(`${window.location.origin}/api/stream?id=${encodeURIComponent(item.id)}`) || '';
  }, [item]);

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    syncNativeTrackModes();
    const totalDur = audioStreamMode && audioTotalDurationSec > 0
      ? audioTotalDurationSec
      : el.duration;
    if (Number.isFinite(el.duration) && el.duration > 0 && !audioStreamMode) {
      setDurationSec(el.duration);
    }
    const absoluteTime = (audioStreamMode ? audioStreamOffsetSec : 0) + el.currentTime;
    if (audioStreamMode) {
      setLiveTimeSec(Math.floor(absoluteTime));
    }
    if (!item || !Number.isFinite(totalDur) || totalDur <= 0) return;
    const sec = Math.floor(absoluteTime);
    if (Math.abs(sec - lastSavedSecRef.current) >= 3) {
      lastSavedSecRef.current = sec;
      savePlaybackProgress(item.id, absoluteTime, totalDur);
    }
  };

  const handleResumePlayback = () => {
    const el = videoRef.current;
    if (!el || resumePromptSec === null) return;
    if (audioStreamMode) {
      setAudioStreamOffsetSec(Math.floor(resumePromptSec));
      setLiveTimeSec(Math.floor(resumePromptSec));
    } else {
      el.currentTime = resumePromptSec;
    }
    setResumePromptSec(null);
    void el.play().catch(() => {});
  };

  // Standard Video.js / JWPlayer Fullscreen cascade (no CSS fake-theater hijack)
  const handleToggleFullscreen = useCallback(() => {
    const doc = document as FullscreenDoc;
    const stageEl = stageRef.current as FullscreenEl | null;
    const vidEl = videoRef.current as IosVideoElement | null;

    if (getNativeFullscreenEl()) {
      try {
        if (document.exitFullscreen) void document.exitFullscreen();
        else if (doc.webkitExitFullscreen) void doc.webkitExitFullscreen();
        else if (doc.mozCancelFullScreen) void doc.mozCancelFullScreen();
        else if (doc.msExitFullscreen) void doc.msExitFullscreen();
      } catch {
        // ignore exit error
      }
      return;
    }

    if (isIosBrowser && vidEl && typeof vidEl.webkitEnterFullscreen === 'function') {
      try {
        vidEl.webkitEnterFullscreen();
        return;
      } catch {
        // fall through
      }
    }

    const targets = [stageEl, vidEl as unknown as FullscreenEl | null].filter(Boolean) as FullscreenEl[];
    for (const el of targets) {
      const p = trySyncFullscreen(el);
      if (p) {
        p.catch(() => {
          if (vidEl && typeof vidEl.webkitEnterFullscreen === 'function') {
            try {
              vidEl.webkitEnterFullscreen();
            } catch {
              // ignore
            }
          }
        });
        return;
      }
    }

    if (vidEl && typeof vidEl.webkitEnterFullscreen === 'function') {
      try {
        vidEl.webkitEnterFullscreen();
      } catch {
        // ignore
      }
    }
  }, [isIosBrowser]);

  useEffect(() => {
    if (!videoSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        handleToggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [videoSrc, handleToggleFullscreen]);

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


  const sizeClass =
    subSize === 'sm' ? 'sub-size-sm' : subSize === 'lg' ? 'sub-size-lg' : 'sub-size-md';

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Minimal Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToLibrary}
            className="inline-flex min-h-[42px] sm:min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
            Înapoi
          </button>
          <div className="min-w-0">
            <h1 className="font-display truncate text-base sm:text-xl font-semibold text-slate-100">
              {item ? item.title : localVideoName || 'Player Video'}
            </h1>
            {item && (
              <p className="font-mono-tabular truncate text-[11px] text-slate-400">
                {item.ext} · {formatBytes(item.size)}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {videoSrc && (
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="inline-flex min-h-[42px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-500 whitespace-nowrap"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Ecran complet
            </button>
          )}
          {nextEpisode && onSelectItem && (
            <button
              type="button"
              onClick={() => onSelectItem(nextEpisode.item)}
              className="inline-flex min-h-[42px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/15 bg-[#131722] px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/10 whitespace-nowrap"
            >
              <SkipForward className="h-3.5 w-3.5 text-red-400" />
              {nextEpisode.label}
            </button>
          )}
          {item && onDeleteItem && (
            <button
              type="button"
              onClick={() => onDeleteItem(item)}
              title="Șterge filmul"
              aria-label="Șterge filmul"
              className="inline-flex min-h-[42px] sm:min-h-[36px] w-10 sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] sm:px-3 py-2 text-xs font-medium text-slate-300 hover:border-red-500/40 hover:text-red-300 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Șterge</span>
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
                  Fișierul este <strong className="font-semibold">{item.ext}</strong> — telefoanele și televizoarele nu redau întotdeauna codec-uri Xvid/AC3/DTS direct. Îl poți transforma în <strong className="text-slate-100">MP4 compatibil</strong> (remux rapid pentru H.264/HEVC + audio AAC, sau conversie H.264 720p pentru fișiere vechi).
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

      {/* Clean Native HTML5 Player (minimal standard controls + native hardware Fullscreen) */}
      <div className={`-mx-4 sm:mx-0 overflow-hidden border-y sm:border border-white/10 bg-black sm:rounded-xl ${sizeClass}`}>
        {videoSrc ? (
          <div>
            <div
              ref={stageRef}
              className="cinenas-player-stage relative flex w-full items-center justify-center bg-black aspect-video max-h-[65vh] sm:max-h-[72vh]"
            >
              <video
                ref={videoRef}
                key={videoSrc || 'empty'}
                src={videoSrc}
                controls
                playsInline
                autoPlay
                onPlay={() => syncNativeTrackModes()}
                onSeeked={() => syncNativeTrackModes()}
                onLoadedMetadata={() => {
                  const el = videoRef.current;
                  if (el) {
                    if (Number.isFinite(el.duration) && !audioStreamMode) {
                      setDurationSec(el.duration);
                    }
                    if (!audioStreamMode && audioTracks.length >= 2) {
                      syncNativeAudioTrack(selectedAudioIdx);
                    }
                    if (pendingSeekSec !== null && !audioStreamMode && pendingSeekSec > 1) {
                      try {
                        el.currentTime = pendingSeekSec;
                      } catch {
                        // ignore seek error
                      }
                      setPendingSeekSec(null);
                    }
                    syncNativeTrackModes();
                  }
                }}
                onTimeUpdate={handleTimeUpdate}
                className={`cinenas-video h-full w-full bg-black object-contain ${sizeClass}`}
              >
                {trackSrc && (
                  <track
                    key={trackSrc}
                    kind="subtitles"
                    src={trackSrc}
                    srcLang={activeTrackLang}
                    label={ACTIVE_TRACK_LABEL}
                    default
                  />
                )}
              </video>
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

      {/* Compact Audio + Subtitle Bar + Collapsible Advanced Options */}
      <div className="space-y-3">
        {audioStreamMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl sm:rounded-xl border border-red-500/25 bg-[#131722] px-3.5 py-2.5 text-xs">
            <span className="font-mono-tabular text-slate-300">
              Audio alternativ ·{' '}
              <strong className="text-slate-100">{formatDuration(liveTimeSec)}</strong>
              {audioTotalDurationSec > 0 ? ` / ${formatDuration(audioTotalDurationSec)}` : ''}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleJumpAudioStream(-30)}
                className="min-h-[34px] rounded-lg border border-white/10 bg-[#090b10] px-2.5 py-1 font-medium text-slate-200 hover:bg-white/10"
              >
                -30s
              </button>
              <button
                type="button"
                onClick={() => handleJumpAudioStream(-10)}
                className="min-h-[34px] rounded-lg border border-white/10 bg-[#090b10] px-2.5 py-1 font-medium text-slate-200 hover:bg-white/10"
              >
                -10s
              </button>
              <button
                type="button"
                onClick={() => handleJumpAudioStream(10)}
                className="min-h-[34px] rounded-lg border border-white/10 bg-[#090b10] px-2.5 py-1 font-medium text-slate-200 hover:bg-white/10"
              >
                +10s
              </button>
              <button
                type="button"
                onClick={() => handleJumpAudioStream(30)}
                className="min-h-[34px] rounded-lg border border-white/10 bg-[#090b10] px-2.5 py-1 font-medium text-slate-200 hover:bg-white/10"
              >
                +30s
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-col gap-2.5 rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-3.5 sm:flex-row sm:items-center sm:justify-between">
          {item ? (
            <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">
              {audioTracks.length >= 2 && (
                <select
                  value={selectedAudioIdx}
                  onChange={(e) => handleSelectAudioTrack(Number(e.target.value))}
                  aria-label="Limbă audio"
                  className="min-h-[40px] sm:min-h-[36px] flex-1 min-w-[160px] rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-1.5 text-sm text-slate-100 focus:border-red-500 focus:outline-none"
                >
                  {audioTracks.map((tr) => (
                    <option key={tr.index} value={tr.index}>
                      Audio: {tr.label}
                    </option>
                  ))}
                </select>
              )}

              <select
                value={selectedSubId}
                onChange={(e) => handleSelectSubtitle(e.target.value)}
                aria-label="Pistă subtitrare"
                className="min-h-[40px] sm:min-h-[36px] flex-1 min-w-[180px] rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-1.5 text-sm text-slate-100 focus:border-red-500 focus:outline-none"
              >
                <option value="none">Fără subtitrare</option>
                {item.subtitles.length > 0 && embeddedSubtitles.length > 0 ? (
                  <optgroup label="Externe (.srt / .vtt)">
                    {item.subtitles.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {sub.label}
                      </option>
                    ))}
                  </optgroup>
                ) : (
                  item.subtitles.map((sub) => (
                    <option key={sub.id} value={sub.id}>
                      {sub.label}
                    </option>
                  ))
                )}
                {embeddedSubtitles.length > 0 && (
                  <optgroup label="Încorporate în film">
                    {embeddedSubtitles.map((sub) => (
                      <option key={`emb:${sub.index}`} value={`emb:${sub.index}`}>
                        {sub.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleAutoSubliminal}
                className="inline-flex min-h-[40px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                {busyAction === 'auto' ? 'Se caută...' : 'Caută subtitrare RO'}
              </button>

              {selectedSubtitleObj && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDeleteActiveSubtitle()}
                  title="Șterge subtitrarea selectată"
                  className="inline-flex min-h-[40px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/25 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/15 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Șterge sub</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowAdvancedPanel((v) => !v)}
                className="inline-flex min-h-[40px] sm:min-h-[36px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/5 hover:text-white whitespace-nowrap"
              >
                {showAdvancedPanel ? 'Ascunde opțiuni' : 'Mai multe opțiuni'}
              </button>
            </div>
          ) : (
            <div className="flex flex-1 flex-wrap items-center justify-between gap-2">
              <label className="flex min-h-[40px] flex-1 cursor-pointer items-center justify-between rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-1.5 text-xs text-slate-200 hover:bg-white/5">
                <span className="truncate">{localSubName || 'Încarcă .srt / .vtt local...'}</span>
                <Upload className="h-4 w-4 shrink-0 text-red-400" />
                <input type="file" accept=".srt,.vtt,.ass,.sub" onChange={handleLocalSubSelect} className="hidden" />
              </label>
              <button
                type="button"
                onClick={() => setShowAdvancedPanel((v) => !v)}
                className="inline-flex min-h-[40px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/5 hover:text-white whitespace-nowrap"
              >
                {showAdvancedPanel ? 'Ascunde opțiuni' : 'Mai multe opțiuni'}
              </button>
            </div>
          )}
        </div>

        {ffprobeMissing && item && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
            Nu pot detecta pistele audio și subtitrările încorporate: lipsește{' '}
            <code className="text-white">ffprobe/ffmpeg</code> pe NAS (rulează:{' '}
            <code className="text-white">apt-get update && apt-get install -y ffmpeg</code>).
          </div>
        )}

        {(statusMsg || errorMsg) && (
          <div className="px-1">
            {statusMsg && <p className="text-xs font-medium text-emerald-400">{statusMsg}</p>}
            {errorMsg && <p className="text-xs font-medium text-red-400">{errorMsg}</p>}
          </div>
        )}

        {showAdvancedPanel && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Sync + Size + Translate */}
            <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-4 sm:p-5 lg:col-span-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Sincronizare & Aspect Subtitrare
                </h2>
                {item && (
                  <button
                    type="button"
                    onClick={handleCopyStreamUrl}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#090b10] px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-white/5"
                  >
                    {copiedUrl ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-slate-400" />}
                    {copiedUrl ? 'Link copiat' : 'Link VLC / TV'}
                  </button>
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
                    className="inline-flex min-h-[40px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                  >
                    <Minus className="h-3.5 w-3.5" />
                    0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => setOffsetSec((v) => Math.round((v + 0.5) * 10) / 10)}
                    className="inline-flex min-h-[40px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#131722] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => setOffsetSec(0)}
                    className="inline-flex min-h-[40px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#131722] sm:bg-transparent px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5 hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset
                  </button>
                </div>
              </div>

              {item && selectedSubtitleObj && selectedSubtitleObj.lang !== 'ro' && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleTranslateActiveSubtitle()}
                  className="inline-flex min-h-[40px] sm:min-h-[36px] w-full items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                >
                  <Languages className="h-3.5 w-3.5" />
                  {busyAction === 'translate'
                    ? 'Se traduce în română...'
                    : 'Tradu pista activă în română'}
                </button>
              )}
            </div>

            {/* Add or auto-fetch subtitles onto NAS */}
            <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#131722] p-4 sm:p-5 lg:col-span-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  {item ? 'Încarcă .srt sau generează din sunet' : 'Testare video locală'}
                </h2>
                {item && (
                  <button
                    type="button"
                    onClick={onOpenSubtitlesTab}
                    className="text-xs font-medium text-red-400 hover:underline"
                  >
                    Manager Subtitrări →
                  </button>
                )}
              </div>

              {item ? (
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
                    <select
                      value={uploadLang}
                      onChange={(e) => setUploadLang(e.target.value as 'ro' | 'en')}
                      className="min-h-[40px] sm:min-h-[36px] rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-red-500 focus:outline-none"
                    >
                      <option value="ro">Română (.ro.srt)</option>
                      <option value="en">Engleză (.en.srt)</option>
                    </select>
                    <label className="inline-flex min-h-[40px] sm:min-h-[36px] flex-1 sm:flex-none cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#090b10] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5">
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
        )}
      </div>
    </div>
  );
}
