import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import {
  AnalyzedFrame,
  AnalyzerError,
  VideoMeta,
  captureNativePngAtTime,
  classifyClarityTier,
  formatFileSize,
  formatTimecode,
  sanitizeBaseName,
  triggerBlobDownload,
} from '../lib/frameAnalyzer';

interface FrameLightboxProps {
  frame: AnalyzedFrame;
  framesList: AnalyzedFrame[];
  videoUrl: string;
  videoMeta: VideoMeta;
  referencePeakComposite: number;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onNavigate: (frame: AnalyzedFrame) => void;
  onUpdateFrame: (updated: AnalyzedFrame) => void;
  onClose: () => void;
}

interface NativeSnapshot {
  objectUrl: string;
  blob: Blob;
  width: number;
  height: number;
  timestamp: number;
  clarityScore: number;
  sharpnessScore: number;
  exposurePercent: number;
  laplacianVariance: number;
  edgeEnergy: number;
  dHash: bigint;
}

export const FrameLightbox: React.FC<FrameLightboxProps> = ({
  frame,
  framesList,
  videoUrl,
  videoMeta,
  referencePeakComposite,
  isSelected,
  onToggleSelect,
  onNavigate,
  onUpdateFrame,
  onClose,
}) => {
  const { t, translateErrorCode } = useI18n();
  const [snapshot, setSnapshot] = useState<NativeSnapshot | null>(null);
  const [loadingNative, setLoadingNative] = useState(true);
  const [zoomActualPixels, setZoomActualPixels] = useState(false);
  const [activeTimestamp, setActiveTimestamp] = useState(frame.timestamp);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const previousUrlRef = useRef<string | null>(null);

  const currentIdx = framesList.findIndex((f) => f.id === frame.id);
  const prevFrame = currentIdx > 0 ? framesList[currentIdx - 1] : null;
  const nextFrame = currentIdx >= 0 && currentIdx < framesList.length - 1 ? framesList[currentIdx + 1] : null;

  useEffect(() => {
    setActiveTimestamp(frame.timestamp);
    setZoomActualPixels(false);
  }, [frame.id, frame.timestamp]);

  useEffect(() => {
    let cancelled = false;
    setLoadingNative(true);
    setErrorMsg(null);

    captureNativePngAtTime(videoUrl, activeTimestamp, referencePeakComposite)
      .then((res) => {
        if (cancelled) {
          URL.revokeObjectURL(res.objectUrl);
          return;
        }
        if (previousUrlRef.current) {
          URL.revokeObjectURL(previousUrlRef.current);
        }
        previousUrlRef.current = res.objectUrl;
        setSnapshot({
          objectUrl: res.objectUrl,
          blob: res.blob,
          width: res.width,
          height: res.height,
          timestamp: activeTimestamp,
          clarityScore: res.clarityScore,
          sharpnessScore: res.sharpnessScore,
          exposurePercent: res.exposurePercent,
          laplacianVariance: res.metrics.laplacianVariance,
          edgeEnergy: res.metrics.edgeEnergy,
          dHash: res.dHash,
        });
        setLoadingNative(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const code = err instanceof AnalyzerError ? err.code : undefined;
        setErrorMsg(translateErrorCode(code, 'error.nativeSnapshotGeneric'));
        setLoadingNative(false);
      });

    return () => {
      cancelled = true;
    };
  }, [videoUrl, activeTimestamp, referencePeakComposite, translateErrorCode]);

  useEffect(() => {
    return () => {
      if (previousUrlRef.current) {
        URL.revokeObjectURL(previousUrlRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && prevFrame) onNavigate(prevFrame);
      if (e.key === 'ArrowRight' && nextFrame) onNavigate(nextFrame);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onNavigate, prevFrame, nextFrame]);

  const nudgeTimestamp = (delta: number) => {
    const next = Math.max(
      0,
      Math.min(Math.max(0, videoMeta.duration - 0.02), Number((activeTimestamp + delta).toFixed(3)))
    );
    setActiveTimestamp(next);
  };

  const hasTimestampChanged = Math.abs(activeTimestamp - frame.timestamp) > 0.005;

  const handleApplyRefinement = () => {
    if (!snapshot) return;
    const tier = classifyClarityTier(snapshot.clarityScore);
    onUpdateFrame({
      ...frame,
      timestamp: snapshot.timestamp,
      thumbnailUrl: snapshot.objectUrl,
      clarityScore: snapshot.clarityScore,
      sharpnessScore: snapshot.sharpnessScore,
      exposurePercent: snapshot.exposurePercent,
      tier,
      dHash: snapshot.dHash,
      metrics: {
        ...frame.metrics,
        laplacianVariance: snapshot.laplacianVariance,
        edgeEnergy: snapshot.edgeEnergy,
      },
    });
  };

  const handleDownloadCurrentPng = () => {
    if (!snapshot) return;
    const baseName = sanitizeBaseName(videoMeta.name);
    const tc = formatTimecode(snapshot.timestamp).replace(/[:.]/g, '-');
    triggerBlobDownload(
      snapshot.blob,
      `${baseName}_${tc}_${snapshot.width}x${snapshot.height}_${t('export.fileClarityTag')}${snapshot.clarityScore}.png`
    );
  };

  const displayClarity = snapshot ? snapshot.clarityScore : frame.clarityScore;
  const displaySharpness = snapshot ? snapshot.sharpnessScore : frame.sharpnessScore;
  const displayExposure = snapshot ? snapshot.exposurePercent : frame.exposurePercent;
  const displayTierLabel = t(`tier.${classifyClarityTier(displayClarity)}`);

  return (
    <div
      className="fixed inset-0 z-50 bg-[#050507]/95 backdrop-blur-sm flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={t('lightbox.ariaLabel')}
    >
      <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-zinc-800/90 bg-[#09090B]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-display font-semibold text-base text-zinc-100 whitespace-nowrap shrink-0">
            {t('lightbox.title')}
          </span>
          <span className="text-zinc-600" aria-hidden="true">/</span>
          <span className="font-mono text-xs tabular-nums text-zinc-400 truncate">
            {formatTimecode(activeTimestamp)} ·{' '}
            {t('workspace.resolution', { width: videoMeta.width, height: videoMeta.height })} ·{' '}
            {t('lightbox.losslessLabel')}
            {snapshot ? ` · ${formatFileSize(snapshot.blob.size)}` : ''}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setZoomActualPixels((z) => !z)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            {zoomActualPixels ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{zoomActualPixels ? t('lightbox.fitScreen') : t('lightbox.zoomActual')}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleSelect(frame.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              isSelected
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <Check className="w-3.5 h-3.5" />
            <span>{isSelected ? t('lightbox.selected') : t('lightbox.select')}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadCurrentPng}
            disabled={!snapshot || loadingNative}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('lightbox.downloadPng')}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('lightbox.closeAria')}
            className="p-2 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 flex items-center justify-center overflow-auto p-6">
        {prevFrame && (
          <button
            type="button"
            onClick={() => onNavigate(prevFrame)}
            aria-label={t('lightbox.prevAria')}
            className="fixed left-4 top-1/2 -translate-y-1/2 z-20 p-2.5 rounded-lg bg-zinc-900/90 border border-zinc-800 text-zinc-200 hover:bg-zinc-800 transition-colors"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {nextFrame && (
          <button
            type="button"
            onClick={() => onNavigate(nextFrame)}
            aria-label={t('lightbox.nextAria')}
            className="fixed right-4 top-1/2 -translate-y-1/2 z-20 p-2.5 rounded-lg bg-zinc-900/90 border border-zinc-800 text-zinc-200 hover:bg-zinc-800 transition-colors"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}

        {errorMsg ? (
          <div className="text-center max-w-md px-6 py-8 border border-zinc-800 rounded-xl bg-zinc-900/60">
            <p className="text-sm text-red-400">{errorMsg}</p>
          </div>
        ) : (
          <div className={zoomActualPixels ? 'm-auto' : 'relative max-w-full max-h-full flex items-center justify-center'}>
            <img
              src={snapshot?.objectUrl ?? frame.thumbnailUrl}
              alt={t('lightbox.frameAlt', { timecode: formatTimecode(activeTimestamp) })}
              referrerPolicy="no-referrer"
              className={
                zoomActualPixels
                  ? 'max-w-none block border border-zinc-800 shadow-2xl'
                  : 'max-w-full max-h-[calc(100vh-210px)] object-contain block border border-zinc-800/80 rounded-lg shadow-2xl'
              }
            />
            {loadingNative && (
              <div className="absolute inset-0 bg-black/45 flex items-center justify-center rounded-lg">
                <div className="flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-950/90 border border-zinc-800 text-xs text-zinc-200">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F59E0B]" />
                  <span>{t('lightbox.renderingNative')}</span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="px-6 py-4 border-t border-zinc-800/90 bg-[#09090B]">
        <div className="max-w-6xl mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <div>
              <span className="text-zinc-500 block">{t('lightbox.metricClarity')}</span>
              <span className="font-mono tabular-nums text-sm font-semibold text-zinc-100">
                {displayClarity}/100{' '}
                <span className="text-zinc-400 font-sans font-normal">· {displayTierLabel}</span>
              </span>
            </div>
            <div className="h-7 w-px bg-zinc-800 hidden sm:block" aria-hidden="true" />
            <div>
              <span className="text-zinc-500 block">{t('lightbox.metricSharpness')}</span>
              <span className="font-mono tabular-nums text-sm text-zinc-200">{displaySharpness}%</span>
            </div>
            <div className="h-7 w-px bg-zinc-800 hidden sm:block" aria-hidden="true" />
            <div>
              <span className="text-zinc-500 block">{t('lightbox.metricExposure')}</span>
              <span className="font-mono tabular-nums text-sm text-zinc-200">{displayExposure}%</span>
            </div>
            <div className="h-7 w-px bg-zinc-800 hidden sm:block" aria-hidden="true" />
            <div>
              <span className="text-zinc-500 block">{t('lightbox.metricLaplacian')}</span>
              <span className="font-mono tabular-nums text-sm text-zinc-200">
                {Math.round(snapshot?.laplacianVariance ?? frame.metrics.laplacianVariance)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-400 mr-1">{t('lightbox.nudgeLabel')}</span>
            <button
              type="button"
              onClick={() => nudgeTimestamp(-0.1)}
              className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
            >
              {t('lightbox.nudgeBackDec')}
            </button>
            <button
              type="button"
              onClick={() => nudgeTimestamp(-0.04)}
              className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
            >
              {t('lightbox.nudgeBackFrame')}
            </button>
            <button
              type="button"
              onClick={() => nudgeTimestamp(0.04)}
              className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
            >
              {t('lightbox.nudgeForwardFrame')}
            </button>
            <button
              type="button"
              onClick={() => nudgeTimestamp(0.1)}
              className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
            >
              {t('lightbox.nudgeForwardDec')}
            </button>

            {hasTimestampChanged && (
              <button
                type="button"
                onClick={handleApplyRefinement}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 transition-colors whitespace-nowrap"
              >
                {t('lightbox.saveAdjustment')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
