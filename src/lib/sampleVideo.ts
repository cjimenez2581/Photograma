import { AnalyzerError } from './frameAnalyzer';

export interface SampleVideoLabels {
  scene1Label: string;
  headlineTop: string;
  headlineBottom: string;
  specimenSubtitle: string;
  fileBaseName: string;
}

/**
 * Generates a short 1280x720 demo video directly in the browser with alternating
 * razor-sharp scenes, deliberate motion-blur transitions, and dark fades.
 */
export async function createSampleDemoVideo(labels: SampleVideoLabels): Promise<File> {
  const width = 1280;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (!ctx || typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
    throw new AnalyzerError('DEMO_UNSUPPORTED');
  }

  const mimeCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: 6_000_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
    recorder.onerror = () => reject(new AnalyzerError('DEMO_RECORD_FAILED'));
  });

  const drawArchitecturalScene = (blurPx: number, phase: number) => {
    ctx.save();
    ctx.filter = blurPx > 0.2 ? `blur(${blurPx.toFixed(1)}px)` : 'none';

    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#0f172a');
    sky.addColorStop(0.6, '#1e293b');
    sky.addColorStop(1, '#334155');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(140 + phase * 18, 120, 290, 520);
    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < 9; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        ctx.fillRect(166 + phase * 18 + c * 62, 152 + r * 50, 42, 28);
      }
    }

    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(480 - phase * 12, 210, 220, 430);
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 4;
    for (let y = 240; y < 620; y += 26) {
      ctx.beginPath();
      ctx.moveTo(495 - phase * 12, y);
      ctx.lineTo(685 - phase * 12, y);
      ctx.stroke();
    }

    ctx.fillStyle = '#fafafa';
    ctx.fillRect(760, 140, 380, 380);
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 3;
    for (let i = 1; i <= 12; i += 1) {
      ctx.beginPath();
      ctx.arc(950, 330, i * 14, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#09090b';
    ctx.font = '600 24px monospace';
    ctx.fillText(labels.scene1Label, 776, 565);
    ctx.restore();
  };

  const drawBotanicalStudioScene = (blurPx: number, phase: number) => {
    ctx.save();
    ctx.filter = blurPx > 0.2 ? `blur(${blurPx.toFixed(1)}px)` : 'none';

    ctx.fillStyle = '#141715';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = '#232925';
    ctx.lineWidth = 2;
    for (let x = -height; x < width + height; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + height, height);
      ctx.stroke();
    }

    ctx.translate(width / 2 + phase * 30, height / 2);
    for (let i = 0; i < 24; i += 1) {
      ctx.save();
      ctx.rotate((i * Math.PI) / 12);
      ctx.strokeStyle = i % 2 === 0 ? '#e5e7eb' : '#f59e0b';
      ctx.lineWidth = 3;
      ctx.strokeRect(-190, -18, 380, 36);
      ctx.restore();
    }
    ctx.fillStyle = '#fafafa';
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#09090b';
    ctx.font = '700 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('1280×720', 0, 8);
    ctx.restore();
  };

  const drawTypographySpecimenScene = (blurPx: number) => {
    ctx.save();
    ctx.filter = blurPx > 0.2 ? `blur(${blurPx.toFixed(1)}px)` : 'none';

    ctx.fillStyle = '#f4f4f5';
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#09090b';
    ctx.font = '700 108px sans-serif';
    ctx.fillText(labels.headlineTop, 110, 250);
    ctx.fillStyle = '#d97706';
    ctx.fillText(labels.headlineBottom, 110, 380);

    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(110, 430);
    ctx.lineTo(1170, 430);
    ctx.stroke();

    ctx.fillStyle = '#18181b';
    ctx.font = '500 22px monospace';
    ctx.fillText(labels.specimenSubtitle, 110, 490);
    for (let i = 0; i < 48; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? '#09090b' : '#a1a1aa';
      ctx.fillRect(110 + i * 22, 535, 11, 74);
    }
    ctx.restore();
  };

  recorder.start();

  const totalDurationMs = 5400;
  const startPerf = performance.now();

  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsed = performance.now() - startPerf;
      const t = elapsed / 1000;

      if (elapsed >= totalDurationMs) {
        resolve();
        return;
      }

      if (t < 1.5) {
        const distFromSharp = Math.abs(t - 0.85);
        const blur = distFromSharp < 0.22 ? 0 : Math.min(16, (distFromSharp - 0.22) * 26);
        drawArchitecturalScene(blur, t - 0.85);
      } else if (t < 1.95) {
        ctx.fillStyle = '#050507';
        ctx.fillRect(0, 0, width, height);
      } else if (t < 3.55) {
        const distFromSharp = Math.abs(t - 2.75);
        const blur = distFromSharp < 0.24 ? 0 : Math.min(18, (distFromSharp - 0.24) * 28);
        drawBotanicalStudioScene(blur, (t - 2.75) * 0.8);
      } else if (t < 3.9) {
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, width, height);
      } else {
        const distFromSharp = Math.abs(t - 4.65);
        const blur = distFromSharp < 0.25 ? 0 : Math.min(15, (distFromSharp - 0.25) * 24);
        drawTypographySpecimenScene(blur);
      }

      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  recorder.stop();
  const blob = await stopped;
  stream.getTracks().forEach((track) => track.stop());

  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
  return new File([blob], `${labels.fileBaseName}.${ext}`, { type: blob.type || 'video/webm' });
}
