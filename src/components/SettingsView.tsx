import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  Power,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { AppConfig, AuthStatusResponse, RemoteAccessStatus } from '../types';
import { apiFetch } from '../utils/auth';
import { APP_VERSION } from '../version';

interface SettingsViewProps {
  config: AppConfig;
  runningOnNas: boolean;
  authStatus: AuthStatusResponse | null;
  onAuthUpdated: (opts: { username?: string; token?: string; mediaToken?: string; cleared?: boolean }) => void;
  onSaveConfig: (next: AppConfig) => Promise<void>;
}

interface GitStatusInfo {
  isGitRepo: boolean;
  commit?: string;
  branch?: string;
  remoteUrl?: string;
}

export function SettingsView({
  config,
  runningOnNas,
  authStatus,
  onAuthUpdated,
  onSaveConfig,
}: SettingsViewProps) {
  const [mediaDirsText, setMediaDirsText] = useState(config.mediaDirs.join('\n'));
  const [transmissionRpcUrl, setTransmissionRpcUrl] = useState(config.transmissionRpcUrl);
  const [transmissionUsername, setTransmissionUsername] = useState(config.transmissionUsername);
  const [transmissionPassword, setTransmissionPassword] = useState(config.transmissionPassword);
  const [defaultDownloadDir, setDefaultDownloadDir] = useState(config.defaultDownloadDir);
  const [openSubtitlesApiKey, setOpenSubtitlesApiKey] = useState(config.openSubtitlesApiKey);
  const [filelistUsername, setFilelistUsername] = useState(config.filelistUsername || '');
  const [filelistPasskey, setFilelistPasskey] = useState('');
  const [clearFilelistPasskey, setClearFilelistPasskey] = useState(false);
  const [flTestBusy, setFlTestBusy] = useState(false);
  const [flTestMsg, setFlTestMsg] = useState<string | null>(null);
  const [flTestErr, setFlTestErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedBlock, setCopiedBlock] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatusInfo | null>(null);
  const [updatingGit, setUpdatingGit] = useState(false);
  const [gitMsg, setGitMsg] = useState<string | null>(null);
  const [gitErr, setGitErr] = useState<string | null>(null);

  // Private account credentials state
  const [authUsernameInput, setAuthUsernameInput] = useState(authStatus?.username || 'admin');
  const [authPasswordInput, setAuthPasswordInput] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);
  const [credsMsg, setCredsMsg] = useState<string | null>(null);
  const [credsErr, setCredsErr] = useState<string | null>(null);

  // Remote private access (Cloudflare Tunnel + Tailscale) state
  const [remoteStatus, setRemoteStatus] = useState<RemoteAccessStatus | null>(null);
  const [remoteMode, setRemoteMode] = useState<'quick' | 'token'>('quick');
  const [tunnelTokenInput, setTunnelTokenInput] = useState('');
  const [remoteAutoStart, setRemoteAutoStart] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteErr, setRemoteErr] = useState<string | null>(null);
  const [copiedRemoteUrl, setCopiedRemoteUrl] = useState(false);
  const [copiedTailscaleCmd, setCopiedTailscaleCmd] = useState(false);
  const [showRemoteLogs, setShowRemoteLogs] = useState(false);
  const [tailscaleBusy, setTailscaleBusy] = useState(false);
  const [tailscaleServeBusy, setTailscaleServeBusy] = useState(false);
  const [tailscaleServeErr, setTailscaleServeErr] = useState<string | null>(null);
  const [tailscaleServeActionUrl, setTailscaleServeActionUrl] = useState<string | null>(null);
  const [copiedTailscaleHttps, setCopiedTailscaleHttps] = useState(false);

  useEffect(() => {
    if (authStatus?.username) {
      setAuthUsernameInput(authStatus.username);
    }
  }, [authStatus?.username]);

  useEffect(() => {
    if (typeof config.filelistUsername === 'string') {
      setFilelistUsername(config.filelistUsername);
    }
  }, [config.filelistUsername]);

  const fetchRemoteStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/remote/status');
      if (res.ok) {
        const json = (await res.json()) as RemoteAccessStatus;
        setRemoteStatus(json);
        setRemoteMode(json.mode || 'quick');
        setRemoteAutoStart(Boolean(json.autoStart));
      }
    } catch {
      // ignore status poll errors
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch('/api/system/git-status');
        if (res.ok && active) {
          setGitStatus((await res.json()) as GitStatusInfo);
        }
      } catch {
        // ignore
      }
    })();
    void fetchRemoteStatus();
    return () => {
      active = false;
    };
  }, [fetchRemoteStatus]);

  // Poll tunnel status while installing or starting
  useEffect(() => {
    if (remoteStatus?.status !== 'installing' && remoteStatus?.status !== 'starting') return;
    const timer = window.setInterval(() => {
      void fetchRemoteStatus();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [remoteStatus?.status, fetchRemoteStatus]);

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCreds(true);
    setCredsMsg(null);
    setCredsErr(null);
    try {
      const res = await apiFetch('/api/auth/set-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: authUsernameInput.trim(),
          password: authPasswordInput,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        username?: string;
        token?: string;
        mediaToken?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut salva contul');
      setAuthPasswordInput('');
      setCredsMsg(`Cont privat activ pentru „${json.username}”. Accesul cere acum user și parolă.`);
      onAuthUpdated({
        username: json.username,
        token: json.token,
        mediaToken: json.mediaToken,
      });
    } catch (err) {
      setCredsErr(err instanceof Error ? err.message : 'Eroare la salvarea contului');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleClearCredentials = async () => {
    setSavingCreds(true);
    setCredsMsg(null);
    setCredsErr(null);
    try {
      const res = await apiFetch('/api/auth/set-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut dezactiva parola');
      setCredsMsg('Parola a fost dezactivată (acces liber doar în rețeaua locală).');
      onAuthUpdated({ cleared: true });
    } catch (err) {
      setCredsErr(err instanceof Error ? err.message : 'Eroare la dezactivare');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleStartRemoteTunnel = async () => {
    setRemoteBusy(true);
    setRemoteErr(null);
    setCredsErr(null);
    try {
      const res = await apiFetch('/api/remote/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: remoteMode,
          tunnelToken: remoteMode === 'token' ? tunnelTokenInput.trim() || undefined : undefined,
          autoStart: remoteAutoStart,
          ...(!authStatus?.passwordEnabled
            ? {
                setupUsername: authUsernameInput.trim(),
                setupPassword: authPasswordInput,
              }
            : {}),
        }),
      });
      const json = (await res.json()) as RemoteAccessStatus & {
        error?: string;
        status?: RemoteAccessStatus;
        auth?: { username: string; token: string; mediaToken: string };
      };
      if (!res.ok) {
        if (json.status && typeof json.status === 'object') {
          setRemoteStatus(json.status);
        }
        throw new Error(json.error || 'Nu s-a putut porni tunelul');
      }
      setRemoteStatus(json);
      if (json.auth) {
        setAuthPasswordInput('');
        setCredsMsg(`Cont privat activ pentru „${json.auth.username}”.`);
        onAuthUpdated(json.auth);
      }
      if (remoteMode === 'token' && tunnelTokenInput.trim()) {
        setTunnelTokenInput('');
      }
    } catch (err) {
      setRemoteErr(err instanceof Error ? err.message : 'Eroare la pornirea accesului de oriunde');
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleStopRemoteTunnel = async () => {
    setRemoteBusy(true);
    setRemoteErr(null);
    try {
      const res = await apiFetch('/api/remote/stop', { method: 'POST' });
      if (res.ok) {
        setRemoteStatus((await res.json()) as RemoteAccessStatus);
      }
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleToggleAutoStart = async (checked: boolean) => {
    setRemoteAutoStart(checked);
    try {
      const res = await apiFetch('/api/remote/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStart: checked, mode: remoteMode }),
      });
      if (res.ok) {
        setRemoteStatus((await res.json()) as RemoteAccessStatus);
      }
    } catch {
      // ignore
    }
  };

  const handleClearSavedToken = async () => {
    setRemoteErr(null);
    const res = await apiFetch('/api/remote/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tunnelToken: '' }),
    });
    if (res.ok) {
      setRemoteStatus((await res.json()) as RemoteAccessStatus);
    }
  };

  const handleConnectTailscale = async () => {
    setTailscaleBusy(true);
    setRemoteErr(null);
    try {
      const res = await apiFetch('/api/remote/tailscale-up', { method: 'POST' });
      const json = (await res.json()) as RemoteAccessStatus & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Nu s-a putut porni Tailscale');
      setRemoteStatus(json);
    } catch (err) {
      setRemoteErr(err instanceof Error ? err.message : 'Eroare Tailscale');
    } finally {
      setTailscaleBusy(false);
    }
  };

  const handleEnableTailscaleHttps = async () => {
    setTailscaleServeBusy(true);
    setTailscaleServeErr(null);
    setTailscaleServeActionUrl(null);
    try {
      const res = await apiFetch('/api/remote/tailscale-serve', { method: 'POST' });
      const json = (await res.json()) as RemoteAccessStatus & { error?: string };
      if (json && typeof json.tailscaleInstalled === 'boolean') {
        setRemoteStatus(json);
      }
      if (json.tailscaleServeActionUrl) {
        setTailscaleServeActionUrl(json.tailscaleServeActionUrl);
      }
      if (!res.ok || json.error) {
        setTailscaleServeErr(json.error || 'Nu s-a putut activa HTTPS prin Tailscale');
      }
    } catch (err) {
      setTailscaleServeErr(err instanceof Error ? err.message : 'Eroare la activarea HTTPS Tailscale');
    } finally {
      setTailscaleServeBusy(false);
    }
  };

  const handleGitUpdate = async (forceRebuild = false) => {
    setUpdatingGit(true);
    setGitMsg(null);
    setGitErr(null);
    try {
      const res = await apiFetch('/api/system/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRebuild }),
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

  const tailscaleInstallCmd = 'curl -fsSL https://tailscale.com/install.sh | sh && tailscale up';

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
ExecStart=/opt/cinenas/node_modules/.bin/tsx /opt/cinenas/server.ts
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
        filelistUsername: filelistUsername.trim(),
        filelistPasskey: filelistPasskey.trim() || undefined,
        clearFilelistPasskey: clearFilelistPasskey || undefined,
      });
      setFilelistPasskey('');
      setClearFilelistPasskey(false);
      setSavedMsg('Configurația a fost salvată.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestFilelist = async () => {
    setFlTestBusy(true);
    setFlTestMsg(null);
    setFlTestErr(null);
    try {
      const res = await apiFetch('/api/torrents/filelist-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: filelistUsername.trim() || undefined,
          passkey: filelistPasskey.trim() || undefined,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; count?: number; error?: string };
      if (!res.ok || !json.ok) {
        setFlTestErr(json.error || 'Nu s-a putut valida conexiunea FileList.');
        return;
      }
      setFlTestMsg('Conexiune FileList.io reușită! Apasă „Salvează setările” dacă nu ai salvat încă.');
    } catch (err) {
      setFlTestErr(err instanceof Error ? err.message : 'Eroare la testarea FileList.');
    } finally {
      setFlTestBusy(false);
    }
  };

  const handleCopyScript = async () => {
    await navigator.clipboard.writeText(nasDeployCommands);
    setCopiedBlock(true);
    setTimeout(() => setCopiedBlock(false), 2000);
  };

  const tunnelActive =
    remoteStatus?.status === 'running' ||
    remoteStatus?.status === 'starting' ||
    remoteStatus?.status === 'installing';

  const effectivePort = remoteStatus?.serverPort || 8080;
  const tailscaleHttpUrl = remoteStatus?.tailscaleIp
    ? `http://${remoteStatus.tailscaleIp}:${effectivePort}`
    : undefined;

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
              : 'Configurează căile de pe NAS326, conexiunea Transmission RPC și accesul privat.'}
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

          <div className="space-y-3 rounded-xl border border-white/10 bg-[#0b0f17]/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                FileList.io (desene animate & filme cu audio RO)
              </span>
              {config.hasFilelistPasskey && !clearFilelistPasskey && (
                <span className="text-[11px] font-medium text-emerald-400">
                  Passkey salvat
                </span>
              )}
            </div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              Introdu <strong className="text-slate-200">Username</strong> și <strong className="text-slate-200">Passkey</strong> (din Profil → API pe filelist.io, <span className="underline">nu parola contului</span>). Passkey-ul rămâne salvat doar pe NAS și nu este afișat înapoi în browser.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Username FileList
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  value={filelistUsername}
                  onChange={(e) => setFilelistUsername(e.target.value)}
                  placeholder="ex. utilizatorul_tau"
                  className="min-h-[42px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  Passkey FileList
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={filelistPasskey}
                  onChange={(e) => {
                    setFilelistPasskey(e.target.value);
                    if (e.target.value) setClearFilelistPasskey(false);
                  }}
                  placeholder={
                    config.hasFilelistPasskey && !clearFilelistPasskey
                      ? '•••••••• (lăsat gol = păstrat)'
                      : 'Passkey din profilul FileList'
                  }
                  className="min-h-[42px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={flTestBusy || (!filelistUsername.trim() && !config.filelistUsername)}
                onClick={() => void handleTestFilelist()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#121824] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${flTestBusy ? 'animate-spin' : ''}`} />
                {flTestBusy ? 'Se testează...' : 'Testează FileList'}
              </button>
              {config.hasFilelistPasskey && (
                <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-400 select-none">
                  <input
                    type="checkbox"
                    checked={clearFilelistPasskey}
                    onChange={(e) => {
                      setClearFilelistPasskey(e.target.checked);
                      if (e.target.checked) setFilelistPasskey('');
                    }}
                    className="h-3.5 w-3.5 rounded border-white/20 bg-[#0b0f17] accent-red-500"
                  />
                  <span>Șterge passkey-ul la salvare</span>
                </label>
              )}
            </div>
            {flTestMsg && <p className="text-[11px] font-medium text-emerald-400">{flTestMsg}</p>}
            {flTestErr && <p className="text-[11px] font-medium text-amber-300">{flTestErr}</p>}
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
        {/* Private Account & Remote Access Without Router */}
        <div className="rounded-2xl sm:rounded-xl border border-amber-500/30 bg-[#121824] p-4 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldCheck className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-base sm:text-lg font-semibold text-slate-100">
                  Server Privat & Acces de oriunde (fără router)
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Intri pe CineNAS de pe telefon sau orice rețea fără port forwarding și fără logare în router. Nimeni nu poate accesa fără utilizator și parolă.
                </p>
              </div>
            </div>
            <span
              className={`font-mono-tabular shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                authStatus?.passwordEnabled
                  ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
            >
              {authStatus?.passwordEnabled
                ? `Blocat (${authStatus.username || 'activ'})`
                : 'Necesită cont'}
            </span>
          </div>

          {/* 1. User & Password Lock */}
          <form onSubmit={handleSaveCredentials} className="space-y-3 border-t border-white/10 pt-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Lock className="h-3.5 w-3.5 text-amber-400" />
              <span>1. Cont Privat (Utilizator & Parolă)</span>
            </div>

            {authStatus?.hasEnvCredentials ? (
              <p className="rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5 text-xs text-slate-300">
                Autentificarea este activă prin variabilele de mediu{' '}
                <code className="text-amber-300">CINENAS_USERNAME</code> /{' '}
                <code className="text-amber-300">CINENAS_PASSWORD</code> (utilizator:{' '}
                <strong className="text-white">{authStatus.username}</strong>).
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-400">
                      Utilizator
                    </label>
                    <input
                      type="text"
                      value={authUsernameInput}
                      onChange={(e) => setAuthUsernameInput(e.target.value)}
                      placeholder="ex: catalin"
                      autoComplete="username"
                      className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-400">
                      {authStatus?.passwordEnabled ? 'Parolă nouă' : 'Parolă (min. 6 caractere)'}
                    </label>
                    <input
                      type="password"
                      value={authPasswordInput}
                      onChange={(e) => setAuthPasswordInput(e.target.value)}
                      placeholder="••••••"
                      autoComplete="new-password"
                      className="min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-base sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={savingCreds || !authUsernameInput.trim() || authPasswordInput.length < 6}
                    className="inline-flex min-h-[44px] sm:min-h-[36px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    {savingCreds
                      ? 'Se salvează...'
                      : authStatus?.passwordEnabled
                        ? 'Actualizează user / parolă'
                        : 'Activează user & parolă'}
                  </button>

                  {authStatus?.passwordEnabled && !tunnelActive && (
                    <button
                      type="button"
                      disabled={savingCreds}
                      onClick={() => void handleClearCredentials()}
                      className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center rounded-xl sm:rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-400 hover:bg-white/5 hover:text-red-300 disabled:opacity-50"
                    >
                      Dezactivează parola
                    </button>
                  )}
                </div>
              </>
            )}

            {credsMsg && <p className="text-xs font-medium text-emerald-400">{credsMsg}</p>}
            {credsErr && <p className="text-xs font-medium text-red-400">{credsErr}</p>}
          </form>

          {/* 2. Encrypted Cloudflare Private Tunnel */}
          <div className="space-y-3 border-t border-white/10 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Globe className="h-3.5 w-3.5 text-amber-400" />
                <span>2. Tunel Privat Criptat HTTPS (Cloudflare)</span>
              </div>
              {remoteStatus && (
                <span className="font-mono-tabular text-[11px] text-slate-400">
                  {remoteStatus.cloudflaredInstalled ? 'cloudflared pregătit' : `Auto-instalare (${remoteStatus.arch})`}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] p-1">
              <button
                type="button"
                disabled={tunnelActive}
                onClick={() => setRemoteMode('quick')}
                className={`min-h-[40px] sm:min-h-[34px] rounded-lg sm:rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                  remoteMode === 'quick'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                Link instant privat
              </button>
              <button
                type="button"
                disabled={tunnelActive}
                onClick={() => setRemoteMode('token')}
                className={`min-h-[40px] sm:min-h-[34px] rounded-lg sm:rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                  remoteMode === 'token'
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                Token propriu (Domeniu fix)
              </button>
            </div>

            {remoteMode === 'token' ? (
              <div className="space-y-2">
                <input
                  type="password"
                  value={tunnelTokenInput}
                  onChange={(e) => setTunnelTokenInput(e.target.value)}
                  placeholder={
                    remoteStatus?.hasTunnelToken
                      ? 'Token privat salvat (lasă gol ca să îl păstrezi)'
                      : 'Lipește tokenul Cloudflare Tunnel din contul tău...'
                  }
                  className="font-mono-tabular min-h-[44px] w-full rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-base sm:text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>
                    În Cloudflare Zero Trust → Tunnels → îndreaptă spre{' '}
                    <code className="text-slate-200">http://127.0.0.1:8080</code>.
                  </span>
                  {remoteStatus?.hasTunnelToken && !tunnelActive && (
                    <button
                      type="button"
                      onClick={() => void handleClearSavedToken()}
                      className="text-red-300 hover:underline"
                    >
                      Șterge token salvat
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                Generează o adresă HTTPS unică privată, criptată cap-coadă și neindexată de Google (<code className="text-slate-300">noindex</code>), accesibilă doar cu user-ul și parola ta.
              </p>
            )}

            <label className="inline-flex min-h-[40px] sm:min-h-0 cursor-pointer items-center gap-2 text-xs text-slate-300 select-none">
              <input
                type="checkbox"
                checked={remoteAutoStart}
                onChange={(e) => void handleToggleAutoStart(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-[#0b0f17] accent-amber-500 shrink-0"
              />
              <span>Pornește tunelul automat când pornește NAS-ul</span>
            </label>

            <div className="flex flex-wrap items-center gap-2.5">
              {tunnelActive ? (
                <button
                  type="button"
                  disabled={remoteBusy}
                  onClick={() => void handleStopRemoteTunnel()}
                  className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-red-500/40 bg-red-500/15 px-4 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-60"
                >
                  <Power className="h-4 w-4" />
                  {remoteBusy ? 'Se oprește...' : 'Oprește accesul extern'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={remoteBusy}
                  onClick={() => void handleStartRemoteTunnel()}
                  className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
                >
                  <Globe className="h-4 w-4" />
                  {remoteBusy ? 'Se conectează...' : 'Pornește accesul de oriunde'}
                </button>
              )}

              {remoteStatus && remoteStatus.logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowRemoteLogs((v) => !v)}
                  className="min-h-[44px] sm:min-h-[38px] rounded-xl sm:rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-400 hover:bg-white/5 hover:text-slate-200"
                >
                  {showRemoteLogs ? 'Ascunde log tunel' : 'Detalii tehnice'}
                </button>
              )}
            </div>

            {remoteStatus?.status === 'installing' && (
              <p className="text-xs font-medium text-amber-300">
                Se descarcă binar oficial cloudflared pe NAS... durează câteva secunde.
              </p>
            )}
            {remoteStatus?.status === 'starting' && (
              <p className="text-xs font-medium text-amber-300">
                Se inițiază conexiunea criptată Cloudflare...
              </p>
            )}

            {remoteStatus?.status === 'running' && (
              <div className="space-y-2 rounded-xl sm:rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5">
                <div className="text-xs font-semibold text-emerald-300">
                  Acces privat activ (protejat cu user și parolă)
                </div>
                {remoteStatus.publicUrl ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <a
                      href={remoteStatus.publicUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono-tabular inline-flex items-center gap-1.5 break-all text-xs font-medium text-white underline decoration-emerald-400/50 hover:text-emerald-200"
                    >
                      <span>{remoteStatus.publicUrl}</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        if (!remoteStatus.publicUrl) return;
                        void navigator.clipboard.writeText(remoteStatus.publicUrl);
                        setCopiedRemoteUrl(true);
                        window.setTimeout(() => setCopiedRemoteUrl(false), 2000);
                      }}
                      className="inline-flex min-h-[40px] sm:min-h-[32px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/30 bg-[#0b0f17] px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
                    >
                      {copiedRemoteUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedRemoteUrl ? 'Copiat' : 'Copiază link'}
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-emerald-100/90">
                    Tunelul privat cu token este conectat. Deschide domeniul configurat în Cloudflare Zero Trust și autentifică-te cu contul tău CineNAS.
                  </p>
                )}
              </div>
            )}

            {(remoteErr || remoteStatus?.error) && (
              <p className="text-xs font-medium text-red-400">
                {remoteErr || remoteStatus?.error}
              </p>
            )}

            {showRemoteLogs && remoteStatus && remoteStatus.logs.length > 0 && (
              <pre className="font-mono-tabular max-h-40 overflow-auto rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] p-3 text-[11px] leading-relaxed text-slate-400">
                {remoteStatus.logs.join('\n')}
              </pre>
            )}
          </div>

          {/* 3. Tailscale Private Mesh (0 Public Exposure) */}
          <div className="space-y-2.5 border-t border-white/10 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                3. Rețea Privată Invizibilă (Tailscale VPN — doar dispozitivele tale)
              </span>
              <span className="font-mono-tabular text-[11px] text-slate-400">
                {remoteStatus?.tailscaleConnected
                  ? 'Conectat'
                  : remoteStatus?.tailscaleInstalled
                    ? 'Neconectat'
                    : 'Neinstalat'}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Alternativă 100% invizibilă pe internet: doar telefonul și laptopul tău logate în Tailscale văd NAS-ul.
            </p>

            {remoteStatus?.tailscaleConnected && tailscaleHttpUrl ? (
              <div className="space-y-2">
                {remoteStatus.tailscaleHttpsUrl ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl sm:rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                        <Lock className="h-3.5 w-3.5" />
                        HTTPS securizat activ (Tailscale)
                      </div>
                      <a
                        href={remoteStatus.tailscaleHttpsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono-tabular inline-flex items-center gap-1.5 break-all text-xs font-medium text-white underline decoration-emerald-400/50 hover:text-emerald-200"
                      >
                        <span>{remoteStatus.tailscaleHttpsUrl}</span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      </a>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (!remoteStatus.tailscaleHttpsUrl) return;
                        void navigator.clipboard.writeText(remoteStatus.tailscaleHttpsUrl);
                        setCopiedTailscaleHttps(true);
                        window.setTimeout(() => setCopiedTailscaleHttps(false), 2000);
                      }}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-[#0b0f17] px-2.5 py-1 text-xs text-emerald-200 hover:bg-emerald-500/20"
                    >
                      {copiedTailscaleHttps ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedTailscaleHttps ? 'Copiat' : 'Copiază HTTPS'}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2.5">
                    <div className="space-y-0.5">
                      <p className="text-xs font-medium text-slate-200">
                        Vrei adresă securizată <code className="text-emerald-300">https://</code> fără avertismente?
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Activează Tailscale Serve pentru portul {effectivePort} (necesită „HTTPS Certificates” pornit în panoul Tailscale).
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={tailscaleServeBusy}
                      onClick={() => void handleEnableTailscaleHttps()}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      {tailscaleServeBusy ? 'Se activează...' : 'Activează HTTPS'}
                    </button>
                  </div>
                )}

                {tailscaleServeErr && (
                  <p className="text-xs font-medium text-amber-300">{tailscaleServeErr}</p>
                )}

                {tailscaleServeActionUrl && (
                  <a
                    href={tailscaleServeActionUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300 underline"
                  >
                    Activează HTTPS Certificates în Tailscale (1 click)
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl sm:rounded-lg border border-emerald-500/20 bg-[#0b0f17] px-3.5 py-2">
                  <div className="font-mono-tabular text-[11px] text-slate-300 break-all">
                    {tailscaleHttpUrl}
                    {remoteStatus.tailscaleDns ? ` · http://${remoteStatus.tailscaleDns}:${effectivePort}` : ''}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(tailscaleHttpUrl);
                      setCopiedTailscaleCmd(true);
                      window.setTimeout(() => setCopiedTailscaleCmd(false), 2000);
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-200 hover:bg-white/5"
                  >
                    {copiedTailscaleCmd ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedTailscaleCmd ? 'Copiat' : 'Copiază IP'}
                  </button>
                </div>
              </div>
            ) : remoteStatus?.tailscaleInstalled ? (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={tailscaleBusy}
                  onClick={() => void handleConnectTailscale()}
                  className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-60"
                >
                  {tailscaleBusy ? 'Se generează link...' : 'Conectează NAS în Tailscale'}
                </button>
                {remoteStatus.tailscaleAuthUrl && (
                  <a
                    href={remoteStatus.tailscaleAuthUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 underline"
                  >
                    Autorizează NAS-ul în Tailscale
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {remoteStatus && !remoteStatus.tunSupported && (
                  <p className="text-[11px] text-amber-300/90">
                    Notă: <code className="text-amber-200">/dev/net/tun</code> nu este activ pe acest sistem — folosește Tunelul Privat Cloudflare de la punctul 2.
                  </p>
                )}
                <div className="flex items-center justify-between gap-2 rounded-xl sm:rounded-lg border border-white/10 bg-[#0b0f17] px-3 py-2">
                  <code className="font-mono-tabular truncate text-[11px] text-slate-300">
                    {tailscaleInstallCmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(tailscaleInstallCmd);
                      setCopiedTailscaleCmd(true);
                      window.setTimeout(() => setCopiedTailscaleCmd(false), 2000);
                    }}
                    className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-white/5"
                  >
                    {copiedTailscaleCmd ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedTailscaleCmd ? 'Copiat' : 'Copiază'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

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
                onClick={() => void handleGitUpdate(false)}
                className="inline-flex min-h-[44px] sm:min-h-[38px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl sm:rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${updatingGit ? 'animate-spin' : ''}`} />
                {updatingGit ? 'Se actualizează...' : 'Actualizează din GitHub'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 font-mono-tabular">
            <span className="rounded-md border border-white/10 bg-[#0b0f17] px-2 py-0.5 text-amber-300">
              v{APP_VERSION}
            </span>
            {gitStatus?.isGitRepo && (
              <span className="text-slate-400">
                Ramură: {gitStatus.branch} · Commit: {gitStatus.commit}
              </span>
            )}
          </div>
          {gitStatus?.isGitRepo ? (
            <div className="space-y-2 text-xs text-slate-400">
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
          {gitErr && (
            <div className="space-y-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3">
              <p className="whitespace-pre-wrap break-words text-xs font-medium text-red-300">{gitErr}</p>
              {gitStatus?.isGitRepo && (
                <button
                  type="button"
                  disabled={updatingGit}
                  onClick={() => void handleGitUpdate(true)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/30 bg-[#0b0f17] px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${updatingGit ? 'animate-spin' : ''}`} />
                  Reîncearcă compilarea
                </button>
              )}
            </div>
          )}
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

