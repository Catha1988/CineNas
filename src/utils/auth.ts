let memorySessionToken = '';
let memoryMediaToken = '';
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthTokens(sessionToken: string, mediaToken = ''): void {
  memorySessionToken = sessionToken;
  memoryMediaToken = mediaToken;
}

export function clearAuthTokens(): void {
  memorySessionToken = '';
  memoryMediaToken = '';
}

export function getSessionToken(): string {
  return memorySessionToken;
}

export function getMediaToken(): string {
  return memoryMediaToken;
}

export function setUnauthorizedHandler(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb;
}

export function withMediaToken(url: string | undefined): string | undefined {
  if (!url) return url;
  if (!memoryMediaToken) return url;
  if (!url.startsWith('/api/') && !url.startsWith(`${window.location.origin}/api/`)) {
    return url;
  }
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}mt=${encodeURIComponent(memoryMediaToken)}`;
}

export interface ApiFetchInit extends RequestInit {
  timeoutMs?: number;
}

export async function readJsonSafe<T = unknown>(res: Response): Promise<T> {
  const raw = await res.text();
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(
      `Serverul a trimis un răspuns gol (HTTP ${res.status}). Verifică dacă CineNAS rulează și reîncearcă.`,
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(
      `Răspuns invalid de la server (HTTP ${res.status}). Conexiunea a fost întreruptă temporar — reîncearcă.`,
    );
  }
}

export async function apiFetch(input: RequestInfo | URL, init?: ApiFetchInit): Promise<Response> {
  const { timeoutMs, signal: externalSignal, ...rest } = init || {};
  const headers = new Headers(rest.headers || {});
  if (memorySessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memorySessionToken}`);
  }

  let controller: AbortController | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let signal = externalSignal;

  if (timeoutMs && timeoutMs > 0 && !externalSignal && typeof AbortController !== 'undefined') {
    controller = new AbortController();
    signal = controller.signal;
    timeoutId = setTimeout(() => {
      controller?.abort();
    }, timeoutMs);
  }

  try {
    const res = await fetch(input, { credentials: 'same-origin', ...rest, headers, signal });
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (res.status === 401 && !urlStr.startsWith('/api/auth/')) {
      clearAuthTokens();
      onUnauthorizedCallback?.();
    }
    return res;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}
