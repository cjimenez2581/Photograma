import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;
const MAX_MEDIA_ITEMS_PER_SESSION = 250;

export interface CachedMediaItem {
  id: string;
  baseUrl: string;
  mimeType: string;
  filename: string;
  type: string;
  width: number;
  height: number;
}

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

export interface SessionEntry {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt: number;
  expiresAt: number;
  mediaItems: Map<string, CachedMediaItem>;
}

const globalStore = globalThis as typeof globalThis & {
  __oauthPendingStates?: Map<string, PendingStateEntry>;
  __oauthSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__oauthPendingStates ??= new Map());
const sessions = (globalStore.__oauthSessions ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

const CALLBACK_COPY: Record<string, { lang: string; success: string; failure: string }> = {
  en: {
    lang: 'en',
    success: 'Google Photos connected. This window will close automatically.',
    failure: 'Connection could not be completed. You can close this window and try again.',
  },
  es: {
    lang: 'es',
    success: 'Conexión con Google Photos completada. Esta ventana se cerrará automáticamente.',
    failure: 'No se pudo completar la conexión. Puedes cerrar esta ventana e intentarlo de nuevo.',
  },
  pt: {
    lang: 'pt',
    success: 'Google Photos conectado. Esta janela será fechada automaticamente.',
    failure: 'Não foi possível concluir a conexão. Você pode fechar esta janela e tentar novamente.',
  },
  fr: {
    lang: 'fr',
    success: 'Google Photos connecté. Cette fenêtre va se fermer automatiquement.',
    failure: 'Connexion impossible. Vous pouvez fermer cette fenêtre et réessayer.',
  },
  de: {
    lang: 'de',
    success: 'Google Photos verbunden. Dieses Fenster schließt sich automatisch.',
    failure: 'Verbindung fehlgeschlagen. Du kannst dieses Fenster schließen und es erneut versuchen.',
  },
  it: {
    lang: 'it',
    success: 'Google Photos connesso. Questa finestra si chiuderà automaticamente.',
    failure: 'Connessione non riuscita. Puoi chiudere questa finestra e riprovare.',
  },
  ja: {
    lang: 'ja',
    success: 'Google Photos に接続しました。このウィンドウは自動的に閉じます。',
    failure: '接続を完了できませんでした。このウィンドウを閉じて再試行してください。',
  },
};

function resolveAcceptLanguage(header: string | undefined): { lang: string; success: string; failure: string } {
  if (!header) return CALLBACK_COPY.en;
  const tokens = header
    .split(',')
    .map((part) => part.trim().split(';')[0].toLowerCase().split('-')[0]);
  for (const code of tokens) {
    if (CALLBACK_COPY[code]) return CALLBACK_COPY[code];
  }
  return CALLBACK_COPY.en;
}

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  return originHeader === getExpectedOrigin();
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isAllowedGoogleMediaUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com');
  } catch {
    return false;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function saveSessionEntry(
  sessionId: string,
  accessToken: string,
  expiresInSeconds?: number,
  refreshToken?: string
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  const existing = sessions.get(sessionId);
  sessions.set(sessionId, {
    accessToken,
    refreshToken: refreshToken || existing?.refreshToken,
    tokenExpiresAt: now + Math.max(60, (expiresInSeconds ?? 3500) - 90) * 1000,
    expiresAt: now + SESSION_TTL_MS,
    mediaItems: existing?.mediaItems ?? new Map(),
  });
}

export function getSessionEntry(sessionId: string | undefined): SessionEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function cacheSessionMediaItem(sessionId: string, item: CachedMediaItem): void {
  const entry = getSessionEntry(sessionId);
  if (!entry) return;
  while (entry.mediaItems.size >= MAX_MEDIA_ITEMS_PER_SESSION) {
    const oldestKey = entry.mediaItems.keys().next().value;
    if (!oldestKey) break;
    entry.mediaItems.delete(oldestKey);
  }
  entry.mediaItems.set(item.id, item);
}

export function getSessionMediaItem(
  sessionId: string | undefined,
  itemId: string
): CachedMediaItem | null {
  const entry = getSessionEntry(sessionId);
  if (!entry) return null;
  return entry.mediaItems.get(itemId) ?? null;
}

export function deleteSessionEntry(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorCode?: string,
  acceptLanguage?: string
): string {
  const copy = resolveAcceptLanguage(acceptLanguage);
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', errorCode: errorCode || 'gphotosAuthFailed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success ? copy.success : copy.failure;

  return `<!doctype html>
<html lang="${copy.lang}">
  <head>
    <meta charset="utf-8" />
    <title>Google Photos — Fotograma</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #09090b; color: #fafafa; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      p { max-width: 420px; color: #a1a1aa; font-size: 14px; line-height: 1.6; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
