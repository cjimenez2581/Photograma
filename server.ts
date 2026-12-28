import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createServer as createViteServer } from 'vite';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  cacheSessionMediaItem,
  consumeOAuthState,
  createOAuthState,
  deleteSessionEntry,
  getRedirectUri,
  getSessionEntry,
  getSessionMediaItem,
  isAllowedGoogleMediaUrl,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveSessionEntry,
} from './server/oauthHelpers.ts';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_PHOTOS_PICKER_API = 'https://photospicker.googleapis.com/v1';
const GOOGLE_PHOTOS_SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';

const SAFE_ID_REGEX = /^[a-zA-Z0-9._-]{1,220}$/;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function getOAuthCredentials(): { clientId: string; clientSecret: string } {
  return {
    clientId: (process.env['GOOGLE_PHOTOS_CLIENT_ID'] || '').trim(),
    clientSecret: (process.env['GOOGLE_PHOTOS_CLIENT_SECRET'] || '').trim(),
  };
}

async function getValidAccessToken(sessionId: string | undefined): Promise<string | null> {
  if (!sessionId) return null;
  const entry = getSessionEntry(sessionId);
  if (!entry) return null;

  if (Date.now() < entry.tokenExpiresAt) {
    return entry.accessToken;
  }

  if (entry.refreshToken) {
    const { clientId, clientSecret } = getOAuthCredentials();
    if (clientId && clientSecret) {
      try {
        const refreshResp = await fetch(GOOGLE_TOKEN_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: entry.refreshToken,
          }),
        });
        const data = (await refreshResp.json()) as {
          access_token?: string;
          expires_in?: number;
        };
        if (refreshResp.ok && data.access_token) {
          saveSessionEntry(sessionId, data.access_token, data.expires_in, entry.refreshToken);
          return data.access_token;
        }
      } catch (err) {
        console.error('Google Photos token refresh failed:', err);
      }
    }
  }

  deleteSessionEntry(sessionId);
  return null;
}

app.get('/api/auth/status', async (req, res) => {
  const { clientId, clientSecret } = getOAuthCredentials();
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const token = await getValidAccessToken(sid);
  res.json({
    connected: Boolean(token),
    configured: Boolean(clientId && clientSecret),
    redirectUri: getRedirectUri('/auth/callback'),
  });
});

app.get('/api/auth/url', (_req, res) => {
  const { clientId, clientSecret } = getOAuthCredentials();
  if (!clientId || !clientSecret) {
    res.status(400).json({ errorCode: 'OAUTH_NOT_CONFIGURED' });
    return;
  }

  const { state, nonce } = createOAuthState();
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_BASE,
    maxAge: 10 * 60 * 1000,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri('/auth/callback'),
    response_type: 'code',
    scope: GOOGLE_PHOTOS_SCOPE,
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  });

  res.json({ url: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}` });
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const acceptLanguage = req.headers['accept-language'];
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

  if (error || !code || !consumeOAuthState(state, stateNonce)) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'gphotosAuthFailed', acceptLanguage));
    return;
  }

  try {
    const { clientId, clientSecret } = getOAuthCredentials();
    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: getRedirectUri('/auth/callback'),
      }),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };

    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error || 'TOKEN_EXCHANGE_FAILED');
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    saveSessionEntry(sessionId, tokenData.access_token, tokenData.expires_in, tokenData.refresh_token);

    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.type('html').send(renderOAuthCallbackHtml(true, undefined, acceptLanguage));
  } catch (err) {
    console.error('Google Photos OAuth callback error:', err);
    res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'gphotosAuthFailed', acceptLanguage));
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ errorCode: 'FORBIDDEN_ORIGIN' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  deleteSessionEntry(sid);
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.json({ ok: true });
});

app.post('/api/photos/sessions', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ errorCode: 'FORBIDDEN_ORIGIN' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const accessToken = await getValidAccessToken(sid);
  if (!accessToken) {
    res.status(401).json({ errorCode: 'UNAUTHORIZED' });
    return;
  }

  try {
    const pickerResp = await fetch(`${GOOGLE_PHOTOS_PICKER_API}/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    const data = (await pickerResp.json()) as {
      id?: string;
      pickerUri?: string;
      pollingConfig?: { pollInterval?: string; timeoutIn?: string };
      mediaItemsSet?: boolean;
    };

    if (!pickerResp.ok || !data.id || !data.pickerUri || !data.pickerUri.startsWith('https://')) {
      const status = pickerResp.status === 401 ? 401 : 400;
      res.status(status).json({
        errorCode: status === 401 ? 'UNAUTHORIZED' : 'PICKER_SESSION_CREATE_FAILED',
      });
      return;
    }

    res.json({
      id: data.id,
      pickerUri: data.pickerUri,
      pollingConfig: data.pollingConfig,
      mediaItemsSet: Boolean(data.mediaItemsSet),
    });
  } catch (err) {
    console.error('Failed to create Picker session:', err);
    res.status(500).json({ errorCode: 'PICKER_API_ERROR' });
  }
});

app.get('/api/photos/sessions/:sessionId', async (req, res) => {
  const sessionId = req.params.sessionId;
  if (!SAFE_ID_REGEX.test(sessionId)) {
    res.status(400).json({ errorCode: 'INVALID_SESSION_ID' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const accessToken = await getValidAccessToken(sid);
  if (!accessToken) {
    res.status(401).json({ errorCode: 'UNAUTHORIZED' });
    return;
  }

  try {
    const pollResp = await fetch(
      `${GOOGLE_PHOTOS_PICKER_API}/sessions/${encodeURIComponent(sessionId)}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const data = (await pollResp.json()) as {
      id?: string;
      mediaItemsSet?: boolean;
      pollingConfig?: { pollInterval?: string; timeoutIn?: string };
    };

    if (!pollResp.ok) {
      const status = pollResp.status === 401 ? 401 : 400;
      res.status(status).json({
        errorCode: status === 401 ? 'UNAUTHORIZED' : 'PICKER_SESSION_POLL_FAILED',
      });
      return;
    }

    res.json({
      id: data.id,
      mediaItemsSet: Boolean(data.mediaItemsSet),
      pollingConfig: data.pollingConfig,
    });
  } catch (err) {
    console.error('Failed to poll Picker session:', err);
    res.status(500).json({ errorCode: 'PICKER_SESSION_POLL_FAILED' });
  }
});

app.get('/api/photos/sessions/:sessionId/items', async (req, res) => {
  const sessionId = req.params.sessionId;
  if (!SAFE_ID_REGEX.test(sessionId)) {
    res.status(400).json({ errorCode: 'INVALID_SESSION_ID' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const accessToken = await getValidAccessToken(sid);
  if (!accessToken || !sid) {
    res.status(401).json({ errorCode: 'UNAUTHORIZED' });
    return;
  }

  try {
    const url = new URL(`${GOOGLE_PHOTOS_PICKER_API}/mediaItems`);
    url.searchParams.set('sessionId', sessionId);
    url.searchParams.set('pageSize', '50');

    const itemsResp = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    const data = (await itemsResp.json()) as {
      mediaItems?: Array<{
        id: string;
        createTime?: string;
        type?: string;
        mediaFile?: {
          baseUrl?: string;
          mimeType?: string;
          filename?: string;
          mediaFileMetadata?: {
            width?: number;
            height?: number;
            videoMetadata?: {
              fps?: number;
              processingStatus?: string;
            };
          };
        };
      }>;
    };

    if (!itemsResp.ok) {
      const status = itemsResp.status === 401 ? 401 : 400;
      res.status(status).json({
        errorCode: status === 401 ? 'UNAUTHORIZED' : 'PICKER_ITEMS_LIST_FAILED',
      });
      return;
    }

    const sanitizedItems = (data.mediaItems || [])
      .filter((item) => Boolean(item.id && item.mediaFile?.baseUrl))
      .map((item) => {
        const mf = item.mediaFile!;
        const mimeType = mf.mimeType || (item.type === 'VIDEO' ? 'video/mp4' : 'image/jpeg');
        const filename = mf.filename || `google_photos_${item.id.slice(0, 8)}.mp4`;
        const width = Number(mf.mediaFileMetadata?.width || 0);
        const height = Number(mf.mediaFileMetadata?.height || 0);
        const type = item.type || (mimeType.startsWith('video/') ? 'VIDEO' : 'PHOTO');

        if (mf.baseUrl && isAllowedGoogleMediaUrl(mf.baseUrl)) {
          cacheSessionMediaItem(sid, {
            id: item.id,
            baseUrl: mf.baseUrl,
            mimeType,
            filename,
            type,
            width,
            height,
          });
        }

        return {
          id: item.id,
          type,
          filename,
          mimeType,
          width,
          height,
          createTime: item.createTime || null,
          processingStatus: mf.mediaFileMetadata?.videoMetadata?.processingStatus || 'READY',
        };
      });

    res.json({ items: sanitizedItems });
  } catch (err) {
    console.error('Failed to list Picker media items:', err);
    res.status(500).json({ errorCode: 'PICKER_ITEMS_LIST_FAILED' });
  }
});

app.delete('/api/photos/sessions/:sessionId', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ errorCode: 'FORBIDDEN_ORIGIN' });
    return;
  }

  const sessionId = req.params.sessionId;
  if (!SAFE_ID_REGEX.test(sessionId)) {
    res.status(400).json({ errorCode: 'INVALID_SESSION_ID' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const accessToken = await getValidAccessToken(sid);
  if (!accessToken) {
    res.status(401).json({ errorCode: 'UNAUTHORIZED' });
    return;
  }

  try {
    await fetch(`${GOOGLE_PHOTOS_PICKER_API}/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    res.json({ ok: true });
  } catch {
    res.json({ ok: true });
  }
});

app.get('/api/photos/media/:itemId', async (req, res) => {
  const itemId = req.params.itemId;
  const kind = req.query['kind'] === 'thumb' ? 'thumb' : 'video';

  if (!SAFE_ID_REGEX.test(itemId)) {
    res.status(400).json({ errorCode: 'INVALID_ITEM_ID' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const accessToken = await getValidAccessToken(sid);
  if (!accessToken || !sid) {
    res.status(401).json({ errorCode: 'UNAUTHORIZED' });
    return;
  }

  const cached = getSessionMediaItem(sid, itemId);
  if (!cached || !isAllowedGoogleMediaUrl(cached.baseUrl)) {
    res.status(404).json({ errorCode: 'MEDIA_NOT_FOUND' });
    return;
  }

  const suffix = kind === 'thumb' ? '=w640-h360-c' : cached.type === 'VIDEO' ? '=dv' : '=d';
  const targetUrl = `${cached.baseUrl}${suffix}`;

  try {
    const upstream = await fetch(targetUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      redirect: 'follow',
    });

    if (!upstream.ok || !upstream.body) {
      const status = upstream.status === 401 ? 401 : 400;
      res.status(status).json({
        errorCode: status === 401 ? 'UNAUTHORIZED' : 'MEDIA_UPSTREAM_FAILED',
      });
      return;
    }

    const contentType =
      upstream.headers.get('content-type') ||
      (kind === 'thumb' ? 'image/jpeg' : cached.mimeType || 'video/mp4');
    const contentLength = upstream.headers.get('content-length');

    res.setHeader('Content-Type', contentType);
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
    nodeStream.on('error', (streamErr) => {
      console.error('Stream error while proxying Google Photos media:', streamErr);
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    console.error('Error proxying Google Photos media:', err);
    if (!res.headersSent) {
      res.status(500).json({ errorCode: 'MEDIA_PROXY_FAILED' });
    }
  }
});

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  const httpServer = http.createServer(app);

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Fotograma server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
