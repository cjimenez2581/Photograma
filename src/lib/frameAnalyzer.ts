import JSZip from 'jszip';

export type SamplingMode = 'fast' | 'balanced' | 'precision';
export type DedupSensitivity = 'off' | 'balanced' | 'strict';
export type ClarityTier = 'optimal' | 'high' | 'medium' | 'blurry';

export type AnalyzerErrorCode =
  | 'VIDEO_TRACK_UNREADABLE'
  | 'VIDEO_LOAD_FAILED'
  | 'SEEK_FAILED'
  | 'DECODE_FAILED'
  | 'CANVAS_INIT_FAILED'
  | 'PNG_CANVAS_FAILED'
  | 'FRAME_ANALYZE_FAILED'
  | 'PNG_ENCODE_FAILED'
  | 'ZIP_PREPARE_FAILED'
  | 'ZIP_PNG_FAILED'
  | 'DEMO_UNSUPPORTED'
  | 'DEMO_RECORD_FAILED';

export class AnalyzerError extends Error {
  readonly code: AnalyzerErrorCode;

  constructor(code: AnalyzerErrorCode) {
    super(code);
    this.name = 'AnalyzerError';
    this.code = code;
  }
}

export interface VideoMeta {
  name: string;
  size: number;
  type: string;
  width: number;
  height: number;
  duration: number;
}

export interface FrameMetrics {
  laplacianVariance: number;
  edgeEnergy: number;
  contrast: number;
  meanLuma: number;
  clippedRatio: number;
  exposureScore: number;
  rawComposite: number;
}

export interface AnalyzedFrame {
  id: string;
  index: number;
  timestamp: number;
  thumbnailUrl: string;
  clarityScore: number; // 0-100
  sharpnessScore: number; // 0-100
  exposurePercent: number; // 0-100
  tier: ClarityTier;
  metrics: FrameMetrics;
  dHash: bigint;
  isManual?: boolean;
}

export interface AnalysisConfig {
  samplingMode: SamplingMode;
  startTime: number;
  endTime: number;
}

export interface AnalysisProgress {
  current: number;
  total: number;
  timestamp: number;
  percent: number;
}

export interface ZipExportNaming {
  clarityTag: string;
  zipSuffix: string;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hundredths = Math.floor((seconds - Math.floor(seconds)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function sanitizeBaseName(filename: string): string {
  const withoutExt = filename.replace(/\.[^/.]+$/, '');
  const clean = withoutExt
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || 'video';
}

export function loadVideoMetadata(videoUrl: string, file: File): Promise<VideoMeta> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      video.src = '';
      video.load();
    };

    const onLoaded = () => {
      const meta: VideoMeta = {
        name: file.name,
        size: file.size,
        type: file.type || 'video/mp4',
        width: video.videoWidth || 1920,
        height: video.videoHeight || 1080,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
      };
      cleanup();
      if (meta.width === 0 || meta.height === 0) {
        reject(new AnalyzerError('VIDEO_TRACK_UNREADABLE'));
        return;
      }
      resolve(meta);
    };

    const onError = () => {
      cleanup();
      reject(new AnalyzerError('VIDEO_LOAD_FAILED'));
    };

    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onError);
    video.src = videoUrl;
  });
}

export function seekVideoFrame(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const clamped = Math.max(0, Math.min(time, Math.max(0, (video.duration || 0) - 0.015)));
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      requestAnimationFrame(() => resolve());
    };

    const onSeeked = () => finish();
    const onError = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      reject(new AnalyzerError('SEEK_FAILED'));
    };

    const timeoutId = window.setTimeout(() => {
      finish();
    }, 1800);

    if (Math.abs(video.currentTime - clamped) < 0.002 && video.readyState >= 2) {
      finish();
      return;
    }

    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = clamped;
  });
}

function createOffscreenVideo(videoUrl: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';

    const onCanPlay = () => {
      video.removeEventListener('loadeddata', onCanPlay);
      video.removeEventListener('error', onError);
      resolve(video);
    };

    const onError = () => {
      video.removeEventListener('loadeddata', onCanPlay);
      video.removeEventListener('error', onError);
      reject(new AnalyzerError('DECODE_FAILED'));
    };

    video.addEventListener('loadeddata', onCanPlay, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.src = videoUrl;
  });
}

export function evaluateImageClarity(imageData: ImageData): {
  metrics: FrameMetrics;
  dHash: bigint;
} {
  const { width, height, data } = imageData;
  const totalPixels = width * height;
  const gray = new Float32Array(totalPixels);

  let sumLuma = 0;
  let clippedCount = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    gray[p] = luma;
    sumLuma += luma;
    if (luma <= 5 || luma >= 250) {
      clippedCount += 1;
    }
  }

  const meanLuma = sumLuma / totalPixels;
  const clippedRatio = clippedCount / totalPixels;

  let lumaVarSum = 0;
  for (let p = 0; p < totalPixels; p += 1) {
    const d = gray[p] - meanLuma;
    lumaVarSum += d * d;
  }
  const contrast = Math.sqrt(lumaVarSum / totalPixels);

  const marginX = Math.max(1, Math.floor(width * 0.04));
  const marginY = Math.max(1, Math.floor(height * 0.04));

  let lapSum = 0;
  let lapSqSum = 0;
  let sobelSum = 0;
  let count = 0;

  for (let y = marginY; y < height - marginY; y += 1) {
    const row = y * width;
    const prevRow = row - width;
    const nextRow = row + width;

    for (let x = marginX; x < width - marginX; x += 1) {
      const idx = row + x;
      const center = gray[idx];
      const top = gray[prevRow + x];
      const bottom = gray[nextRow + x];
      const left = gray[idx - 1];
      const right = gray[idx + 1];

      const lap = 4 * center - top - bottom - left - right;
      lapSum += lap;
      lapSqSum += lap * lap;

      const gx =
        -gray[prevRow + x - 1] +
        gray[prevRow + x + 1] -
        2 * left +
        2 * right -
        gray[nextRow + x - 1] +
        gray[nextRow + x + 1];
      const gy =
        -gray[prevRow + x - 1] -
        2 * top -
        gray[prevRow + x + 1] +
        gray[nextRow + x - 1] +
        2 * bottom +
        gray[nextRow + x + 1];

      sobelSum += Math.sqrt(gx * gx + gy * gy) * 0.25;
      count += 1;
    }
  }

  const lapMean = count > 0 ? lapSum / count : 0;
  const laplacianVariance = count > 0 ? Math.max(0, lapSqSum / count - lapMean * lapMean) : 0;
  const edgeEnergy = count > 0 ? sobelSum / count : 0;

  const lumaDistance = Math.abs(meanLuma - 122) / 122;
  const lumaFactor = Math.max(0.08, 1 - Math.pow(lumaDistance, 2.2) * 0.85);
  const clipPenalty = Math.max(0.12, 1 - Math.max(0, clippedRatio - 0.12) * 1.45);
  const contrastFactor = Math.min(1, Math.max(0.1, contrast / 38));
  const exposureScore = Math.max(0.05, Math.min(1, lumaFactor * clipPenalty * (0.45 + 0.55 * contrastFactor)));

  const lapRoot = Math.sqrt(laplacianVariance);
  const rawSharpness = lapRoot * 0.62 + edgeEnergy * 0.38;
  const rawComposite = rawSharpness * (0.28 + 0.72 * exposureScore);

  const hashCols = 9;
  const hashRows = 8;
  const cellW = width / hashCols;
  const cellH = height / hashRows;
  const grid = new Float32Array(hashCols * hashRows);

  for (let r = 0; r < hashRows; r += 1) {
    const y0 = Math.floor(r * cellH);
    const y1 = Math.max(y0 + 1, Math.floor((r + 1) * cellH));
    for (let c = 0; c < hashCols; c += 1) {
      const x0 = Math.floor(c * cellW);
      const x1 = Math.max(x0 + 1, Math.floor((c + 1) * cellW));
      let acc = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x += 1) {
          acc += gray[rowOffset + x];
          n += 1;
        }
      }
      grid[r * hashCols + c] = n > 0 ? acc / n : 0;
    }
  }

  let dHash = 0n;
  let bit = 0n;
  for (let r = 0; r < hashRows; r += 1) {
    for (let c = 0; c < hashCols - 1; c += 1) {
      if (grid[r * hashCols + c] > grid[r * hashCols + c + 1]) {
        dHash |= 1n << bit;
      }
      bit += 1n;
    }
  }

  return {
    metrics: {
      laplacianVariance,
      edgeEnergy,
      contrast,
      meanLuma,
      clippedRatio,
      exposureScore,
      rawComposite,
    },
    dHash,
  };
}

export function hammingDistance(a: bigint, b: bigint): number {
  let xor = a ^ b;
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist += 1;
  }
  return dist;
}

export function classifyClarityTier(score: number): ClarityTier {
  if (score >= 82) return 'optimal';
  if (score >= 64) return 'high';
  if (score >= 42) return 'medium';
  return 'blurry';
}

function buildSampleTimestamps(duration: number, startTime: number, endTime: number, mode: SamplingMode): number[] {
  const safeStart = Math.max(0, Math.min(startTime, Math.max(0, duration - 0.1)));
  const safeEnd = Math.max(safeStart + 0.05, Math.min(endTime, Math.max(0.05, duration - 0.02)));
  const span = safeEnd - safeStart;

  const targetFps = mode === 'fast' ? 1 : mode === 'balanced' ? 2.5 : 5;
  const maxSamples = mode === 'fast' ? 120 : mode === 'balanced' ? 240 : 420;

  let count = Math.max(4, Math.ceil(span * targetFps));
  if (count > maxSamples) count = maxSamples;

  const timestamps: number[] = [];
  if (count === 1) {
    timestamps.push(safeStart);
  } else {
    const step = span / (count - 1);
    for (let i = 0; i < count; i += 1) {
      timestamps.push(Number((safeStart + i * step).toFixed(3)));
    }
  }
  return timestamps;
}

export async function analyzeVideoFrames(
  videoUrl: string,
  config: AnalysisConfig,
  onProgress: (progress: AnalysisProgress) => void,
  signal?: AbortSignal
): Promise<AnalyzedFrame[]> {
  const video = await createOffscreenVideo(videoUrl);

  try {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const videoW = video.videoWidth || 1280;
    const videoH = video.videoHeight || 720;

    const timestamps = buildSampleTimestamps(duration, config.startTime, config.endTime, config.samplingMode);

    const analysisScale = Math.min(1, 420 / Math.max(videoW, videoH));
    const analysisW = Math.max(64, Math.round(videoW * analysisScale));
    const analysisH = Math.max(64, Math.round(videoH * analysisScale));
    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = analysisW;
    analysisCanvas.height = analysisH;
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });

    const thumbScale = Math.min(1, 640 / Math.max(videoW, videoH));
    const thumbW = Math.max(160, Math.round(videoW * thumbScale));
    const thumbH = Math.max(90, Math.round(videoH * thumbScale));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = thumbW;
    thumbCanvas.height = thumbH;
    const thumbCtx = thumbCanvas.getContext('2d');

    if (!analysisCtx || !thumbCtx) {
      throw new AnalyzerError('CANVAS_INIT_FAILED');
    }

    const rawEntries: Array<{
      index: number;
      timestamp: number;
      thumbnailUrl: string;
      metrics: FrameMetrics;
      dHash: bigint;
    }> = [];

    for (let i = 0; i < timestamps.length; i += 1) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const t = timestamps[i];
      await seekVideoFrame(video, t);

      analysisCtx.drawImage(video, 0, 0, analysisW, analysisH);
      const imageData = analysisCtx.getImageData(0, 0, analysisW, analysisH);
      const { metrics, dHash } = evaluateImageClarity(imageData);

      thumbCtx.drawImage(video, 0, 0, thumbW, thumbH);
      const thumbnailUrl = thumbCanvas.toDataURL('image/jpeg', 0.86);

      rawEntries.push({
        index: i,
        timestamp: t,
        thumbnailUrl,
        metrics,
        dHash,
      });

      onProgress({
        current: i + 1,
        total: timestamps.length,
        timestamp: t,
        percent: Math.round(((i + 1) / timestamps.length) * 100),
      });
    }

    const sortedComposites = rawEntries
      .map((e) => e.metrics.rawComposite)
      .sort((a, b) => a - b);
    const p95 = sortedComposites[Math.floor(sortedComposites.length * 0.95)] || 1;
    const referencePeak = Math.max(p95, 16);

    const sortedSharpness = rawEntries
      .map((e) => Math.sqrt(e.metrics.laplacianVariance))
      .sort((a, b) => a - b);
    const sharpP95 = Math.max(sortedSharpness[Math.floor(sortedSharpness.length * 0.95)] || 1, 14);

    return rawEntries.map((entry) => {
      const relativeScore = Math.min(1, entry.metrics.rawComposite / referencePeak);
      const absoluteScore = 1 - Math.exp(-entry.metrics.rawComposite / 22);
      const combined = Math.round(Math.max(1, Math.min(99, (relativeScore * 0.68 + absoluteScore * 0.32) * 100)));

      const sharpRel = Math.min(1, Math.sqrt(entry.metrics.laplacianVariance) / sharpP95);
      const sharpAbs = 1 - Math.exp(-Math.sqrt(entry.metrics.laplacianVariance) / 24);
      const sharpnessScore = Math.round(Math.max(1, Math.min(99, (sharpRel * 0.65 + sharpAbs * 0.35) * 100)));

      const exposurePercent = Math.round(entry.metrics.exposureScore * 100);
      const tier = classifyClarityTier(combined);

      return {
        id: `frame-${entry.index}-${Math.round(entry.timestamp * 1000)}`,
        index: entry.index,
        timestamp: entry.timestamp,
        thumbnailUrl: entry.thumbnailUrl,
        clarityScore: combined,
        sharpnessScore,
        exposurePercent,
        tier,
        metrics: entry.metrics,
        dHash: entry.dHash,
      };
    });
  } finally {
    video.src = '';
    video.load();
  }
}

export function selectBestDistinctFrames(
  frames: AnalyzedFrame[],
  sensitivity: DedupSensitivity,
  maxCount: number
): AnalyzedFrame[] {
  if (frames.length === 0) return [];

  const ranked = [...frames].sort((a, b) => b.clarityScore - a.clarityScore);
  const threshold = sensitivity === 'strict' ? 12 : sensitivity === 'balanced' ? 7 : -1;

  if (threshold < 0) {
    return maxCount > 0 ? ranked.slice(0, maxCount) : ranked;
  }

  const chosen: AnalyzedFrame[] = [];

  for (const candidate of ranked) {
    const isDuplicate = chosen.some((existing) => {
      const hashDist = hammingDistance(existing.dHash, candidate.dHash);
      const closeInTime = Math.abs(existing.timestamp - candidate.timestamp) < 0.75;
      if (hashDist <= threshold) return true;
      if (closeInTime && hashDist <= threshold + 5) return true;
      return false;
    });

    if (!isDuplicate) {
      chosen.push(candidate);
      if (maxCount > 0 && chosen.length >= maxCount) {
        break;
      }
    }
  }

  return chosen;
}

export async function captureNativePngAtTime(
  videoUrl: string,
  timestamp: number,
  referencePeakComposite?: number
): Promise<{
  blob: Blob;
  objectUrl: string;
  width: number;
  height: number;
  metrics: FrameMetrics;
  clarityScore: number;
  sharpnessScore: number;
  exposurePercent: number;
  dHash: bigint;
}> {
  const video = await createOffscreenVideo(videoUrl);
  try {
    await seekVideoFrame(video, timestamp);

    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = width;
    fullCanvas.height = height;
    const fullCtx = fullCanvas.getContext('2d');
    if (!fullCtx) throw new AnalyzerError('PNG_CANVAS_FAILED');
    fullCtx.imageSmoothingEnabled = false;
    fullCtx.drawImage(video, 0, 0, width, height);

    const analysisScale = Math.min(1, 420 / Math.max(width, height));
    const aW = Math.max(64, Math.round(width * analysisScale));
    const aH = Math.max(64, Math.round(height * analysisScale));
    const aCanvas = document.createElement('canvas');
    aCanvas.width = aW;
    aCanvas.height = aH;
    const aCtx = aCanvas.getContext('2d', { willReadFrequently: true });
    if (!aCtx) throw new AnalyzerError('FRAME_ANALYZE_FAILED');
    aCtx.drawImage(video, 0, 0, aW, aH);
    const { metrics, dHash } = evaluateImageClarity(aCtx.getImageData(0, 0, aW, aH));

    const refPeak = Math.max(referencePeakComposite ?? 28, 16);
    const relativeScore = Math.min(1, metrics.rawComposite / refPeak);
    const absoluteScore = 1 - Math.exp(-metrics.rawComposite / 22);
    const clarityScore = Math.round(Math.max(1, Math.min(99, (relativeScore * 0.68 + absoluteScore * 0.32) * 100)));
    const sharpAbs = 1 - Math.exp(-Math.sqrt(metrics.laplacianVariance) / 24);
    const sharpnessScore = Math.round(Math.max(1, Math.min(99, sharpAbs * 100)));
    const exposurePercent = Math.round(metrics.exposureScore * 100);

    const blob = await new Promise<Blob>((resolve, reject) => {
      fullCanvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new AnalyzerError('PNG_ENCODE_FAILED'));
        },
        'image/png'
      );
    });

    return {
      blob,
      objectUrl: URL.createObjectURL(blob),
      width,
      height,
      metrics,
      clarityScore,
      sharpnessScore,
      exposurePercent,
      dHash,
    };
  } finally {
    video.src = '';
    video.load();
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function exportFramesAsZip(
  videoUrl: string,
  frames: AnalyzedFrame[],
  videoMeta: VideoMeta,
  naming: ZipExportNaming,
  onProgress: (current: number, total: number) => void
): Promise<void> {
  if (frames.length === 0) return;

  const video = await createOffscreenVideo(videoUrl);
  const zip = new JSZip();
  const baseName = sanitizeBaseName(videoMeta.name);

  try {
    const width = video.videoWidth || videoMeta.width;
    const height = video.videoHeight || videoMeta.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new AnalyzerError('ZIP_PREPARE_FAILED');
    ctx.imageSmoothingEnabled = false;

    const ordered = [...frames].sort((a, b) => a.timestamp - b.timestamp);

    for (let i = 0; i < ordered.length; i += 1) {
      const frame = ordered[i];
      await seekVideoFrame(video, frame.timestamp);
      ctx.drawImage(video, 0, 0, width, height);

      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new AnalyzerError('ZIP_PNG_FAILED'))),
          'image/png'
        );
      });

      const tc = formatTimecode(frame.timestamp).replace(/[:.]/g, '-');
      const idx = String(i + 1).padStart(2, '0');
      const fileName = `${baseName}_${idx}_${tc}_${naming.clarityTag}${frame.clarityScore}.png`;
      zip.file(fileName, pngBlob);
      onProgress(i + 1, ordered.length);
    }

    const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    triggerBlobDownload(zipBlob, `${baseName}_${naming.zipSuffix}_${width}x${height}.zip`);
  } finally {
    video.src = '';
    video.load();
  }
}
