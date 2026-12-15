export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${seconds % 60}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

const PROGRESS_KEY = 'cinenas_progress_v1';

export interface PlaybackProgress {
  time: number;
  duration: number;
  updatedAt: number;
}

export function getSavedProgress(id: string): PlaybackProgress | null {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, PlaybackProgress>;
    return map[id] || null;
  } catch {
    return null;
  }
}

export function savePlaybackProgress(id: string, time: number, duration: number): void {
  if (!id || !Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return;
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    const map: Record<string, PlaybackProgress> = raw ? JSON.parse(raw) : {};
    map[id] = { time, duration, updatedAt: Date.now() };
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSavedProgress(id: string): void {
  if (!id) return;
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return;
    const map: Record<string, PlaybackProgress> = JSON.parse(raw);
    if (id in map) {
      delete map[id];
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

