import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CloudDownload,
  Download,
  Film,
  FolderArchive,
  Loader2,
  Maximize2,
  Pause,
  Play,
  SlidersHorizontal,
  StepBack,
  StepForward,
  Upload,
  X,
} from 'lucide-react';
import { useI18n } from './i18n/I18nContext';
import {
  AnalysisProgress,
  AnalyzedFrame,
  AnalyzerError,
  DedupSensitivity,
  SamplingMode,
  VideoMeta,
  analyzeVideoFrames,
  captureNativePngAtTime,
  classifyClarityTier,
  exportFramesAsZip,
  formatFileSize,
  formatTimecode,
  loadVideoMetadata,
  sanitizeBaseName,
  selectBestDistinctFrames,
  triggerBlobDownload,
} from './lib/frameAnalyzer';
import { createSampleDemoVideo } from './lib/sampleVideo';
import { ClarityTimeline } from './components/ClarityTimeline';
import { FrameLightbox } from './components/FrameLightbox';
import { GooglePhotosModal } from './components/GooglePhotosModal';

type ViewMode = 'best' | 'all';
type SortMode = 'clarity' | 'chronological';

export default function App() {
  const { t, translateErrorCode } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<VideoMeta | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);

  const [samplingMode, setSamplingMode] = useState<SamplingMode>('balanced');
  const [dedupSensitivity, setDedupSensitivity] = useState<DedupSensitivity>('balanced');
  const [maxFramesCount, setMaxFramesCount] = useState<number>(12);
  const [trimStart, setTrimStart] = useState<number>(0);
  const [trimEnd, setTrimEnd] = useState<number>(0);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isGeneratingDemo, setIsGeneratingDemo] = useState(false);
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [allFrames, setAllFrames] = useState<AnalyzedFrame[]>([]);
  const [manualFrames, setManualFrames] = useState<AnalyzedFrame[]>([]);

  const [viewMode, setViewMode] = useState<ViewMode>('best');
  const [sortMode, setSortMode] = useState<SortMode>('clarity');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [downloadingFrameId, setDownloadingFrameId] = useState<string | null>(null);
  const [zipExportState, setZipExportState] = useState<{ current: number; total: number } | null>(null);
  const [capturingManual, setCapturingManual] = useState(false);
  const [lightboxFrameId, setLightboxFrameId] = useState<string | null>(null);
  const [showGooglePhotosModal, setShowGooglePhotosModal] = useState(false);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    if (!noticeMsg) return;
    const timer = window.setTimeout(() => setNoticeMsg(null), 4200);
    return () => window.clearTimeout(timer);
  }, [noticeMsg]);

  const combinedFrames = useMemo(() => {
    return [...manualFrames, ...allFrames];
  }, [manualFrames, allFrames]);

  const referencePeakComposite = useMemo(() => {
    if (allFrames.length === 0) return 28;
    const sorted = allFrames.map((f) => f.metrics.rawComposite).sort((a, b) => a - b);
    return Math.max(sorted[Math.floor(sorted.length * 0.95)] || 28, 16);
  }, [allFrames]);

  const bestDistinctFrames = useMemo(() => {
    const distinctAuto = selectBestDistinctFrames(allFrames, dedupSensitivity, maxFramesCount);
    return [...manualFrames, ...distinctAuto];
  }, [allFrames, manualFrames, dedupSensitivity, maxFramesCount]);

  const bestDistinctIdSet = useMemo(() => new Set(bestDistinctFrames.map((f) => f.id)), [bestDistinctFrames]);

  const displayedFrames = useMemo(() => {
    const base = viewMode === 'best' ? bestDistinctFrames : combinedFrames;
    const copy = [...base];
    if (sortMode === 'clarity') {
      copy.sort((a, b) => b.clarityScore - a.clarityScore);
    } else {
      copy.sort((a, b) => a.timestamp - b.timestamp);
    }
    return copy;
  }, [viewMode, bestDistinctFrames, combinedFrames, sortMode]);

  const activeLightboxFrame = useMemo(
    () => combinedFrames.find((f) => f.id === lightboxFrameId) ?? null,
    [combinedFrames, lightboxFrameId]
  );

  const handleLoadFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v|avi|ogv)$/i.test(file.name)) {
        setErrorMsg(t('error.invalidVideoFile'));
        return;
      }

      abortControllerRef.current?.abort();
      setIsAnalyzing(false);
      setProgress(null);
      setErrorMsg(null);
      setNoticeMsg(null);
      setAllFrames([]);
      setManualFrames([]);
      setSelectedIds(new Set());
      setLightboxFrameId(null);
      setIsPlaying(false);
      setCurrentTime(0);

      const nextUrl = URL.createObjectURL(file);
      try {
        const meta = await loadVideoMetadata(nextUrl, file);
        setVideoUrl(nextUrl);
        setVideoMeta(meta);
        setTrimStart(0);
        setTrimEnd(Number(meta.duration.toFixed(2)));
      } catch (err) {
        URL.revokeObjectURL(nextUrl);
        const code = err instanceof AnalyzerError ? err.code : undefined;
        setErrorMsg(translateErrorCode(code, 'error.VIDEO_LOAD_FAILED'));
      }
    },
    [t, translateErrorCode]
  );

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleLoadFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleLoadFile(file);
    }
  };

  const handleRunAnalysis = async () => {
    if (!videoUrl || !videoMeta || isAnalyzing) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg(null);
    setIsAnalyzing(true);
    setProgress({ current: 0, total: 1, timestamp: trimStart, percent: 0 });

    try {
      const safeStart = Math.max(0, Math.min(trimStart, Math.max(0, videoMeta.duration - 0.1)));
      const safeEnd = Math.max(safeStart + 0.1, Math.min(trimEnd || videoMeta.duration, videoMeta.duration));

      const analyzed = await analyzeVideoFrames(
        videoUrl,
        {
          samplingMode,
          startTime: safeStart,
          endTime: safeEnd,
        },
        (p) => setProgress(p),
        controller.signal
      );

      setAllFrames(analyzed);
      setViewMode('best');
      setSortMode('clarity');

      const topDistinct = selectBestDistinctFrames(analyzed, dedupSensitivity, maxFramesCount);
      setSelectedIds(new Set(topDistinct.map((f) => f.id)));
      setNoticeMsg(
        t('notice.analysisComplete', {
          evaluated: analyzed.length,
          selected: topDistinct.length,
        })
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const code = err instanceof AnalyzerError ? err.code : undefined;
        setErrorMsg(translateErrorCode(code, 'error.analysisGeneric'));
      }
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleCancelAnalysis = () => {
    abortControllerRef.current?.abort();
    setIsAnalyzing(false);
    setProgress(null);
  };

  const handleLoadSampleVideo = async () => {
    if (isGeneratingDemo) return;
    setErrorMsg(null);
    setIsGeneratingDemo(true);
    try {
      const sampleFile = await createSampleDemoVideo({
        scene1Label: t('sample.scene1Label'),
        headlineTop: t('sample.headlineTop'),
        headlineBottom: t('sample.headlineBottom'),
        specimenSubtitle: t('sample.specimenSubtitle'),
        fileBaseName: t('export.sampleFileName'),
      });
      await handleLoadFile(sampleFile);
      setNoticeMsg(t('notice.sampleLoaded'));
    } catch (err) {
      const code = err instanceof AnalyzerError ? err.code : undefined;
      setErrorMsg(translateErrorCode(code, 'error.DEMO_RECORD_FAILED'));
    } finally {
      setIsGeneratingDemo(false);
    }
  };

  const togglePlayPause = () => {
    const v = videoPlayerRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
    } else {
      v.pause();
    }
  };

  const stepPlayer = (deltaSeconds: number) => {
    const v = videoPlayerRef.current;
    if (!v || !videoMeta) return;
    v.pause();
    const target = Math.max(0, Math.min(videoMeta.duration, v.currentTime + deltaSeconds));
    v.currentTime = target;
    setCurrentTime(target);
  };

  const seekPlayerTo = (time: number) => {
    const v = videoPlayerRef.current;
    if (!v || !videoMeta) return;
    v.pause();
    const target = Math.max(0, Math.min(videoMeta.duration, time));
    v.currentTime = target;
    setCurrentTime(target);
  };

  const handleCaptureCurrentPlayerFrame = async () => {
    if (!videoUrl || !videoMeta || capturingManual) return;
    setCapturingManual(true);
    setErrorMsg(null);
    try {
      const ts = videoPlayerRef.current?.currentTime ?? currentTime;
      const result = await captureNativePngAtTime(videoUrl, ts, referencePeakComposite);
      const tier = classifyClarityTier(result.clarityScore);
      const newFrame: AnalyzedFrame = {
        id: `manual-${Date.now()}-${Math.round(ts * 1000)}`,
        index: -1,
        timestamp: ts,
        thumbnailUrl: result.objectUrl,
        clarityScore: result.clarityScore,
        sharpnessScore: result.sharpnessScore,
        exposurePercent: result.exposurePercent,
        tier,
        metrics: result.metrics,
        dHash: result.dHash,
        isManual: true,
      };
      setManualFrames((prev) => [newFrame, ...prev]);
      setSelectedIds((prev) => new Set(prev).add(newFrame.id));
      setNoticeMsg(
        t('notice.manualCaptured', {
          timecode: formatTimecode(ts),
          width: result.width,
          height: result.height,
          score: result.clarityScore,
        })
      );
    } catch (err) {
      const code = err instanceof AnalyzerError ? err.code : undefined;
      setErrorMsg(translateErrorCode(code, 'error.manualCaptureGeneric'));
    } finally {
      setCapturingManual(false);
    }
  };

  const handleDownloadSinglePng = async (frame: AnalyzedFrame) => {
    if (!videoUrl || !videoMeta || downloadingFrameId) return;
    setDownloadingFrameId(frame.id);
    setErrorMsg(null);
    try {
      const res = await captureNativePngAtTime(videoUrl, frame.timestamp, referencePeakComposite);
      const baseName = sanitizeBaseName(videoMeta.name);
      const tc = formatTimecode(frame.timestamp).replace(/[:.]/g, '-');
      triggerBlobDownload(
        res.blob,
        `${baseName}_${tc}_${res.width}x${res.height}_${t('export.fileClarityTag')}${frame.clarityScore}.png`
      );
      URL.revokeObjectURL(res.objectUrl);
    } catch (err) {
      const code = err instanceof AnalyzerError ? err.code : undefined;
      setErrorMsg(translateErrorCode(code, 'error.singleExportGeneric'));
    } finally {
      setDownloadingFrameId(null);
    }
  };

  const handleExportSelected = async () => {
    if (!videoUrl || !videoMeta || zipExportState) return;
    const chosen = combinedFrames.filter((f) => selectedIds.has(f.id));
    if (chosen.length === 0) return;

    if (chosen.length === 1) {
      await handleDownloadSinglePng(chosen[0]);
      return;
    }

    setErrorMsg(null);
    setZipExportState({ current: 0, total: chosen.length });
    try {
      await exportFramesAsZip(
        videoUrl,
        chosen,
        videoMeta,
        {
          clarityTag: t('export.fileClarityTag'),
          zipSuffix: t('export.zipSuffix'),
        },
        (current, total) => {
          setZipExportState({ current, total });
        }
      );
      setNoticeMsg(
        t('notice.zipExported', {
          count: chosen.length,
          width: videoMeta.width,
          height: videoMeta.height,
        })
      );
    } catch (err) {
      const code = err instanceof AnalyzerError ? err.code : undefined;
      setErrorMsg(translateErrorCode(code, 'error.zipExportGeneric'));
    } finally {
      setZipExportState(null);
    }
  };

  const toggleSelectFrame = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const f of displayedFrames) next.add(f.id);
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleUpdateFrame = (updated: AnalyzedFrame) => {
    setAllFrames((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    setManualFrames((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    setNoticeMsg(
      t('notice.adjustmentSaved', {
        timecode: formatTimecode(updated.timestamp),
        score: updated.clarityScore,
      })
    );
  };

  const selectedCount = useMemo(
    () => combinedFrames.filter((f) => selectedIds.has(f.id)).length,
    [combinedFrames, selectedIds]
  );

  const avgBestClarity = useMemo(() => {
    if (bestDistinctFrames.length === 0) return 0;
    const sum = bestDistinctFrames.reduce((acc, f) => acc + f.clarityScore, 0);
    return Math.round(sum / bestDistinctFrames.length);
  }, [bestDistinctFrames]);

  return (
    <div
      className="min-h-screen bg-[#09090B] text-[#FAFAFA] flex flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.mkv,.m4v"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {isDragging && (
        <div
          className="fixed inset-0 z-50 bg-[#09090B]/90 backdrop-blur-xs flex items-center justify-center p-6"
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
        >
          <div className="max-w-lg w-full border border-dashed border-[#F59E0B] bg-[#121215] rounded-2xl p-10 text-center">
            <Upload className="w-8 h-8 text-[#F59E0B] mx-auto mb-4" />
            <p className="font-display text-2xl font-semibold text-zinc-100">{t('drop.title')}</p>
            <p className="text-sm text-zinc-400 mt-2">{t('drop.subtitle')}</p>
          </div>
        </div>
      )}

      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#09090B]/90 backdrop-blur-md border-b border-zinc-800/80">
        <div className="max-w-[1320px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-xl font-bold tracking-tight text-zinc-50 whitespace-nowrap shrink-0"
          >
            {t('app.name')}
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-zinc-400">
            <a
              href="#analyzer"
              className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
            >
              {t('nav.analyzer')}
            </a>
            <a
              href="#results"
              className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
            >
              {t('nav.results')}
            </a>
            <a
              href="#process"
              className="hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0"
            >
              {t('nav.howItWorks')}
            </a>
          </nav>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F59E0B]"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{videoMeta ? t('nav.changeVideo') : t('nav.uploadVideo')}</span>
          </button>
        </div>
      </header>

      <main id="top" className="flex-1 max-w-[1320px] w-full mx-auto px-6 py-10 md:py-12">
        {errorMsg && (
          <div
            role="alert"
            className="mb-6 flex items-center justify-between gap-4 px-4 py-3 rounded-lg border border-red-500/40 bg-red-500/10 text-sm text-red-200"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label={t('action.closeAlert')}
              className="p-1 text-red-300 hover:text-red-100 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {noticeMsg && !errorMsg && (
          <div
            role="status"
            className="mb-6 flex items-center justify-between gap-4 px-4 py-3 rounded-lg border border-zinc-700 bg-zinc-900/90 text-sm text-zinc-200"
          >
            <span>{noticeMsg}</span>
            <button
              type="button"
              onClick={() => setNoticeMsg(null)}
              aria-label={t('action.closeNotice')}
              className="p-1 text-zinc-400 hover:text-zinc-100 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {!videoMeta || !videoUrl ? (
          <section id="analyzer" className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-between py-2">
              <div>
                <p className="text-sm font-medium text-[#F59E0B] mb-4">{t('hero.kicker')}</p>
                <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-zinc-50 leading-[1.08] [text-wrap:balance]">
                  {t('hero.title')}
                </h1>
                <p className="mt-5 text-base text-zinc-400 leading-relaxed max-w-2xl">
                  {t('hero.description')}
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2.5 px-6 py-3.5 text-sm font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Upload className="w-4 h-4" />
                    <span>{t('hero.selectFile')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowGooglePhotosModal(true)}
                    className="inline-flex items-center gap-2 px-5 py-3.5 text-sm font-medium rounded-lg border border-zinc-700 bg-[#121215] text-zinc-100 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <CloudDownload className="w-4 h-4 text-[#F59E0B]" />
                    <span>{t('hero.importGooglePhotos')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleLoadSampleVideo}
                    disabled={isGeneratingDemo}
                    className="inline-flex items-center gap-2 px-4 py-3.5 text-sm font-medium text-zinc-400 hover:text-zinc-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    {isGeneratingDemo ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#F59E0B]" />
                    ) : (
                      <Film className="w-4 h-4" />
                    )}
                    <span>{isGeneratingDemo ? t('hero.generatingSample') : t('hero.sampleVideo')}</span>
                  </button>
                </div>
              </div>

              <div className="mt-10 pt-6 border-t border-zinc-800/80 grid grid-cols-3 gap-6">
                <div>
                  <div className="font-mono tabular-nums text-lg font-semibold text-zinc-100">
                    {t('hero.stat1Title')}
                  </div>
                  <div className="text-xs text-zinc-400 mt-1">{t('hero.stat1Desc')}</div>
                </div>
                <div>
                  <div className="font-mono tabular-nums text-lg font-semibold text-zinc-100">
                    {t('hero.stat2Title')}
                  </div>
                  <div className="text-xs text-zinc-400 mt-1">{t('hero.stat2Desc')}</div>
                </div>
                <div>
                  <div className="font-mono tabular-nums text-lg font-semibold text-zinc-100">
                    {t('hero.stat3Title')}
                  </div>
                  <div className="text-xs text-zinc-400 mt-1">{t('hero.stat3Desc')}</div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 flex">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="group w-full h-full min-h-[340px] rounded-xl border border-dashed border-zinc-700 hover:border-[#F59E0B] bg-[#121215] hover:bg-[#151519] transition-colors p-8 flex flex-col items-center justify-center text-center cursor-pointer focus-visible:outline-2 focus-visible:outline-[#F59E0B]"
              >
                <div className="relative w-44 h-28 mb-7 flex items-center justify-center">
                  <div className="absolute top-0 left-0 w-4 h-4 border-t-2 border-l-2 border-zinc-500 group-hover:border-[#F59E0B] transition-colors" />
                  <div className="absolute top-0 right-0 w-4 h-4 border-t-2 border-r-2 border-zinc-500 group-hover:border-[#F59E0B] transition-colors" />
                  <div className="absolute bottom-0 left-0 w-4 h-4 border-b-2 border-l-2 border-zinc-500 group-hover:border-[#F59E0B] transition-colors" />
                  <div className="absolute bottom-0 right-0 w-4 h-4 border-b-2 border-r-2 border-zinc-500 group-hover:border-[#F59E0B] transition-colors" />
                  <div className="w-12 h-12 rounded-full border border-zinc-700 group-hover:border-[#F59E0B]/70 flex items-center justify-center transition-colors">
                    <Upload className="w-5 h-5 text-zinc-300 group-hover:text-[#F59E0B] transition-colors" />
                  </div>
                </div>

                <span className="font-display text-lg font-semibold text-zinc-100">
                  {t('hero.dropzoneTitle')}
                </span>
                <span className="mt-2 text-sm text-zinc-400 max-w-xs">
                  {t('hero.dropzoneSubtitle')}
                </span>
                <span className="mt-5 font-mono text-xs text-zinc-500">
                  {t('hero.dropzoneFormats')}
                </span>
              </button>
            </div>
          </section>
        ) : (
          <section id="analyzer" className="space-y-10">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-zinc-800/80">
              <div className="min-w-0">
                <h1 className="font-display text-2xl font-bold text-zinc-50 truncate">
                  {videoMeta.name}
                </h1>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-zinc-400">
                  <span>{t('workspace.resolution', { width: videoMeta.width, height: videoMeta.height })}</span>
                  <span aria-hidden="true">·</span>
                  <span>{t('workspace.duration', { duration: formatTimecode(videoMeta.duration) })}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatFileSize(videoMeta.size)}</span>
                  {allFrames.length > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-zinc-200">
                        {t('workspace.samplesSummary', {
                          count: allFrames.length,
                          avg: avgBestClarity,
                        })}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowGooglePhotosModal(true)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-zinc-800 bg-[#121215] text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <CloudDownload className="w-3.5 h-3.5 text-[#F59E0B]" />
                  <span>{t('workspace.googlePhotos')}</span>
                </button>

                <button
                  type="button"
                  onClick={handleCaptureCurrentPlayerFrame}
                  disabled={capturingManual}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-zinc-800 bg-[#121215] text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {capturingManual ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F59E0B]" />
                  ) : (
                    <Camera className="w-3.5 h-3.5 text-zinc-400" />
                  )}
                  <span>{t('workspace.captureCurrent')}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-8 bg-[#121215] border border-zinc-800/90 rounded-xl p-5">
                <div className="relative bg-black rounded-lg overflow-hidden border border-zinc-800/80 flex items-center justify-center max-h-[460px]">
                  <video
                    ref={videoPlayerRef}
                    src={videoUrl}
                    playsInline
                    muted
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                    className="w-full max-h-[460px] object-contain block"
                  />
                </div>

                <div className="mt-4 flex flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={togglePlayPause}
                      aria-label={isPlaying ? t('workspace.pause') : t('workspace.play')}
                      className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 hover:bg-zinc-800 transition-colors shrink-0"
                    >
                      {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => stepPlayer(-1 / 25)}
                      aria-label={t('workspace.stepBack')}
                      title={t('workspace.stepBack')}
                      className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 transition-colors shrink-0"
                    >
                      <StepBack className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => stepPlayer(1 / 25)}
                      aria-label={t('workspace.stepForward')}
                      title={t('workspace.stepForward')}
                      className="p-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 transition-colors shrink-0"
                    >
                      <StepForward className="w-4 h-4" />
                    </button>

                    <input
                      type="range"
                      min={0}
                      max={videoMeta.duration || 1}
                      step={0.01}
                      value={currentTime}
                      onChange={(e) => seekPlayerTo(Number(e.target.value))}
                      aria-label={t('workspace.timelineAria')}
                      className="studio-slider flex-1"
                    />

                    <span className="font-mono text-xs tabular-nums text-zinc-300 whitespace-nowrap shrink-0">
                      {formatTimecode(currentTime)} / {formatTimecode(videoMeta.duration)}
                    </span>
                  </div>
                </div>

                <ClarityTimeline
                  allFrames={allFrames}
                  highlightedIds={bestDistinctIdSet}
                  currentTime={currentTime}
                  duration={videoMeta.duration}
                  onSeekToFrame={(frame) => seekPlayerTo(frame.timestamp)}
                />
              </div>

              <div className="lg:col-span-4 bg-[#121215] border border-zinc-800/90 rounded-xl p-6 space-y-6">
                <div className="flex items-center gap-2 text-zinc-100">
                  <SlidersHorizontal className="w-4 h-4 text-[#F59E0B]" />
                  <h2 className="font-display text-lg font-semibold">{t('controls.title')}</h2>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-2">
                    {t('controls.samplingLabel')}
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg">
                    {(['fast', 'balanced', 'precision'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => setSamplingMode(mode)}
                        className={`px-2.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          samplingMode === mode
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t(`controls.sampling.${mode}`)}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs text-zinc-500">
                    {t(`controls.samplingHelp.${samplingMode}`)}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-2">
                    {t('controls.dedupLabel')}
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg">
                    {(['strict', 'balanced', 'off'] as const).map((sens) => (
                      <button
                        key={sens}
                        type="button"
                        onClick={() => setDedupSensitivity(sens)}
                        className={`px-2.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          dedupSensitivity === sens
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t(`controls.dedup.${sens}`)}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs text-zinc-500">{t('controls.dedupHelp')}</p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-2">
                    {t('controls.maxCountLabel')}
                  </label>
                  <div className="grid grid-cols-4 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg">
                    {[6, 12, 24, 0].map((val) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setMaxFramesCount(val)}
                        className={`px-2 py-2 text-xs font-mono tabular-nums font-medium rounded-md transition-colors whitespace-nowrap ${
                          maxFramesCount === val
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {val === 0 ? t('controls.maxCountAll') : String(val)}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs font-medium text-zinc-300">
                      {t('controls.trimLabel')}
                    </label>
                    {(trimStart > 0 || trimEnd < Number(videoMeta.duration.toFixed(2))) && (
                      <button
                        type="button"
                        onClick={() => {
                          setTrimStart(0);
                          setTrimEnd(Number(videoMeta.duration.toFixed(2)));
                        }}
                        className="text-xs text-[#F59E0B] hover:underline"
                      >
                        {t('controls.trimReset')}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <span className="block text-[11px] text-zinc-500 mb-1">
                        {t('controls.trimStart')}
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, trimEnd - 0.1)}
                        step={0.5}
                        disabled={isAnalyzing}
                        value={trimStart}
                        onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value) || 0))}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F59E0B]"
                      />
                    </div>
                    <div>
                      <span className="block text-[11px] text-zinc-500 mb-1">
                        {t('controls.trimEnd')}
                      </span>
                      <input
                        type="number"
                        min={Math.min(videoMeta.duration, trimStart + 0.1)}
                        max={Number(videoMeta.duration.toFixed(2))}
                        step={0.5}
                        disabled={isAnalyzing}
                        value={trimEnd}
                        onChange={(e) =>
                          setTrimEnd(
                            Math.min(
                              Number(videoMeta.duration.toFixed(2)),
                              Math.max(trimStart + 0.1, Number(e.target.value) || videoMeta.duration)
                            )
                          )
                        }
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-[#09090B] border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F59E0B]"
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-zinc-800/80">
                  {isAnalyzing && progress ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span className="text-zinc-200">
                          {t('controls.analyzingCount', {
                            current: progress.current,
                            total: progress.total,
                          })}
                        </span>
                        <span className="text-[#F59E0B]">{progress.percent}%</span>
                      </div>
                      <div className="h-2 w-full bg-zinc-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#F59E0B] transition-all duration-150"
                          style={{ width: `${progress.percent}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs text-zinc-400">
                        <span className="font-mono tabular-nums">
                          {t('controls.analyzingTimestamp', {
                            timecode: formatTimecode(progress.timestamp),
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={handleCancelAnalysis}
                          className="text-zinc-300 hover:text-zinc-50 underline"
                        >
                          {t('controls.cancel')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handleRunAnalysis}
                      className="w-full py-3 px-4 text-sm font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] transition-colors whitespace-nowrap"
                    >
                      {allFrames.length > 0 ? t('controls.reanalyzeCta') : t('controls.analyzeCta')}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <section id="results" className="pt-4 space-y-6">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-zinc-800/80">
                <div>
                  <h2 className="font-display text-2xl font-bold text-zinc-50">
                    {t('results.title')}
                  </h2>
                  <p className="mt-1 text-sm text-zinc-400">
                    {combinedFrames.length === 0
                      ? t('results.emptySubtitle')
                      : t('results.populatedSubtitle', {
                          shown: displayedFrames.length,
                          total: combinedFrames.length,
                          width: videoMeta.width,
                          height: videoMeta.height,
                        })}
                  </p>
                </div>

                {combinedFrames.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1 p-1 bg-[#121215] border border-zinc-800 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setViewMode('best')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          viewMode === 'best'
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t('results.viewBest', { count: bestDistinctFrames.length })}
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('all')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          viewMode === 'all'
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t('results.viewAll', { count: combinedFrames.length })}
                      </button>
                    </div>

                    <div className="flex items-center gap-1 p-1 bg-[#121215] border border-zinc-800 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setSortMode('clarity')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          sortMode === 'clarity'
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t('results.sortClarity')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSortMode('chronological')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          sortMode === 'chronological'
                            ? 'bg-zinc-800 text-zinc-50'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t('results.sortChronological')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {combinedFrames.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-4 py-3 px-4 rounded-lg bg-[#121215] border border-zinc-800/80">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-zinc-300">
                    <span className="font-mono tabular-nums font-medium text-zinc-100">
                      {t(selectedCount === 1 ? 'results.selectedSingular' : 'results.selectedPlural', {
                        count: selectedCount,
                      })}
                    </span>
                    <span className="text-zinc-700" aria-hidden="true">|</span>
                    <button
                      type="button"
                      onClick={selectAllVisible}
                      className="text-zinc-300 hover:text-zinc-50 underline underline-offset-4 transition-colors whitespace-nowrap"
                    >
                      {t('results.selectVisible', { count: displayedFrames.length })}
                    </button>
                    {selectedCount > 0 && (
                      <button
                        type="button"
                        onClick={clearSelection}
                        className="text-zinc-400 hover:text-zinc-200 transition-colors whitespace-nowrap"
                      >
                        {t('results.clearSelection')}
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={selectedCount === 0 || zipExportState !== null}
                    onClick={handleExportSelected}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#F59E0B] text-zinc-950 hover:bg-[#FBBF24] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                  >
                    {zipExportState ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span className="font-mono tabular-nums">
                          {t('results.exportingProgress', {
                            current: zipExportState.current,
                            total: zipExportState.total,
                          })}
                        </span>
                      </>
                    ) : (
                      <>
                        {selectedCount > 1 ? (
                          <FolderArchive className="w-3.5 h-3.5" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {selectedCount > 1
                            ? t('results.exportZip', { count: selectedCount })
                            : selectedCount === 1
                              ? t('results.exportSingle')
                              : t('results.exportDisabled')}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {combinedFrames.length === 0 ? (
                <div className="rounded-xl border border-zinc-800/80 bg-[#121215] p-12 text-center">
                  <p className="font-display text-lg font-semibold text-zinc-200">
                    {t('results.readyTitle')}
                  </p>
                  <p className="mt-2 text-sm text-zinc-400 max-w-md mx-auto">
                    {t('results.readyBody')}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {displayedFrames.map((frame, idx) => {
                    const isSelected = selectedIds.has(frame.id);
                    const isDownloadingThis = downloadingFrameId === frame.id;

                    return (
                      <article
                        key={frame.id}
                        className={`group rounded-xl overflow-hidden bg-[#121215] border transition-colors ${
                          isSelected
                            ? 'border-[#F59E0B]/70'
                            : 'border-zinc-800/90 hover:border-zinc-700'
                        }`}
                      >
                        <div className="relative aspect-video bg-black overflow-hidden">
                          <img
                            src={frame.thumbnailUrl}
                            alt={t('results.frameAlt', {
                              index: idx + 1,
                              timecode: formatTimecode(frame.timestamp),
                            })}
                            referrerPolicy="no-referrer"
                            onClick={() => setLightboxFrameId(frame.id)}
                            className="w-full h-full object-cover cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.02]"
                          />

                          <div
                            className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/40 to-transparent"
                            aria-hidden="true"
                          />

                          <button
                            type="button"
                            onClick={() => toggleSelectFrame(frame.id)}
                            aria-label={
                              isSelected
                                ? t('results.deselectFrameAria')
                                : t('results.selectFrameAria')
                            }
                            className={`absolute top-3 right-3 w-7 h-7 rounded-md flex items-center justify-center border transition-colors ${
                              isSelected
                                ? 'bg-[#F59E0B] border-[#F59E0B] text-zinc-950'
                                : 'bg-black/65 border-zinc-500/70 text-transparent hover:border-zinc-200'
                            }`}
                          >
                            <Check className="w-4 h-4 stroke-[2.5]" />
                          </button>

                          <div className="pointer-events-none absolute inset-x-3 bottom-2.5 flex items-baseline justify-between gap-2">
                            <span className="font-mono text-xs tabular-nums font-medium text-zinc-100">
                              {formatTimecode(frame.timestamp)}
                              {frame.isManual ? ` · ${t('results.manualTag')}` : ''}
                            </span>
                            <span className="font-mono text-xs tabular-nums font-semibold text-[#FBBF24]">
                              {t('results.clarityLabel', { score: frame.clarityScore })}
                            </span>
                          </div>
                        </div>

                        <div className="p-4 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-200 truncate">
                              {t(`tier.${frame.tier}`)}
                            </div>
                            <div className="mt-0.5 text-xs font-mono tabular-nums text-zinc-500 truncate">
                              {t('results.focusExposure', {
                                sharpness: frame.sharpnessScore,
                                exposure: frame.exposurePercent,
                              })}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setLightboxFrameId(frame.id)}
                              title={t('results.inspectTitle')}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
                            >
                              <Maximize2 className="w-3.5 h-3.5" />
                              <span>{t('results.inspectButton')}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isDownloadingThis}
                              onClick={() => handleDownloadSinglePng(frame)}
                              title={t('results.downloadPngTitle')}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              {isDownloadingThis ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                              <span>{t('results.downloadPngButton')}</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </section>
        )}

        <section id="process" className="mt-20 pt-12 border-t border-zinc-800/80">
          <div className="max-w-xl mb-10">
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-zinc-100 [text-wrap:balance]">
              {t('process.title')}
            </h2>
            <p className="mt-2.5 text-sm text-zinc-400 leading-relaxed">{t('process.subtitle')}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-2.5">
              <h3 className="font-display text-base font-semibold text-zinc-100">
                {t('process.step1Title')}
              </h3>
              <p className="text-sm text-zinc-400 leading-relaxed">{t('process.step1Body')}</p>
            </div>

            <div className="space-y-2.5">
              <h3 className="font-display text-base font-semibold text-zinc-100">
                {t('process.step2Title')}
              </h3>
              <p className="text-sm text-zinc-400 leading-relaxed">{t('process.step2Body')}</p>
            </div>

            <div className="space-y-2.5">
              <h3 className="font-display text-base font-semibold text-zinc-100">
                {t('process.step3Title')}
              </h3>
              <p className="text-sm text-zinc-400 leading-relaxed">{t('process.step3Body')}</p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-800/80 py-6 mt-12">
        <div className="max-w-[1320px] mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-zinc-500">
          <span>{t('footer.left')}</span>
          <span>{t('footer.right')}</span>
        </div>
      </footer>

      {activeLightboxFrame && videoUrl && videoMeta && (
        <FrameLightbox
          frame={activeLightboxFrame}
          framesList={displayedFrames}
          videoUrl={videoUrl}
          videoMeta={videoMeta}
          referencePeakComposite={referencePeakComposite}
          isSelected={selectedIds.has(activeLightboxFrame.id)}
          onToggleSelect={toggleSelectFrame}
          onNavigate={(nextFrame) => setLightboxFrameId(nextFrame.id)}
          onUpdateFrame={handleUpdateFrame}
          onClose={() => setLightboxFrameId(null)}
        />
      )}

      {showGooglePhotosModal && (
        <GooglePhotosModal
          onImportVideo={(file) => {
            void handleLoadFile(file);
            setNoticeMsg(t('notice.googlePhotosImported', { filename: file.name }));
          }}
          onClose={() => setShowGooglePhotosModal(false)}
        />
      )}
    </div>
  );
}
