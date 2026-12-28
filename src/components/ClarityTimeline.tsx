import React, { useMemo, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { AnalyzedFrame, formatTimecode } from '../lib/frameAnalyzer';

interface ClarityTimelineProps {
  allFrames: AnalyzedFrame[];
  highlightedIds: Set<string>;
  currentTime: number;
  duration: number;
  onSeekToFrame: (frame: AnalyzedFrame) => void;
}

export const ClarityTimeline: React.FC<ClarityTimelineProps> = ({
  allFrames,
  highlightedIds,
  currentTime,
  duration,
  onSeekToFrame,
}) => {
  const { t } = useI18n();
  const [hoveredFrame, setHoveredFrame] = useState<AnalyzedFrame | null>(null);

  const ordered = useMemo(
    () => [...allFrames].sort((a, b) => a.timestamp - b.timestamp),
    [allFrames]
  );

  if (ordered.length < 2 || duration <= 0) {
    return null;
  }

  const width = 760;
  const height = 104;
  const padTop = 10;
  const padBottom = 10;
  const usableH = height - padTop - padBottom;

  const toX = (ts: number) => Math.max(0, Math.min(width, (ts / duration) * width));
  const toY = (score: number) => padTop + usableH - (Math.max(0, Math.min(100, score)) / 100) * usableH;

  const linePoints = ordered.map((f) => `${toX(f.timestamp).toFixed(1)},${toY(f.clarityScore).toFixed(1)}`).join(' ');
  const areaPoints = `${toX(ordered[0].timestamp).toFixed(1)},${height - padBottom} ${linePoints} ${toX(ordered[ordered.length - 1].timestamp).toFixed(1)},${height - padBottom}`;

  const playheadX = toX(currentTime);

  const findNearestFrame = (e: React.MouseEvent<SVGSVGElement>): AnalyzedFrame | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = (e.clientX - rect.left) / rect.width;
    const targetTime = Math.max(0, Math.min(duration, ratio * duration));

    let nearest = ordered[0];
    let minDiff = Math.abs(ordered[0].timestamp - targetTime);
    for (const f of ordered) {
      const diff = Math.abs(f.timestamp - targetTime);
      if (diff < minDiff) {
        minDiff = diff;
        nearest = f;
      }
    }
    return nearest;
  };

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const nearest = findNearestFrame(e);
    if (nearest) onSeekToFrame(nearest);
  };

  const handleSvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
    setHoveredFrame(findNearestFrame(e));
  };

  return (
    <div className="mt-4 pt-4 border-t border-zinc-800">
      <div className="flex items-center justify-between gap-4 mb-2 text-xs text-zinc-400">
        <span className="font-medium text-zinc-200">{t('timeline.title')}</span>
        <div className="font-mono tabular-nums text-zinc-400 truncate">
          {hoveredFrame ? (
            <span>
              {t('timeline.hoverSummary', {
                timecode: formatTimecode(hoveredFrame.timestamp),
                score: hoveredFrame.clarityScore,
                tier: t(`tier.${hoveredFrame.tier}`),
              })}
            </span>
          ) : (
            <span>{t('timeline.hint')}</span>
          )}
        </div>
      </div>

      <div className="relative bg-[#0D0D10] border border-zinc-800/90 rounded-lg overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-24 block cursor-crosshair select-none"
          onClick={handleSvgClick}
          onMouseMove={handleSvgMove}
          onMouseLeave={() => setHoveredFrame(null)}
          role="img"
          aria-label={t('timeline.ariaLabel')}
        >
          <defs>
            <linearGradient id="clarityAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.26" />
              <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          <line x1="0" y1={toY(80)} x2={width} y2={toY(80)} stroke="#27272A" strokeDasharray="3 4" strokeWidth="1" />
          <line x1="0" y1={toY(50)} x2={width} y2={toY(50)} stroke="#1F1F23" strokeWidth="1" />

          <polygon points={areaPoints} fill="url(#clarityAreaGrad)" />
          <polyline
            points={linePoints}
            fill="none"
            stroke="#D4D4D8"
            strokeWidth="1.6"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {ordered.map((frame) => {
            if (!highlightedIds.has(frame.id)) return null;
            const cx = toX(frame.timestamp);
            const cy = toY(frame.clarityScore);
            return (
              <g key={frame.id}>
                <line
                  x1={cx}
                  y1={cy}
                  x2={cx}
                  y2={height - padBottom}
                  stroke="#F59E0B"
                  strokeOpacity="0.35"
                  strokeWidth="1"
                />
                <circle cx={cx} cy={cy} r="3.5" fill="#F59E0B" stroke="#09090B" strokeWidth="1.2" />
              </g>
            );
          })}

          {hoveredFrame && (
            <g>
              <line
                x1={toX(hoveredFrame.timestamp)}
                y1={0}
                x2={toX(hoveredFrame.timestamp)}
                y2={height}
                stroke="#FAFAFA"
                strokeOpacity="0.3"
                strokeWidth="1"
              />
              <circle
                cx={toX(hoveredFrame.timestamp)}
                cy={toY(hoveredFrame.clarityScore)}
                r="4.5"
                fill="#FAFAFA"
                stroke="#09090B"
                strokeWidth="1.5"
              />
            </g>
          )}

          <line x1={playheadX} y1={0} x2={playheadX} y2={height} stroke="#F59E0B" strokeWidth="1.5" />
        </svg>
      </div>

      <div className="flex items-center justify-between mt-1.5 text-[11px] font-mono tabular-nums text-zinc-500">
        <span>00:00.00</span>
        <span>{formatTimecode(duration / 2)}</span>
        <span>{formatTimecode(duration)}</span>
      </div>
    </div>
  );
};
