import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { TorrentsResponse } from '../types';
import { apiFetch } from '../utils/auth';
import { fileToBase64, formatBytes, formatEta, formatSpeed } from '../utils/format';

interface TorrentsViewProps {
  data: TorrentsResponse;
  loading: boolean;
  onRefresh: () => void;
  onOpenAddModal: () => void;
  onOpenSearch: () => void;
  defaultDownloadDir: string;
}

export function TorrentsView({
  data,
  loading,
  onRefresh,
  onOpenAddModal,
  onOpenSearch,
  defaultDownloadDir,
}: TorrentsViewProps) {
  const [magnetInput, setMagnetInput] = useState('');
  const [targetDir, setTargetDir] = useState(defaultDownloadDir);
  const [showDirInput, setShowDirInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleQuickAddMagnet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!magnetInput.trim()) return;
    setSubmitting(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/torrents/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet: magnetInput.trim(), downloadDir: targetDir }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare la adăugarea torrentului');
      setMagnetInput('');
      setFeedback('Torrent adăugat în Transmission.');
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Nu s-a putut adăuga torrentul');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTorrentFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSubmitting(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const metainfoBase64 = await fileToBase64(file);
      const res = await apiFetch('/api/torrents/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metainfoBase64, downloadDir: targetDir }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Eroare la încărcarea fișierului .torrent');
      setFeedback(`Fișierul „${file.name}” a fost adăugat.`);
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la încărcare');
    } finally {
      setSubmitting(false);
      e.target.value = '';
    }
  };

  const handleAction = async (id: number, action: 'start' | 'stop' | 'remove' | 'removeData') => {
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/torrents/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Acțiune eșuată');
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare Transmission');
    }
  };

  const activeDownloads = data.torrents.filter((t) => t.status === 4).length;
  const totalDownSpeed = data.torrents.reduce((acc, t) => acc + t.rateDownload, 0);
  const totalUpSpeed = data.torrents.reduce((acc, t) => acc + t.rateUpload, 0);
  const shortDir = targetDir.split('/').filter(Boolean).pop() || targetDir;

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col gap-4 border-b border-white/10 pb-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-slate-100">
            Manager Torrente
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-400">
            Descărcări active și administrare Transmission direct pe NAS.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
          <button
            type="button"
            onClick={onOpenSearch}
            className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-amber-500/35 bg-[#121824] px-3.5 py-2 text-xs sm:text-sm font-medium text-amber-400 transition-colors hover:bg-amber-500/15 whitespace-nowrap"
          >
            <Search className="h-4 w-4" />
            Caută Filme
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#121824] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-200 transition-colors hover:bg-white/5 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Actualizează
          </button>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="col-span-2 sm:col-span-1 inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            Adaugă Torrent
          </button>
        </div>
      </div>

      {/* Metrics row: 2x2 on phones, 4-col on desktop */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-3.5 sm:p-4">
          <div className="text-xs text-slate-400">Transmission</div>
          <div className={`mt-1 text-sm sm:text-base font-semibold ${data.connected ? 'text-emerald-400' : 'text-amber-400'}`}>
            {data.connected ? 'Conectat' : 'Neconectat'}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-3.5 sm:p-4">
          <div className="text-xs text-slate-400">Active</div>
          <div className="font-mono-tabular mt-1 text-base sm:text-lg font-semibold text-slate-100">
            {activeDownloads} / {data.torrents.length}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-3.5 sm:p-4">
          <div className="text-xs text-slate-400">Download</div>
          <div className="font-mono-tabular mt-1 text-base sm:text-lg font-semibold text-slate-100">
            {formatSpeed(totalDownSpeed)}
          </div>
        </div>
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-3.5 sm:p-4">
          <div className="text-xs text-slate-400">Upload</div>
          <div className="font-mono-tabular mt-1 text-base sm:text-lg font-semibold text-slate-100">
            {formatSpeed(totalUpSpeed)}
          </div>
        </div>
      </div>

      {/* Quick add bar */}
      <form
        onSubmit={handleQuickAddMagnet}
        className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-5 space-y-3.5"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              Lipește link Magnet sau URL .torrent
            </label>
            <input
              type="text"
              value={magnetInput}
              onChange={(e) => setMagnetInput(e.target.value)}
              placeholder="magnet:?xt=urn:btih:..."
              className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={submitting || !magnetInput.trim()}
            className="min-h-[44px] rounded-xl sm:rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap sm:w-auto"
          >
            Pornește
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          <label className="inline-flex min-h-[44px] sm:min-h-[38px] flex-1 sm:flex-none cursor-pointer items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/5">
            <Upload className="h-3.5 w-3.5 text-amber-400" />
            <span>Încarcă fișier .torrent</span>
            <input type="file" accept=".torrent" onChange={handleTorrentFileUpload} className="hidden" />
          </label>

          <button
            type="button"
            onClick={() => setShowDirInput((v) => !v)}
            className="inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
            <span className="truncate max-w-[160px] sm:max-w-none">Folder: {shortDir}</span>
            {showDirInput ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
          </button>
        </div>

        {showDirInput && (
          <div>
            <label className="mb-1 block text-xs text-slate-400">Cale completă destinație pe NAS</label>
            <input
              type="text"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              className="font-mono-tabular min-h-[44px] sm:min-h-[40px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-base sm:text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
            />
          </div>
        )}

        {feedback && <p className="text-xs font-medium text-emerald-400">{feedback}</p>}
        {errorMsg && <p className="text-xs font-medium text-red-400">{errorMsg}</p>}
      </form>

      {/* Connection error or empty state */}
      {!data.connected ? (
        <div className="rounded-2xl sm:rounded-xl border border-amber-500/25 bg-[#121824] p-5 sm:p-6">
          <h2 className="font-display text-base font-semibold text-amber-300">
            Transmission RPC nu răspunde din acest mediu
          </h2>
          <p className="mt-2 text-sm text-slate-300">
            {data.error || 'Asigură-te că CineNAS rulează pe NAS326 (unde Transmission ascultă pe 127.0.0.1:9091) sau configurează adresa IP a NAS-ului în Setări.'}
          </p>
        </div>
      ) : data.torrents.length === 0 ? (
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-8 sm:p-10 text-center">
          <p className="text-sm text-slate-300">Nu există torrente în coada Transmission.</p>
          <p className="mt-1 text-xs text-slate-500">
            Caută un film din tab-ul Caută sau lipește un link magnet mai sus.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile & Tablet Cards View (< lg) */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:hidden">
            {data.torrents.map((t) => {
              const pct = Math.round(t.percentDone * 1000) / 10;
              const isRunning = t.status !== 0;
              return (
                <article
                  key={t.id}
                  className="flex flex-col justify-between space-y-3 rounded-2xl border border-white/10 bg-[#121824] p-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="line-clamp-2 break-words text-sm font-semibold leading-snug text-slate-100">
                        {t.name}
                      </h3>
                      <span className="font-mono-tabular shrink-0 text-sm font-semibold text-amber-400">
                        {pct.toFixed(1)}%
                      </span>
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full bg-amber-500 transition-all"
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>

                    <div className="font-mono-tabular flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
                      <span className="text-slate-200">{t.statusText}</span>
                      <span>· {formatBytes(t.sizeWhenDone)}</span>
                      <span>· {formatSpeed(t.rateDownload)}</span>
                      {t.eta > 0 && <span>· ETA {formatEta(t.eta)}</span>}
                    </div>

                    {t.errorString && (
                      <div className="text-xs text-red-400">{t.errorString}</div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-2 border-t border-white/5">
                    {isRunning ? (
                      <button
                        type="button"
                        onClick={() => handleAction(t.id, 'stop')}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#0b0f17] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10"
                      >
                        <Pause className="h-4 w-4 text-amber-400" />
                        Pauză
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAction(t.id, 'start')}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        Reia
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleAction(t.id, 'remove')}
                      aria-label={`Șterge ${t.name}`}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#0b0f17] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-red-500/15 hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" />
                      Elimină
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Desktop Table View (>= lg) */}
          <div className="hidden lg:block overflow-x-auto rounded-xl border border-white/10 bg-[#121824]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/10 text-xs text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Nume</th>
                  <th className="px-4 py-3 font-medium">Stare</th>
                  <th className="px-4 py-3 text-right font-medium">Progres</th>
                  <th className="px-4 py-3 text-right font-medium">Dimensiune</th>
                  <th className="px-4 py-3 text-right font-medium">Download</th>
                  <th className="px-4 py-3 text-right font-medium">ETA</th>
                  <th className="px-4 py-3 text-right font-medium">Acțiuni</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {data.torrents.map((t) => {
                  const pct = Math.round(t.percentDone * 1000) / 10;
                  const isRunning = t.status !== 0;
                  return (
                    <tr key={t.id} className="hover:bg-white/[0.02]">
                      <td className="max-w-md px-4 py-3">
                        <div className="truncate font-medium text-slate-100" title={t.name}>
                          {t.name}
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full bg-amber-500 transition-all"
                            style={{ width: `${Math.min(100, pct)}%` }}
                          />
                        </div>
                        {t.errorString && (
                          <div className="mt-1 text-xs text-red-400">{t.errorString}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-300 whitespace-nowrap">
                        {t.statusText}
                      </td>
                      <td className="font-mono-tabular px-4 py-3 text-right text-slate-200 whitespace-nowrap">
                        {pct.toFixed(1)}%
                      </td>
                      <td className="font-mono-tabular px-4 py-3 text-right text-slate-300 whitespace-nowrap">
                        {formatBytes(t.sizeWhenDone)}
                      </td>
                      <td className="font-mono-tabular px-4 py-3 text-right text-slate-200 whitespace-nowrap">
                        {formatSpeed(t.rateDownload)}
                      </td>
                      <td className="font-mono-tabular px-4 py-3 text-right text-slate-400 whitespace-nowrap">
                        {formatEta(t.eta)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {isRunning ? (
                            <button
                              type="button"
                              onClick={() => handleAction(t.id, 'stop')}
                              title="Pune pe pauză"
                              className="rounded-md border border-white/10 p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                            >
                              <Pause className="h-3.5 w-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleAction(t.id, 'start')}
                              title="Reia"
                              className="rounded-md border border-white/10 p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleAction(t.id, 'remove')}
                            title="Șterge din listă (păstrează fișierele)"
                            className="rounded-md border border-white/10 p-1.5 text-slate-400 hover:bg-red-500/15 hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
