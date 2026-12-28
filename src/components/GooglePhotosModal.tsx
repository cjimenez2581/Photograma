import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CloudDownload,
  Copy,
  ExternalLink,
  Film,
  Loader2,
  LogOut,
  RefreshCw,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { formatFileSize } from '../lib/frameAnalyzer';

interface AuthStatus {
  connected: boolean;
  configured: boolean;
  redirectUri: string;
}

interface PickedPhotoItem {
  id: string;
  type: string;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  createTime: string | null;
  processingStatus: string;
}

interface GooglePhotosModalProps {
  onImportVideo: (file: File) => void;
  onClose: () => void;
}

function parsePollIntervalMs(pollInterval?: string): number {
  if (!pollInterval) return 2500;
  const match = /^(\d+(?:\.\d+)?)s$/i.exec(pollInterval.trim());
  if (!match) return 2500;
  return Math.max(1500, Math.min(10000, Math.round(Number(match[1]) * 1000)));
}

export const GooglePhotosModal: React.FC<GooglePhotosModalProps> = ({
  onImportVideo,
  onClose,
}) => {
  const { t, translateErrorCode } = useI18n();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const [creatingSession, setCreatingSession] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activePickerUri, setActivePickerUri] = useState<string | null>(null);
  const [waitingForSelection, setWaitingForSelection] = useState(false);
  const [pickedItems, setPickedItems] = useState<PickedPhotoItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);

  const [importingItemId, setImportingItemId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{ loaded: number; total: number } | null>(null);

  const oauthPopupRef = useRef<Window | null>(null);
  const oauthPollRef = useRef<number | null>(null);
  const pickerPopupRef = useRef<Window | null>(null);
  const pickerPollRef = useRef<number | null>(null);
  const transferAbortRef = useRef<AbortController | null>(null);

  const stopOAuthPolling = () => {
    if (oauthPollRef.current !== null) {
      window.clearInterval(oauthPollRef.current);
      oauthPollRef.current = null;
    }
  };

  const stopPickerPolling = () => {
    if (pickerPollRef.current !== null) {
      window.clearInterval(pickerPollRef.current);
      pickerPollRef.current = null;
    }
  };

  const fetchAuthStatus = useCallback(async () => {
    setLoadingStatus(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/auth/status', { credentials: 'include' });
      if (!res.ok) {
        setErrorMsg(t('error.gphotosStatus'));
        return;
      }
      const data = (await res.json()) as AuthStatus;
      setStatus(data);
    } catch {
      setErrorMsg(t('error.gphotosServerUnreachable'));
    } finally {
      setLoadingStatus(false);
    }
  }, [t]);

  useEffect(() => {
    void fetchAuthStatus();
    return () => {
      stopOAuthPolling();
      stopPickerPolling();
      transferAbortRef.current?.abort();
    };
  }, [fetchAuthStatus]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importingItemId) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, importingItemId]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!oauthPopupRef.current || event.source !== oauthPopupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopOAuthPolling();
        oauthPopupRef.current = null;
        setConnecting(false);
        setErrorMsg(null);
        void fetchAuthStatus();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopOAuthPolling();
        oauthPopupRef.current = null;
        setConnecting(false);
        setErrorMsg(translateErrorCode(event.data.errorCode, 'error.gphotosAuthFailed'));
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [fetchAuthStatus, translateErrorCode]);

  const handleConnectGooglePhotos = async () => {
    setErrorMsg(null);
    setConnecting(true);
    try {
      const res = await fetch('/api/auth/url', { credentials: 'include' });
      const data = (await res.json()) as { url?: string; errorCode?: string };
      if (!res.ok || !data.url) {
        setConnecting(false);
        setErrorMsg(translateErrorCode(data.errorCode, 'error.gphotosAuthFailed'));
        return;
      }

      const popup = window.open(data.url, 'google_photos_oauth', 'width=560,height=700');
      if (!popup) {
        setConnecting(false);
        setErrorMsg(t('error.gphotosPopupBlocked'));
        return;
      }

      oauthPopupRef.current = popup;
      stopOAuthPolling();
      oauthPollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopOAuthPolling();
        oauthPopupRef.current = null;
        setConnecting(false);
        try {
          const check = await fetch('/api/auth/status', { credentials: 'include' });
          if (check.ok) {
            const nextStatus = (await check.json()) as AuthStatus;
            setStatus(nextStatus);
          }
        } catch {
          // Ignore transient status check errors on manual popup close
        }
      }, 500);
    } catch {
      setConnecting(false);
      setErrorMsg(t('error.gphotosAuthFailed'));
    }
  };

  const handleLogout = async () => {
    stopPickerPolling();
    setErrorMsg(null);
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      setPickedItems([]);
      setActiveSessionId(null);
      setActivePickerUri(null);
      setWaitingForSelection(false);
      await fetchAuthStatus();
    } catch {
      setErrorMsg(t('error.gphotosLogoutFailed'));
    }
  };

  const loadSessionItems = useCallback(
    async (sessionId: string) => {
      stopPickerPolling();
      setWaitingForSelection(false);
      setLoadingItems(true);
      setErrorMsg(null);
      try {
        const res = await fetch(`/api/photos/sessions/${encodeURIComponent(sessionId)}/items`, {
          credentials: 'include',
        });
        const data = (await res.json()) as { items?: PickedPhotoItem[]; errorCode?: string };
        if (!res.ok) {
          if (res.status === 401) {
            await fetchAuthStatus();
          }
          setErrorMsg(translateErrorCode(data.errorCode, 'error.PICKER_ITEMS_LIST_FAILED'));
          return;
        }

        const items = data.items || [];
        setPickedItems(items);
        if (items.length === 0) {
          setErrorMsg(t('error.gphotosNoSelection'));
        }

        void fetch(`/api/photos/sessions/${encodeURIComponent(sessionId)}`, {
          method: 'DELETE',
          credentials: 'include',
        });
        setActiveSessionId(null);
        setActivePickerUri(null);
      } catch {
        setErrorMsg(t('error.PICKER_ITEMS_LIST_FAILED'));
      } finally {
        setLoadingItems(false);
      }
    },
    [fetchAuthStatus, t, translateErrorCode]
  );

  const handleStartPicker = async () => {
    setErrorMsg(null);
    setCreatingSession(true);
    stopPickerPolling();

    try {
      const res = await fetch('/api/photos/sessions', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json()) as {
        id?: string;
        pickerUri?: string;
        pollingConfig?: { pollInterval?: string };
        errorCode?: string;
      };

      if (!res.ok || !data.id || !data.pickerUri) {
        if (res.status === 401) {
          await fetchAuthStatus();
        }
        setErrorMsg(translateErrorCode(data.errorCode, 'error.PICKER_SESSION_CREATE_FAILED'));
        return;
      }

      const sessionId = data.id;
      const autoCloseUri = `${data.pickerUri}/autoclose`;
      setActiveSessionId(sessionId);
      setActivePickerUri(autoCloseUri);
      setWaitingForSelection(true);

      const popup = window.open(autoCloseUri, 'google_photos_picker', 'width=960,height=740');
      pickerPopupRef.current = popup;

      const intervalMs = parsePollIntervalMs(data.pollingConfig?.pollInterval);
      pickerPollRef.current = window.setInterval(async () => {
        try {
          const pollRes = await fetch(`/api/photos/sessions/${encodeURIComponent(sessionId)}`, {
            credentials: 'include',
          });
          if (!pollRes.ok) {
            if (pollRes.status === 401) {
              stopPickerPolling();
              setWaitingForSelection(false);
              await fetchAuthStatus();
            }
            return;
          }
          const pollData = (await pollRes.json()) as { mediaItemsSet?: boolean };
          if (pollData.mediaItemsSet) {
            if (pickerPopupRef.current && !pickerPopupRef.current.closed) {
              pickerPopupRef.current.close();
            }
            await loadSessionItems(sessionId);
          }
        } catch {
          // Retry on next poll tick
        }
      }, intervalMs);
    } catch {
      setErrorMsg(t('error.PICKER_API_ERROR'));
    } finally {
      setCreatingSession(false);
    }
  };

  const handleCancelPickerWait = () => {
    stopPickerPolling();
    if (pickerPopupRef.current && !pickerPopupRef.current.closed) {
      pickerPopupRef.current.close();
    }
    if (activeSessionId) {
      void fetch(`/api/photos/sessions/${encodeURIComponent(activeSessionId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
    }
    setActiveSessionId(null);
    setActivePickerUri(null);
    setWaitingForSelection(false);
  };

  const handleImportPickedVideo = async (item: PickedPhotoItem) => {
    if (importingItemId) return;
    setErrorMsg(null);
    setImportingItemId(item.id);
    setImportProgress({ loaded: 0, total: 0 });

    const controller = new AbortController();
    transferAbortRef.current = controller;

    try {
      const res = await fetch(`/api/photos/media/${encodeURIComponent(item.id)}?kind=video`, {
        credentials: 'include',
        signal: controller.signal,
      });

      if (!res.ok) {
        let errorCode: string | undefined;
        try {
          const errJson = (await res.json()) as { errorCode?: string };
          errorCode = errJson.errorCode;
        } catch {
          // Ignore non-JSON error body
        }
        setErrorMsg(translateErrorCode(errorCode, 'error.gphotosTransferFailed'));
        return;
      }

      const contentLength = Number(res.headers.get('content-length') || 0);
      const contentType = res.headers.get('content-type') || item.mimeType || 'video/mp4';

      let blob: Blob;
      if (res.body) {
        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        let loaded = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            setImportProgress({ loaded, total: contentLength });
          }
        }
        blob = new Blob(chunks, { type: contentType });
      } else {
        blob = await res.blob();
      }

      const safeFilename = item.filename.includes('.') ? item.filename : `${item.filename}.mp4`;
      const videoFile = new File([blob], safeFilename, { type: contentType });
      onImportVideo(videoFile);
      onClose();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setErrorMsg(t('error.gphotosTransferFailed'));
      }
    } finally {
      setImportingItemId(null);
      setImportProgress(null);
      transferAbortRef.current = null;
    }
  };

  const displayCallbackUri =
    typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : status?.redirectUri || '';

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(displayCallbackUri);
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const videoItems = pickedItems.filter(
    (item) => item.type === 'VIDEO' || item.mimeType.startsWith('video/')
  );
  const nonVideoCount = pickedItems.length - videoItems.length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={t('gphotos.modalAria')}
    >
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-xl border border-zinc-800 bg-[#121215] shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-4 bg-[#09090B]">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-zinc-100">
              {t('gphotos.title')}
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">{t('gphotos.subtitle')}</p>
          </div>
          <button
            type="button"
            disabled={Boolean(importingItemId)}
            onClick={onClose}
            aria-label={t('gphotos.closeAria')}
            className="p-2 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="px-4 py-3 rounded-lg border border-red-500/40 bg-red-500/10 text-sm text-red-200 flex items-start justify-between gap-3"
            >
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                aria-label={t('gphotos.closeErrorAria')}
                className="text-red-300 hover:text-red-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {loadingStatus ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-sm text-zinc-400">
              <Loader2 className="w-5 h-5 animate-spin text-[#F59E0B]" />
              <span>{t('gphotos.checkingStatus')}</span>
            </div>
          ) : !status?.configured ? (
            <div className="space-y-5">
              <div className="space-y-1.5">
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  {t('gphotos.setupTitle')}
                </h3>
                <p className="text-sm text-zinc-400 leading-relaxed">{t('gphotos.setupIntro')}</p>
              </div>

              <ol className="space-y-3.5 text-sm text-zinc-300">
                <li className="flex gap-3">
                  <span className="font-mono text-xs text-[#F59E0B] mt-0.5 shrink-0">01.</span>
                  <span>
                    {t('gphotos.setupStep1Prefix')}
                    <strong className="text-zinc-100">{t('gphotos.setupStep1Api')}</strong>
                    {t('gphotos.setupStep1Middle')}
                    <strong className="text-zinc-100">{t('gphotos.setupStep1Type')}</strong>
                    {t('gphotos.setupStep1Suffix')}
                  </span>
                </li>
                <li className="flex gap-3">
                  <span className="font-mono text-xs text-[#F59E0B] mt-0.5 shrink-0">02.</span>
                  <div className="flex-1 min-w-0 space-y-2">
                    <span>{t('gphotos.setupStep2')}</span>
                    <div className="flex items-center gap-2 p-2.5 rounded-lg bg-[#09090B] border border-zinc-800">
                      <code className="font-mono text-xs text-zinc-200 truncate flex-1">
                        {displayCallbackUri}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyCallback}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded bg-zinc-800 text-zinc-200 hover:bg-zinc-700 transition-colors whitespace-nowrap shrink-0"
                      >
                        {copiedUri ? <Check className="w-3.5 h-3.5 text-[#F59E0B]" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedUri ? t('gphotos.copied') : t('gphotos.copy')}</span>
                      </button>
                    </div>
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="font-mono text-xs text-[#F59E0B] mt-0.5 shrink-0">03.</span>
                  <span>
                    {t('gphotos.setupStep3Prefix')}
                    <code className="font-mono text-xs text-zinc-100">GOOGLE_PHOTOS_CLIENT_ID</code>
                    {t('gphotos.setupStep3And')}
                    <code className="font-mono text-xs text-zinc-100">GOOGLE_PHOTOS_CLIENT_SECRET</code>
                    {t('gphotos.setupStep3Suffix')}
                  </span>
                </li>
              </ol>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void fetchAuthStatus()}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t('gphotos.checkConfig')}</span>
                </button>
              </div>
            </div>
          ) : !status.connected ? (
            <div className="py-8 text-center max-w-md mx-auto space-y-5">
              <div className="w-12 h-12 rounded-xl border border-zinc-800 bg-[#09090B] flex items-center justify-center mx-auto">
                <CloudDownload className="w-5 h-5 text-[#F59E0B]" />
              </div>
              <div className="space-y-2">
                <h3 className="font-display text-lg font-semibold text-zinc-100">
                  {t('gphotos.connectTitle')}
                </h3>
                <p className="text-sm text-zinc-400 leading-relaxed">{t('gphotos.connectBody')}</p>
              </div>

              <button
                type="button"
                disabled={connecting}
                onClick={handleConnectGooglePhotos}
                className="inline-flex items-center justify-center gap-3 px-5 py-3 text-sm font-semibold rounded-lg bg-zinc-50 text-zinc-950 hover:bg-white disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                {connecting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                )}
                <span>{connecting ? t('gphotos.connecting') : t('gphotos.connectButton')}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-zinc-800/80">
                <div className="text-xs text-zinc-400">
                  <span className="text-zinc-200 font-medium">{t('gphotos.connectedLabel')}</span>
                  <span className="mx-2" aria-hidden="true">·</span>
                  <span>{t('gphotos.connectedScope')}</span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!waitingForSelection && (
                    <button
                      type="button"
                      disabled={creatingSession || Boolean(importingItemId)}
                      onClick={handleStartPicker}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      {creatingSession ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {pickedItems.length > 0 ? t('gphotos.pickMore') : t('gphotos.openPicker')}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={Boolean(importingItemId)}
                    onClick={handleLogout}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-zinc-800 bg-[#09090B] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{t('gphotos.disconnect')}</span>
                  </button>
                </div>
              </div>

              {waitingForSelection && activeSessionId && (
                <div className="py-10 px-6 rounded-xl border border-zinc-800 bg-[#09090B] text-center space-y-4">
                  <Loader2 className="w-6 h-6 animate-spin text-[#F59E0B] mx-auto" />
                  <div className="space-y-1">
                    <p className="font-display text-base font-semibold text-zinc-100">
                      {t('gphotos.waitingTitle')}
                    </p>
                    <p className="text-xs text-zinc-400 max-w-md mx-auto">
                      {t('gphotos.waitingBody')}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    {activePickerUri && (
                      <a
                        href={activePickerUri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t('gphotos.reopenPicker')}</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void loadSessionItems(activeSessionId)}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] transition-colors whitespace-nowrap"
                    >
                      {t('gphotos.donePicking')}
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelPickerWait}
                      className="px-3.5 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors whitespace-nowrap"
                    >
                      {t('controls.cancel')}
                    </button>
                  </div>
                </div>
              )}

              {loadingItems && (
                <div className="py-12 flex flex-col items-center justify-center gap-3 text-sm text-zinc-400">
                  <Loader2 className="w-5 h-5 animate-spin text-[#F59E0B]" />
                  <span>{t('gphotos.loadingItems')}</span>
                </div>
              )}

              {importingItemId && importProgress && (
                <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 space-y-2.5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="font-medium text-amber-200 flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {t('gphotos.transferring')}
                    </span>
                    <button
                      type="button"
                      onClick={() => transferAbortRef.current?.abort()}
                      className="text-amber-300 hover:text-amber-100 underline shrink-0"
                    >
                      {t('controls.cancel')}
                    </button>
                  </div>
                  <div className="h-1.5 w-full bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#F59E0B] transition-all duration-150"
                      style={{
                        width:
                          importProgress.total > 0
                            ? `${Math.min(100, Math.round((importProgress.loaded / importProgress.total) * 100))}%`
                            : '40%',
                      }}
                    />
                  </div>
                  <div className="font-mono text-[11px] tabular-nums text-zinc-300">
                    {importProgress.total > 0
                      ? t('gphotos.transferredProgress', {
                          loaded: formatFileSize(importProgress.loaded),
                          total: formatFileSize(importProgress.total),
                        })
                      : t('gphotos.transferredBytes', {
                          loaded: formatFileSize(importProgress.loaded),
                        })}
                  </div>
                </div>
              )}

              {!waitingForSelection && !loadingItems && pickedItems.length === 0 && (
                <div className="py-10 px-6 rounded-xl border border-dashed border-zinc-800 bg-[#09090B] text-center space-y-3">
                  <Film className="w-6 h-6 text-zinc-500 mx-auto" />
                  <p className="text-sm font-medium text-zinc-200">{t('gphotos.emptyTitle')}</p>
                  <p className="text-xs text-zinc-400 max-w-sm mx-auto">{t('gphotos.emptyBody')}</p>
                </div>
              )}

              {!waitingForSelection && !loadingItems && pickedItems.length > 0 && (
                <div className="space-y-4">
                  {nonVideoCount > 0 && (
                    <p className="text-xs text-zinc-400">
                      {t(
                        nonVideoCount === 1
                          ? 'gphotos.skippedPhotosSingular'
                          : 'gphotos.skippedPhotosPlural',
                        { count: nonVideoCount }
                      )}
                    </p>
                  )}

                  {videoItems.length === 0 ? (
                    <div className="py-8 px-4 rounded-xl border border-zinc-800 bg-[#09090B] text-center text-sm text-zinc-400">
                      {t('gphotos.onlyPhotosError')}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {videoItems.map((item) => {
                        const isImportingThis = importingItemId === item.id;
                        const isProcessing =
                          item.processingStatus &&
                          item.processingStatus !== 'READY' &&
                          item.processingStatus !== 'UNSPECIFIED';

                        return (
                          <div
                            key={item.id}
                            className="rounded-xl border border-zinc-800 bg-[#09090B] overflow-hidden flex flex-col"
                          >
                            <div className="relative aspect-video bg-zinc-950 overflow-hidden flex items-center justify-center">
                              <img
                                src={`/api/photos/media/${encodeURIComponent(item.id)}?kind=thumb`}
                                alt={item.filename}
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                                className="w-full h-full object-cover relative z-10"
                              />
                              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-zinc-600">
                                <Film className="w-5 h-5" />
                                <span className="text-[11px] font-mono">
                                  {t('gphotos.previewFallback')}
                                </span>
                              </div>
                              <div
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-14 z-20 bg-gradient-to-t from-black/80 to-transparent"
                                aria-hidden="true"
                              />
                              {item.width > 0 && item.height > 0 && (
                                <span className="absolute bottom-2 right-2.5 z-20 font-mono text-[11px] tabular-nums text-zinc-200">
                                  {item.width} × {item.height}
                                </span>
                              )}
                            </div>

                            <div className="p-3.5 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-zinc-100 truncate">
                                  {item.filename}
                                </p>
                                <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
                                  {isProcessing
                                    ? t('gphotos.statusProcessing')
                                    : t('gphotos.statusReady')}
                                </p>
                              </div>

                              <button
                                type="button"
                                disabled={Boolean(importingItemId) || Boolean(isProcessing)}
                                onClick={() => void handleImportPickedVideo(item)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                              >
                                {isImportingThis ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <CloudDownload className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {isImportingThis
                                    ? t('gphotos.importingVideo')
                                    : t('gphotos.loadVideo')}
                                </span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
