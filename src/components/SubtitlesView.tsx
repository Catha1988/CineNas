import { useState } from 'react';
import {
  AudioLines,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Languages,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Upload,
} from 'lucide-react';
import type { MediaItem, SubtitleGenStatusResponse, SubtitleSearchResult } from '../types';
import { apiFetch } from '../utils/auth';
import { fileToBase64 } from '../utils/format';

interface SubtitlesViewProps {
  items: MediaItem[];
  selectedItemId: string;
  onSelectItemId: (id: string) => void;
  hasOpenSubtitlesKey: boolean;
  subtitleGenStatus?: SubtitleGenStatusResponse;
  subtitleGenError?: string | null;
  onStartSubtitleGen?: (videoId: string, lang: 'ro' | 'en') => void;
  onCancelSubtitleGen?: (jobId: string) => void;
  onRefreshSubGenStatus?: () => void;
  onRefreshLibrary: () => void;
  onOpenSettings: () => void;
}

export function SubtitlesView({
  items,
  selectedItemId,
  onSelectItemId,
  hasOpenSubtitlesKey: _hasOpenSubtitlesKey,
  subtitleGenStatus,
  subtitleGenError,
  onStartSubtitleGen,
  onCancelSubtitleGen,
  onRefreshSubGenStatus,
  onRefreshLibrary,
  onOpenSettings: _onOpenSettings,
}: SubtitlesViewProps) {
  const selectedMovie = items.find((m) => m.id === selectedItemId) || items[0] || null;

  // Converter / Diacritic fixer state
  const [sourceFilename, setSourceFilename] = useState('');
  const [sourceBase64, setSourceBase64] = useState<string | null>(null);
  const [offsetSec, setOffsetSec] = useState(0);
  const [previewVtt, setPreviewVtt] = useState('');
  const [targetLang, setTargetLang] = useState<'ro' | 'en'>('ro');
  const [converterMsg, setConverterMsg] = useState<string | null>(null);
  const [converterErr, setConverterErr] = useState<string | null>(null);
  const [busyConvert, setBusyConvert] = useState(false);

  // Search / Subliminal state
  const [searchQuery, setSearchQuery] = useState(selectedMovie?.title || '');
  const [searchLang, setSearchLang] = useState<'ro' | 'en'>('ro');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SubtitleSearchResult[]>([]);
  const [searchHint, setSearchHint] = useState<string | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoTranslateSearch, setAutoTranslateSearch] = useState(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [translatingExistingId, setTranslatingExistingId] = useState<string | null>(null);
  const [busyTranslateUpload, setBusyTranslateUpload] = useState(false);
  const [copiedWhisperCmd, setCopiedWhisperCmd] = useState(false);

  const whisperInstallCmd =
    'apt-get update && apt-get install -y build-essential cmake git curl ffmpeg && git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git /opt/whisper.cpp && cd /opt/whisper.cpp && cmake -B build -DWHISPER_BUILD_TESTS=OFF && cmake --build build -j1 --config Release --target whisper-cli && curl -fsSL -o models/ggml-tiny-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin';

  const handleCopyWhisperCmd = async () => {
    await navigator.clipboard.writeText(whisperInstallCmd);
    setCopiedWhisperCmd(true);
    window.setTimeout(() => setCopiedWhisperCmd(false), 2000);
  };

  const runPreviewConversion = async (base64: string, offset: number) => {
    setBusyConvert(true);
    setConverterErr(null);
    try {
      const res = await apiFetch('/api/subtitle/convert-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentBase64: base64, offsetSeconds: offset }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare la conversie');
      setPreviewVtt(json.vtt || '');
    } catch (err) {
      setConverterErr(err instanceof Error ? err.message : 'Eroare conversie');
    } finally {
      setBusyConvert(false);
    }
  };

  const handlePickLocalSrt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setConverterMsg(null);
    const b64 = await fileToBase64(file);
    setSourceFilename(file.name);
    setSourceBase64(b64);
    setOffsetSec(0);
    await runPreviewConversion(b64, 0);
    e.target.value = '';
  };

  const handleOffsetAdjust = async (delta: number | 'reset') => {
    const next = delta === 'reset' ? 0 : Math.round((offsetSec + delta) * 10) / 10;
    setOffsetSec(next);
    if (sourceBase64) {
      await runPreviewConversion(sourceBase64, next);
    }
  };

  const handleDownloadCleanedVtt = () => {
    if (!previewVtt) return;
    const blob = new Blob([previewVtt], { type: 'text/vtt;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const base = sourceFilename.replace(/\.[^.]+$/, '') || 'subtitrare';
    a.href = url;
    a.download = `${base}.clean.vtt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveToNasMovie = async () => {
    if (!sourceBase64 || !selectedMovie) return;
    setBusyConvert(true);
    setConverterMsg(null);
    setConverterErr(null);
    try {
      const res = await apiFetch('/api/subtitle/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: selectedMovie.id,
          lang: targetLang,
          contentBase64: sourceBase64,
          originalFilename: sourceFilename || 'subtitle.srt',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare la salvare pe NAS');
      setConverterMsg(`Salvat lângă film ca „${json.filename}”.`);
      onRefreshLibrary();
    } catch (err) {
      setConverterErr(err instanceof Error ? err.message : 'Eroare la salvare');
    } finally {
      setBusyConvert(false);
    }
  };

  const handleSearchOpenSubtitles = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setSearchErr(null);
    setSearchHint(null);
    try {
      const res = await apiFetch('/api/subtitle/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: searchQuery.trim(), lang: searchLang }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare la căutare');
      setSearchResults(json.results || []);
      if (json.hint) setSearchHint(json.hint);
    } catch (err) {
      setSearchErr(err instanceof Error ? err.message : 'Eroare la căutare');
    } finally {
      setSearching(false);
    }
  };

  const handleTranslateUploadedSrt = async () => {
    if (!sourceBase64) return;
    setBusyTranslateUpload(true);
    setConverterMsg(null);
    setConverterErr(null);
    try {
      const res = await apiFetch('/api/subtitle/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentBase64: sourceBase64,
          targetLang,
          videoId: selectedMovie?.id,
          saveToNas: false,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Traducerea a eșuat');
      if (json.translatedSrtBase64) setSourceBase64(json.translatedSrtBase64);
      if (json.vtt) setPreviewVtt(json.vtt);
      setConverterMsg(
        `Subtitrarea a fost tradusă în ${targetLang === 'ro' ? 'română' : 'engleză'}. Poți să o salvezi lângă film sau să o descarci.`,
      );
    } catch (err) {
      setConverterErr(err instanceof Error ? err.message : 'Eroare la traducere');
    } finally {
      setBusyTranslateUpload(false);
    }
  };

  const handleTranslateExistingNasSub = async (subtitleId: string) => {
    if (!selectedMovie) return;
    setTranslatingExistingId(subtitleId);
    setSearchErr(null);
    setSearchHint(null);
    try {
      const res = await apiFetch('/api/subtitle/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subtitleId,
          videoId: selectedMovie.id,
          targetLang: 'ro',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Traducerea a eșuat');
      setSearchHint(`Subtitrare tradusă și salvată în română: ${json.filename}`);
      onRefreshLibrary();
    } catch (err) {
      setSearchErr(err instanceof Error ? err.message : 'Eroare la traducerea subtitrării');
    } finally {
      setTranslatingExistingId(null);
    }
  };

  const handleDownloadOpenSubtitle = async (row: SubtitleSearchResult) => {
    if (!selectedMovie || (!row.fileId && !row.downloadUrl && !row.detailUrl)) return;
    setDownloadingId(row.id);
    setSearchErr(null);
    setSearchHint(null);
    try {
      const res = await apiFetch('/api/subtitle/download-opensubtitles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: selectedMovie.id,
          fileId: row.fileId,
          downloadUrl: row.downloadUrl,
          detailUrl: row.detailUrl,
          refererUrl: row.refererUrl,
          lang: searchLang,
          autoTranslate: searchLang === 'ro' ? autoTranslateSearch : false,
          needsTranslation: Boolean(row.needsTranslation),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Descărcare eșuată');
      setSearchHint(
        json.translated
          ? `Subtitrare descărcată și tradusă în română: ${json.filename}`
          : `Subtitrare salvată lângă film: ${json.filename}`,
      );
      onRefreshLibrary();
    } catch (err) {
      setSearchErr(err instanceof Error ? err.message : 'Eroare descărcare');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleRunSubliminal = async () => {
    if (!selectedMovie) return;
    setAutoBusy(true);
    setSearchErr(null);
    setSearchHint(null);
    try {
      const res = await apiFetch('/api/subtitle/auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: selectedMovie.id,
          lang: searchLang,
          autoTranslate: searchLang === 'ro',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Nu am găsit subtitrare online');
      setSearchHint(
        json.translated
          ? `Subtitrare descărcată (${json.provider || 'online'}) și tradusă automat în română: ${json.filename || selectedMovie.title}`
          : `Subtitrarea a fost descărcată automat (${json.provider || 'online'}) pentru ${selectedMovie.title}.`,
      );
      onRefreshLibrary();
    } catch (err) {
      setSearchErr(err instanceof Error ? err.message : 'Eroare descărcare automată');
    } finally {
      setAutoBusy(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="border-b border-white/10 pb-4 sm:pb-5">
        <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-slate-100">
          Subtitrări & Diacritice Română
        </h1>
        <p className="mt-1 text-xs sm:text-sm text-slate-400">
          Repară automat diacriticele (ş/ţ → ș/ț), ajustează sincronizarea sau descarcă subtitrări lângă filme.
        </p>
      </div>

      {/* Movie selector bar */}
      <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              Film țintă de pe NAS
            </label>
            {items.length > 0 ? (
              <select
                value={selectedMovie?.id || ''}
                onChange={(e) => {
                  const nextId = e.target.value;
                  onSelectItemId(nextId);
                  const found = items.find((m) => m.id === nextId);
                  if (found) setSearchQuery(found.title);
                }}
                className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
              >
                {items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title} ({m.ext} · {m.subtitles.length} sub)
                  </option>
                ))}
              </select>
            ) : (
              <div className="rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-xs text-slate-400">
                Niciun film detectat încă pe NAS — poți testa mai jos conversia și repararea diacriticelor pe orice fișier .srt.
              </div>
            )}
          </div>

          <div className="min-w-0 lg:col-span-5">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              Subtitrări detectate lângă film
            </label>
            <div className="flex min-h-[44px] flex-col justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-xs text-slate-300">
              {selectedMovie && selectedMovie.subtitles.length > 0 ? (
                selectedMovie.subtitles.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-emerald-400"
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="break-all">{s.filename}</span>
                    </span>
                    {s.lang !== 'ro' && (
                      <button
                        type="button"
                        disabled={translatingExistingId === s.id}
                        onClick={() => void handleTranslateExistingNasSub(s.id)}
                        className="inline-flex min-h-[36px] sm:min-h-[28px] items-center gap-1 rounded-lg sm:rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Languages className="h-3 w-3" />
                        {translatingExistingId === s.id ? 'Traduc...' : 'Tradu în RO'}
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <span className="text-slate-500">Nicio subtitrare lângă filmul selectat</span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-12">
        {/* Left: SRT -> VTT converter & diacritics */}
        <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-6 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Reparare Diacritice & Decalaj
            </h2>
            <label className="inline-flex min-h-[44px] sm:min-h-[38px] cursor-pointer items-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap">
              <Upload className="h-3.5 w-3.5" />
              <span>Încarcă .srt / .vtt</span>
              <input type="file" accept=".srt,.vtt" onChange={handlePickLocalSrt} className="hidden" />
            </label>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-4 py-3">
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-slate-200">
                {sourceFilename || 'Niciun fișier încărcat'}
              </div>
              <div className="font-mono-tabular text-xs text-amber-400">
                Decalaj aplicat: {offsetSec > 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center sm:gap-1.5">
              <button
                type="button"
                onClick={() => handleOffsetAdjust(-0.5)}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3 py-1.5 text-xs text-slate-200 hover:bg-white/10"
              >
                <Minus className="h-3.5 w-3.5" />
                0.5s
              </button>
              <button
                type="button"
                onClick={() => handleOffsetAdjust(0.5)}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3 py-1.5 text-xs text-slate-200 hover:bg-white/10"
              >
                <Plus className="h-3.5 w-3.5" />
                0.5s
              </button>
              <button
                type="button"
                onClick={() => handleOffsetAdjust('reset')}
                aria-label="Resetează decalajul"
                className="inline-flex min-h-[44px] sm:min-h-[34px] sm:min-w-[34px] items-center justify-center gap-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] sm:bg-transparent px-2.5 py-1.5 text-xs text-slate-300 hover:text-slate-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="sm:hidden">Reset</span>
              </button>
            </div>
          </div>

          <textarea
            readOnly
            rows={6}
            value={
              busyConvert
                ? 'Se convertește și se normalizează diacriticele...'
                : previewVtt || 'Previzualizarea WebVTT (UTF-8 + ș/ț corectate) va apărea aici după încărcarea unui fișier .srt.'
            }
            className="font-mono-tabular w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] p-3.5 text-xs leading-relaxed text-slate-300 focus:outline-none sm:min-h-[180px]"
          />

          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <button
                type="button"
                disabled={!sourceBase64 || busyConvert || busyTranslateUpload}
                onClick={() => void handleTranslateUploadedSrt()}
                className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-amber-500/35 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/15 disabled:opacity-40"
              >
                <Languages className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {busyTranslateUpload
                    ? 'Se traduce...'
                    : `Tradu în ${targetLang === 'ro' ? 'Română' : 'Engleză'}`}
                </span>
              </button>
              <button
                type="button"
                disabled={!previewVtt}
                onClick={handleDownloadCleanedVtt}
                className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-40"
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">Descarcă .vtt curat</span>
              </button>

              {selectedMovie && (
                <>
                  <select
                    value={targetLang}
                    onChange={(e) => setTargetLang(e.target.value as 'ro' | 'en')}
                    className="min-h-[44px] sm:min-h-[36px] rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-xs text-slate-200"
                  >
                    <option value="ro">Limbă: RO</option>
                    <option value="en">Limbă: EN</option>
                  </select>
                  <button
                    type="button"
                    disabled={!sourceBase64 || busyConvert || busyTranslateUpload}
                    onClick={handleSaveToNasMovie}
                    className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                  >
                    Salvează lângă film
                  </button>
                </>
              )}
            </div>
            {converterMsg && <p className="text-xs font-medium text-emerald-400">{converterMsg}</p>}
            {converterErr && <p className="text-xs font-medium text-red-400">{converterErr}</p>}
          </div>
        </div>

        {/* Right: Subliminal & OpenSubtitles search */}
        <div className="min-w-0 space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-6 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Căutare & Descărcare Subtitrări
            </h2>
            {selectedMovie && (
              <button
                type="button"
                disabled={autoBusy}
                onClick={handleRunSubliminal}
                className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {autoBusy ? 'Se caută...' : 'Descarcă automat'}
              </button>
            )}
          </div>

          <form onSubmit={handleSearchOpenSubtitles} className="space-y-2.5">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Titlu (ex. Captain Planet S01E01) sau link SubtitleCat / RegieLive"
                className="min-h-[44px] sm:min-h-[38px] min-w-0 flex-1 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <div className="flex gap-2">
                <select
                  value={searchLang}
                  onChange={(e) => setSearchLang(e.target.value as 'ro' | 'en')}
                  className="min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
                >
                  <option value="ro">Română</option>
                  <option value="en">Engleză</option>
                </select>
                <button
                  type="submit"
                  disabled={searching || !searchQuery.trim()}
                  className="inline-flex min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
                >
                  <Search className="h-3.5 w-3.5 text-amber-400" />
                  {searching ? 'Caut...' : 'Caută'}
                </button>
              </div>
            </div>
            {searchLang === 'ro' && (
              <label className="flex min-h-[44px] sm:min-h-[30px] cursor-pointer items-center gap-2.5 text-xs text-slate-400 select-none">
                <input
                  type="checkbox"
                  checked={autoTranslateSearch}
                  onChange={(e) => setAutoTranslateSearch(e.target.checked)}
                  className="h-4 w-4 rounded border-white/20 bg-[#0b0f17] accent-amber-500 shrink-0"
                />
                <span>Tradu automat în română subtitrările străine (SubtitleCat)</span>
              </label>
            )}
          </form>

          {searchHint && <p className="text-xs font-medium text-emerald-400">{searchHint}</p>}
          {searchErr && <p className="text-xs font-medium text-red-400">{searchErr}</p>}

          {searchResults.length > 0 && (
            <div className="max-h-72 overflow-y-auto rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] divide-y divide-white/5">
              {searchResults.map((row) => {
                const willTranslate = Boolean(
                  row.needsTranslation && searchLang === 'ro' && autoTranslateSearch,
                );
                return (
                  <div
                    key={row.id}
                    className="flex flex-col gap-2.5 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-100">{row.filename}</div>
                      <div className="mt-0.5 truncate text-slate-400">
                        {row.provider}
                        {row.release ? ` · ${row.release}` : ''} · {row.language.toUpperCase()}
                        {typeof row.downloads === 'number' ? ` · ${row.downloads} descărcări` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={
                        !selectedMovie ||
                        (!row.fileId && !row.downloadUrl && !row.detailUrl) ||
                        downloadingId === row.id
                      }
                      onClick={() => handleDownloadOpenSubtitle(row)}
                      className="min-h-[44px] sm:min-h-[34px] w-full sm:w-auto rounded-xl sm:rounded-md bg-amber-500 px-3.5 py-2 sm:py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {downloadingId === row.id
                        ? willTranslate
                          ? 'Se descarcă & traduce...'
                          : 'Se salvează...'
                        : willTranslate
                          ? 'Descarcă & Tradu RO'
                          : 'Salvează lângă film'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {selectedMovie && onStartSubtitleGen && (() => {
            const activeJob =
              subtitleGenStatus?.activeJob?.videoId === selectedMovie.id
                ? subtitleGenStatus.activeJob
                : null;
            const isQueued = Boolean(
              subtitleGenStatus?.queue.some((q) => q.videoId === selectedMovie.id),
            );
            const lastDone = subtitleGenStatus?.history.find(
              (h) => h.videoId === selectedMovie.id && h.status === 'done',
            );
            const lastErr = subtitleGenStatus?.history.find(
              (h) => h.videoId === selectedMovie.id && h.status === 'error',
            );
            return (
              <div className="space-y-3 border-t border-white/10 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-display text-sm font-semibold text-slate-100">
                      Generează subtitrare din sunet{' '}
                      {subtitleGenStatus?.engine === 'whisper-local' ? '(Whisper NAS)' : '(AI)'}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Pentru filme vechi fără subtitrare — transcrie dialogul audio și îl salvează progresiv ca .srt în {searchLang === 'ro' ? 'română' : 'engleză'}.
                    </p>
                  </div>
                  {subtitleGenStatus?.aiConfigured === false ? (
                    onRefreshSubGenStatus && (
                      <button
                        type="button"
                        onClick={onRefreshSubGenStatus}
                        className="inline-flex min-h-[44px] sm:min-h-[36px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3.5 w-3.5 text-amber-400" />
                        Verifică motorul
                      </button>
                    )
                  ) : activeJob ? (
                    <button
                      type="button"
                      onClick={() => onCancelSubtitleGen?.(activeJob.id)}
                      className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      Oprește ({activeJob.progress}%)
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isQueued}
                      onClick={() => onStartSubtitleGen(selectedMovie.id, searchLang)}
                      className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
                    >
                      <AudioLines className="h-3.5 w-3.5" />
                      {isQueued ? 'În coadă...' : 'Generează din sunet'}
                    </button>
                  )}
                </div>

                {subtitleGenStatus?.aiConfigured === false && (
                  <div className="space-y-2.5 rounded-xl sm:rounded-lg border border-amber-500/25 bg-[#0b0f17] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-200">
                        Activează transcrierea locală direct pe NAS (Whisper offline, gratuit):
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyWhisperCmd()}
                        className="inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                      >
                        {copiedWhisperCmd ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedWhisperCmd ? 'Copiat' : 'Copiază comanda SSH'}
                      </button>
                    </div>
                    <pre className="font-mono-tabular max-w-full overflow-x-auto rounded-lg border border-white/10 bg-black/50 p-2.5 text-[11px] leading-relaxed text-slate-300">
                      {whisperInstallCmd}
                    </pre>
                    <p className="text-[11px] text-slate-400">
                      Rulează comanda o singură dată în PowerShell (SSH pe NAS), apoi apasă „Verifică motorul”.
                    </p>
                  </div>
                )}

                {activeJob && (
                  <div className="space-y-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] p-3">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full bg-amber-400 transition-all"
                        style={{ width: `${Math.max(4, activeJob.progress)}%` }}
                      />
                    </div>
                    {activeJob.stage && (
                      <p className="text-xs font-medium text-amber-300">
                        {activeJob.stage}
                      </p>
                    )}
                    <p className="font-mono-tabular text-[11px] text-slate-400">
                      Calup {activeJob.chunksDone}/{activeJob.totalChunks || '?'} ·{' '}
                      {activeJob.cuesCount} replici · {activeJob.outputFilename}
                    </p>
                    {activeJob.latestCues.length > 0 && (
                      <p className="truncate text-xs italic text-amber-200/90">
                        „{activeJob.latestCues[activeJob.latestCues.length - 1].text}”
                      </p>
                    )}
                  </div>
                )}

                {!activeJob && lastDone && (
                  <p className="text-xs font-medium text-emerald-400">
                    Subtitrare generată: {lastDone.outputFilename} ({lastDone.cuesCount} replici).
                  </p>
                )}

                {(subtitleGenError || (!activeJob && lastErr)) && (
                  <p className="text-xs font-medium text-red-400">
                    {subtitleGenError || lastErr?.error}
                  </p>
                )}
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
