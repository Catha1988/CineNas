import { useEffect, useState } from 'react';
import { Check, Copy, GitBranch, RefreshCw, Save, Terminal } from 'lucide-react';
import type { AppConfig } from '../types';

interface SettingsViewProps {
  config: AppConfig;
  runningOnNas: boolean;
  onSaveConfig: (next: AppConfig) => Promise<void>;
}

interface GitStatusInfo {
  isGitRepo: boolean;
  commit?: string;
  branch?: string;
  remoteUrl?: string;
}

export function SettingsView({ config, runningOnNas, onSaveConfig }: SettingsViewProps) {
  const [mediaDirsText, setMediaDirsText] = useState(config.mediaDirs.join('\n'));
  const [transmissionRpcUrl, setTransmissionRpcUrl] = useState(config.transmissionRpcUrl);
  const [transmissionUsername, setTransmissionUsername] = useState(config.transmissionUsername);
  const [transmissionPassword, setTransmissionPassword] = useState(config.transmissionPassword);
  const [defaultDownloadDir, setDefaultDownloadDir] = useState(config.defaultDownloadDir);
  const [openSubtitlesApiKey, setOpenSubtitlesApiKey] = useState(config.openSubtitlesApiKey);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedBlock, setCopiedBlock] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatusInfo | null>(null);
  const [updatingGit, setUpdatingGit] = useState(false);
  const [gitMsg, setGitMsg] = useState<string | null>(null);
  const [gitErr, setGitErr] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/system/git-status');
        if (res.ok && active) {
          setGitStatus((await res.json()) as GitStatusInfo);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleGitUpdate = async () => {
    setUpdatingGit(true);
    setGitMsg(null);
    setGitErr(null);
    try {
      const res = await fetch('/api/system/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        alreadyUpToDate?: boolean;
        restarting?: boolean;
        commit?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || 'Eroare la actualizare');
      if (json.alreadyUpToDate) {
        setGitMsg(`CineNAS este deja la zi (${json.commit || 'HEAD'}).`);
        setUpdatingGit(false);
        return;
      }
      setGitMsg(`Actualizat la ${json.commit}. Serverul repornește și pagina se reîncarcă...`);
      const startedWait = Date.now();
      const pollHealth = window.setInterval(async () => {
        if (Date.now() - startedWait > 25000) {
          window.clearInterval(pollHealth);
          setUpdatingGit(false);
          return;
        }
        try {
          const h = await fetch('/api/health');
          if (h.ok) {
            window.clearInterval(pollHealth);
            window.location.reload();
          }
        } catch {
          // still restarting
        }
      }, 2000);
    } catch (err) {
      setGitErr(err instanceof Error ? err.message : 'Actualizarea a eșuat');
      setUpdatingGit(false);
    }
  };

  const nasDeployCommands = `apt-get update && apt-get install -y curl xz-utils unzip libatomic1 ffmpeg
apt-get install -y subliminal || true

# Instalare Node.js 22 LTS pentru ARMv7 (Debian 12 are implicit doar v18)
NODE_TAR=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | awk '/linux-armv7l\\.tar\\.xz$/ {print $2}')
curl -fsSL "https://nodejs.org/dist/latest-v22.x/$NODE_TAR" | tar -xJ -C /usr/local --strip-components=1

mkdir -p /opt/cinenas
# Dezarhivează proiectul descărcat din AI Studio în /opt/cinenas
cd /opt/cinenas
NODE_OPTIONS="--max-old-space-size=512" npm install --legacy-peer-deps
NODE_OPTIONS="--max-old-space-size=512" npm run build

cat << 'EOF' > /etc/systemd/system/cinenas.service
[Unit]
Description=CineNAS Streaming & Torrent Web App
After=network.target transmission-daemon.service

[Service]
Type=simple
WorkingDirectory=/opt/cinenas
Environment=PATH=/usr/local/bin:/usr/bin:/bin
Environment=NODE_ENV=production
Environment=PORT=8080
Environment=NODE_OPTIONS=--max-old-space-size=256
Environment=MEDIA_DIRS=/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/Cinema,/srv/dev-disk-by-uuid-d6d67ec6-6008-414f-b8ea-1b934e67bafc/video
Environment=TRANSMISSION_RPC=http://127.0.0.1:9091/transmission/rpc
ExecStart=/usr/local/bin/npx tsx /opt/cinenas/server.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now cinenas
# Deschide apoi http://192.168.0.120:8080`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      const dirs = mediaDirsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      await onSaveConfig({
        ...config,
        mediaDirs: dirs,
        transmissionRpcUrl: transmissionRpcUrl.trim(),
        transmissionUsername,
        transmissionPassword,
        defaultDownloadDir: defaultDownloadDir.trim(),
        openSubtitlesApiKey: openSubtitlesApiKey.trim(),
      });
      setSavedMsg('Configurația a fost salvată.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyScript = async () => {
    await navigator.clipboard.writeText(nasDeployCommands);
    setCopiedBlock(true);
    setTimeout(() => setCopiedBlock(false), 2000);
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:gap-8">
      <div className="min-w-0 space-y-5 sm:space-y-6 lg:col-span-6">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-slate-100">
            Setări NAS & Conexiuni
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-slate-400">
            {runningOnNas
              ? 'CineNAS rulează direct pe NAS și scanează folderele configurate mai jos.'
              : 'Configurează căile de pe NAS326, conexiunea Transmission RPC și cheia opțională OpenSubtitles.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-6">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Foldere cu filme pe NAS (câte unul pe linie)
            </label>
            <textarea
              rows={3}
              value={mediaDirsText}
              onChange={(e) => setMediaDirsText(e.target.value)}
              className="font-mono-tabular w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              URL Transmission RPC
            </label>
            <input
              type="text"
              value={transmissionRpcUrl}
              onChange={(e) => setTransmissionRpcUrl(e.target.value)}
              className="font-mono-tabular min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                User Transmission (opțional)
              </label>
              <input
                type="text"
                value={transmissionUsername}
                onChange={(e) => setTransmissionUsername(e.target.value)}
                className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Parolă Transmission (opțional)
              </label>
              <input
                type="password"
                value={transmissionPassword}
                onChange={(e) => setTransmissionPassword(e.target.value)}
                className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 focus:border-amber-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Folder implicit descărcări torrente
            </label>
            <input
              type="text"
              value={defaultDownloadDir}
              onChange={(e) => setDefaultDownloadDir(e.target.value)}
              className="font-mono-tabular min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              OpenSubtitles.com API Key (opțional)
            </label>
            <input
              type="password"
              value={openSubtitlesApiKey}
              onChange={(e) => setOpenSubtitlesApiKey(e.target.value)}
              placeholder="Opțional — pe NAS funcționează și Subliminal fără cheie"
              className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-5 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Se salvează...' : 'Salvează setările'}
            </button>
            {savedMsg && <span className="text-xs font-medium text-emerald-400">{savedMsg}</span>}
          </div>
        </form>
      </div>

      <div className="min-w-0 space-y-5 lg:col-span-6">
        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <GitBranch className="h-5 w-5 text-amber-400 shrink-0" />
              <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                Actualizare 1-Click din GitHub
              </h2>
            </div>
            {gitStatus?.isGitRepo && (
              <button
                type="button"
                disabled={updatingGit}
                onClick={handleGitUpdate}
                className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${updatingGit ? 'animate-spin' : ''}`} />
                {updatingGit ? 'Se actualizează...' : 'Actualizează din GitHub'}
              </button>
            )}
          </div>

          {gitStatus?.isGitRepo ? (
            <div className="space-y-2 text-xs text-slate-400">
              <p className="font-mono-tabular text-slate-300">
                Ramură: {gitStatus.branch} · Versiune: {gitStatus.commit}
              </p>
              <p>
                După ce salvezi modificările pe GitHub din AI Studio, apasă butonul de mai sus și NAS-ul descarcă, compilează și repornește automat.
              </p>
            </div>
          ) : (
            <p className="text-xs sm:text-sm text-slate-400">
              După ce conectezi o singură dată NAS-ul la repository-ul tău GitHub, aici va apărea butonul <strong className="text-slate-200">„Actualizează din GitHub”</strong> ca să nu mai descarci manual fișiere ZIP.
            </p>
          )}

          {gitMsg && <p className="text-xs font-medium text-emerald-400">{gitMsg}</p>}
          {gitErr && <p className="text-xs font-medium text-red-400">{gitErr}</p>}
        </div>

        <div className="rounded-2xl sm:rounded-xl border border-white/10 bg-[#121824] p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Terminal className="h-5 w-5 text-amber-400 shrink-0" />
              <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                Instalare pe Zyxel NAS326 (192.168.0.120:8080)
              </h2>
            </div>
            <button
              type="button"
              onClick={handleCopyScript}
              className="inline-flex min-h-[44px] sm:min-h-[38px] items-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5 whitespace-nowrap"
            >
              {copiedBlock ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedBlock ? 'Copiat' : 'Copiază'}
            </button>
          </div>
          <p className="mt-2 text-xs sm:text-sm text-slate-400">
            Descarcă proiectul (Export → Download), urcă-l în <code className="text-slate-200">/opt/cinenas</code> și rulează comenzile de mai jos pentru serviciul systemd pe portul 8080.
          </p>
          <pre className="font-mono-tabular mt-4 max-w-full overflow-x-auto rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] p-3.5 sm:p-4 text-[11px] sm:text-xs leading-relaxed text-slate-300">
            {nasDeployCommands}
          </pre>
        </div>
      </div>
    </div>
  );
}
