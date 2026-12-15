import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  AudioLines,
  Check,
  Copy,
  Download,
  FileVideo,
  Languages,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  Subtitles,
  Trash2,
  Upload,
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

export function PlayerView({
  item,
  libraryItems,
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

  const [selectedSubId, setSelectedSubId] = useState<string>('none');
  const [offsetSec, setOffsetSec] = useState<number>(0);
  const [subSize, setSubSize] = useState<SubSize>('md');
  const [uploadLang, setUploadLang] = useState<'ro' | 'en'>('ro');
  const [autoLang, setAutoLang] = useState<'ro' | 'en'>('ro');
  const [busyAction, setBusyAction] = useState<'upload' | 'auto' | 'translate' | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [resumePromptSec, setResumePromptSec] = useState<number | null>(null);
  const [deleteOrigConvert, setDeleteOrigConvert] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);

  // Pick best default subtitle when switching NAS movie
  useEffect(() => {
    setOffsetSec(0);
    setStatusMsg(null);
    setErrorMsg(null);
    setIsPlaying(false);
    setCurrentTimeSec(0);
    setDurationSec(0);
    lastSavedSecRef.current = 0;

    if (!item) {
      setSelectedSubId('none');
      setResumePromptSec(null);
      return;
    }

    const roTrack = item.subtitles.find((s) => s.lang === 'ro');
    const firstTrack = roTrack || item.subtitles[0];
    setSelectedSubId(firstTrack ? firstTrack.id : 'none');

    const saved = getSavedProgress(item.id);
    if (saved && saved.time > 10 && saved.duration > 0 && saved.time / saved.duration < 0.96) {
      setResumePromptSec(saved.time);
    } else {
      setResumePromptSec(null);
    }
  }, [item]);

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

  // Convert local .srt -> WebVTT blob whenever localSubBase64 or offsetSec changes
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

  const videoSrc = useMemo(() => {
    if (item) return withMediaToken(`/api/stream?id=${encodeURIComponent(item.id)}`) || null;
    return localVideoUrl;
  }, [item, localVideoUrl]);

  const liveSubRevision =
    activeSubGenForItem && activeSubGenForItem.outputSubId === selectedSubId
      ? activeSubGenForItem.cuesCount
      : 0;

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

  const directStreamUrl = useMemo(() => {
    if (!item || typeof window === 'undefined') return '';
    return withMediaToken(`${window.location.origin}/api/stream?id=${encodeURIComponent(item.id)}`) || '';
  }, [item]);

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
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

  const handleTogglePlayPause = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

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
      setStatusMsg(`Subtitrarea „${json.filename}” a fost salvată lângă film.`);
      if (json.id) setSelectedSubId(json.id);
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
      setStatusMsg(
        json.translated
          ? `Subtitrare descărcată (${json.provider || 'online'}) și tradusă automat în română.`
          : `Subtitrarea a fost descărcată (${json.provider || 'online'}) lângă film.`,
      );
      if (Array.isArray(json.subtitles) && json.subtitles.length > 0) {
        const match = json.subtitles.find((s: { lang: string }) => s.lang === autoLang) || json.subtitles[0];
        setSelectedSubId(match.id);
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
      setStatusMsg(`Subtitrare tradusă și salvată în română: ${json.filename}`);
      if (json.id) setSelectedSubId(json.id);
      onRefreshLibrary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la traducere');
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
    <div className="space-y-5 sm:space-y-6">
      {/* Header bar */}
      <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToLibrary}
            className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap shrink-0"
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
              onClick={handleStopPlayback}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/35 bg-[#121824] px-3.5 py-2 text-xs font-medium text-red-200 hover:bg-red-500/15 whitespace-nowrap"
            >
              <Square className="h-3.5 w-3.5 fill-current text-red-400" />
              Stop
            </button>
          )}
          {item && (
            <button
              type="button"
              onClick={handleCopyStreamUrl}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
            >
              {copiedUrl ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-amber-400" />}
              {copiedUrl ? 'Link copiat' : 'Link VLC / TV'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSubtitlesTab}
            className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
          >
            <Subtitles className="h-3.5 w-3.5 text-amber-400" />
            Subtitrări
          </button>
          {item && onDeleteItem && (
            <button
              type="button"
              onClick={() => onDeleteItem(item)}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-red-500/30 bg-[#121824] px-3.5 py-2 text-xs font-medium text-red-300 hover:bg-red-500/15 whitespace-nowrap"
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
                  Fișierul este <strong className="font-semibold">{item.ext}</strong> — telefoanele și browserele nu redau întotdeauna codec-uri Xvid/AC3/DTS direct. Îl poți converti în <strong className="text-slate-100">MP4 (H.264 + AAC)</strong> ca să meargă pe toate dispozitivele sau îl poți deschide în VLC.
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
                      className="h-4 w-4 rounded border-white/20 bg-[#0b0f17] accent-amber-500 shrink-0"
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
                      className="inline-flex min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap"
                    >
                      Se convertește {activeForItem.progress}% · Oprește
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={queuedForItem}
                      onClick={() => onConvertVideo(item.id, deleteOrigConvert)}
                      className="inline-flex min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap"
                    >
                      <FileVideo className="h-4 w-4" />
                      {queuedForItem ? 'În coadă pentru MP4...' : 'Convertește în MP4'}
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={handleCopyStreamUrl}
                  className="min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none rounded-xl sm:rounded-lg border border-amber-400/30 bg-[#0b0f17] px-3.5 py-2 font-medium text-amber-300 hover:bg-amber-500/20 whitespace-nowrap"
                >
                  {copiedUrl ? 'Copiat pentru VLC' : 'Copiază URL VLC'}
                </button>
              </div>
            </div>

            {activeForItem && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/40">
                  <div
                    className="h-full bg-amber-400 transition-all"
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

      {/* Main video stage: edge-to-edge on mobile */}
      <div className={`-mx-4 sm:mx-0 overflow-hidden border-y sm:border border-white/10 bg-black sm:rounded-xl ${sizeClass}`}>
        {videoSrc ? (
          <div className="relative">
            <video
              ref={videoRef}
              key={videoSrc || 'empty'}
              src={videoSrc}
              controls
              playsInline
              crossOrigin="anonymous"
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              onLoadedMetadata={() => {
                const el = videoRef.current;
                if (el && Number.isFinite(el.duration)) setDurationSec(el.duration);
              }}
              onTimeUpdate={handleTimeUpdate}
              className="aspect-video w-full max-h-[42vh] sm:max-h-[56vh] bg-black object-contain"
            >
              {trackSrc && (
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

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#121824] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  className="inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-3.5 w-3.5 fill-current" />
                      Pauză
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Redă
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleStopPlayback}
                  className="inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 hover:text-white"
                >
                  <Square className="h-3.5 w-3.5 fill-current text-red-400" />
                  Stop
                </button>
              </div>
              <span className="font-mono-tabular text-xs text-slate-400">
                {formatDuration(currentTimeSec)}
                {durationSec > 0 ? ` / ${formatDuration(durationSec)}` : ''}
              </span>
            </div>

            {resumePromptSec !== null && (
              <div className="flex flex-col gap-2.5 border-t border-white/10 bg-[#121824] px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
                <span className="text-slate-300">
                  Ai rămas ultima dată la{' '}
                  <strong className="font-mono-tabular text-amber-400">
                    {formatDuration(resumePromptSec)}
                  </strong>
                  .
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleResumePlayback}
                    className="min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-400"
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
          <div className="flex aspect-video min-h-[240px] max-h-[55vh] flex-col items-center justify-center bg-[#0d131e] p-5 sm:p-8 text-center">
            <FileVideo className="h-11 w-11 text-slate-500" />
            <h2 className="font-display mt-3.5 text-base sm:text-lg font-semibold text-slate-200">
              Niciun film selectat pentru redare
            </h2>
            <p className="mt-1.5 max-w-md text-xs sm:text-sm text-slate-400">
              Alege un film din Bibliotecă sau deschide un fișier video și un .srt de pe dispozitiv.
            </p>
            <div className="mt-5 flex w-full max-w-sm flex-col gap-2.5 sm:max-w-none sm:flex-row sm:flex-wrap sm:justify-center">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400">
                <Upload className="h-4 w-4" />
                <span>Alege video (.mp4 / .webm)</span>
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.m4v,.mov"
                  onChange={handleLocalVideoSelect}
                  className="hidden"
                />
              </label>
              <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5">
                <Subtitles className="h-4 w-4 text-amber-400" />
                <span>Alege subtitrare (.srt / .vtt)</span>
                <input
                  type="file"
                  accept=".srt,.vtt"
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
                      className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-amber-300"
                    >
                      <Play className="h-3 w-3 fill-current text-amber-400" />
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
        <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-5 lg:col-span-6">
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
                    onChange={(e) => setSelectedSubId(e.target.value)}
                    className="min-h-[44px] sm:min-h-[38px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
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
                      className="inline-flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      <Languages className="h-3.5 w-3.5" />
                      {busyAction === 'translate'
                        ? 'Se traduce în română...'
                        : 'Tradu pista activă în română'}
                    </button>
                  )}
                </div>
              ) : (
                <label className="flex min-h-[44px] sm:min-h-[38px] w-full cursor-pointer items-center justify-between rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-xs text-slate-200 hover:bg-white/5">
                  <span className="truncate">{localSubName || 'Încarcă .srt / .vtt local...'}</span>
                  <Upload className="h-4 w-4 shrink-0 text-amber-400" />
                  <input type="file" accept=".srt,.vtt" onChange={handleLocalSubSelect} className="hidden" />
                </label>
              )}
            </div>

            <div className="min-w-0">
              <label className="mb-1.5 block text-xs text-slate-400">Dimensiune text</label>
              <div className="grid grid-cols-3 gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] p-1">
                {(['sm', 'md', 'lg'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setSubSize(sz)}
                    className={`min-h-[40px] sm:min-h-[32px] rounded-lg sm:rounded-md py-1.5 text-xs font-medium transition-colors ${
                      subSize === sz
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    {sz === 'sm' ? 'Mic' : sz === 'md' ? 'Normal' : 'Mare'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-4 py-3">
            <div>
              <div className="text-xs text-slate-400">Decalaj timp (Offset)</div>
              <div className="font-mono-tabular text-sm font-semibold text-amber-400">
                {offsetSec > 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center">
              <button
                type="button"
                onClick={() => setOffsetSec((v) => Math.round((v - 0.5) * 10) / 10)}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#121824] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
              >
                <Minus className="h-3.5 w-3.5" />
                0.5s
              </button>
              <button
                type="button"
                onClick={() => setOffsetSec((v) => Math.round((v + 0.5) * 10) / 10)}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#121824] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
              >
                <Plus className="h-3.5 w-3.5" />
                0.5s
              </button>
              <button
                type="button"
                onClick={() => setOffsetSec(0)}
                title="Resetează offset-ul"
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-md border border-white/10 bg-[#121824] sm:bg-transparent px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
          </div>
        </div>

        {/* Add or auto-fetch subtitles onto NAS */}
        <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-5 lg:col-span-6">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            {item ? 'Adaugă subtitrare pe NAS lângă film' : 'Testare video locală'}
          </h2>

          {item ? (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
                <select
                  value={uploadLang}
                  onChange={(e) => setUploadLang(e.target.value as 'ro' | 'en')}
                  className="min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                >
                  <option value="ro">Română (.ro.srt)</option>
                  <option value="en">Engleză (.en.srt)</option>
                </select>
                <label className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5">
                  <Upload className="h-3.5 w-3.5 text-amber-400" />
                  <span>{busyAction === 'upload' ? 'Se încarcă...' : 'Încarcă .srt / .vtt'}</span>
                  <input
                    type="file"
                    accept=".srt,.vtt"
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
                  className="min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                >
                  <option value="ro">Română (ron)</option>
                  <option value="en">Engleză (eng)</option>
                </select>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleAutoSubliminal}
                  className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 text-amber-400" />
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
                        className="inline-flex min-h-[44px] sm:min-h-[34px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-amber-500/35 bg-[#0b0f17] px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/15"
                      >
                        <AudioLines className="h-3.5 w-3.5" />
                        Activează pe NAS
                      </button>
                    ) : activeSubGenForItem ? (
                      <button
                        type="button"
                        onClick={() => onCancelSubtitleGen?.(activeSubGenForItem.id)}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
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
                        className="inline-flex min-h-[44px] sm:min-h-[34px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                      >
                        <AudioLines className="h-3.5 w-3.5" />
                        {queuedSubGenForItem ? 'În coadă...' : 'Generează din sunet'}
                      </button>
                    )}
                  </div>

                  {activeSubGenForItem && (
                    <div className="space-y-1.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-amber-400 transition-all"
                          style={{ width: `${Math.max(4, activeSubGenForItem.progress)}%` }}
                        />
                      </div>
                      {activeSubGenForItem.stage && (
                        <p className="text-xs font-medium text-amber-300">
                          {activeSubGenForItem.stage}
                        </p>
                      )}
                      <p className="font-mono-tabular text-[11px] text-slate-400">
                        Calup {activeSubGenForItem.chunksDone}/{activeSubGenForItem.totalChunks || '?'} ·{' '}
                        {activeSubGenForItem.cuesCount} replici · {activeSubGenForItem.outputFilename}
                      </p>
                      {activeSubGenForItem.latestCues.length > 0 && (
                        <p className="truncate text-xs italic text-amber-200/90">
                          „{activeSubGenForItem.latestCues[activeSubGenForItem.latestCues.length - 1].text}”
                        </p>
                      )}
                    </div>
                  )}

                  {!activeSubGenForItem && lastSubGenHistoryForItem?.status === 'done' && (
                    <p className="text-xs text-emerald-400">
                      Generat din sunet: {lastSubGenHistoryForItem.outputFilename} (
                      {lastSubGenHistoryForItem.cuesCount} replici).
                    </p>
                  )}

                  {(subtitleGenError ||
                    (!activeSubGenForItem && lastSubGenHistoryForItem?.status === 'error')) && (
                    <p className="text-xs font-medium text-red-400">
                      {subtitleGenError || lastSubGenHistoryForItem?.error}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3 text-xs text-slate-400">
              <p>
                Conversia automată <code className="text-slate-200">Windows-1250 → UTF-8</code> și repararea diacriticelor <code className="text-slate-200">ş/ţ → ș/ț</code> rulează automat și pentru fișiere locale.
              </p>
              <div className="flex flex-wrap gap-2">
                <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 font-medium text-slate-200 hover:bg-white/5">
                  <FileVideo className="h-4 w-4 text-amber-400" />
                  <span>Schimbă video local</span>
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.m4v,.mov"
                    onChange={handleLocalVideoSelect}
                    className="hidden"
                  />
                </label>
                {localVideoUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setLiveLocalActive((v) => !v);
                    }}
                    className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl sm:rounded-lg px-3.5 py-2 font-semibold transition-colors ${
                      liveLocalActive
                        ? 'bg-red-500/20 border border-red-400/40 text-red-200 hover:bg-red-500/30'
                        : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                    }`}
                  >
                    <AudioLines className="h-4 w-4" />
                    <span>
                      {liveLocalActive
                        ? liveLocalBusy
                          ? 'Transcriu audio...'
                          : 'Oprește subtitrarea live'
                        : 'Subtitrare live din sunet'}
                    </span>
                  </button>
                )}
              </div>
              {localAiCues.length > 0 && (
                <p className="font-mono-tabular text-xs text-emerald-400">
                  {localAiCues.length} replici generate live din sunet.
                </p>
              )}
            </div>
          )}

          {statusMsg && <p className="text-xs font-medium text-emerald-400">{statusMsg}</p>}
          {errorMsg && <p className="text-xs font-medium text-red-400">{errorMsg}</p>}
        </div>
      </div>
    </div>
  );
}
