import { useMemo } from 'react';
import { Film, PlayCircle } from 'lucide-react';
import { resolveExternalVideoEmbed } from '../../lib/propertyMedia';

interface HostelVideoPlayerProps {
  videos: readonly string[];
  hostelName: string;
  posterUrl?: string;
}

export function HostelVideoPlayer({
  videos,
  hostelName,
  posterUrl,
}: HostelVideoPlayerProps) {
  const resolvedVideos = useMemo(
    () =>
      videos
        .map((url) => resolveExternalVideoEmbed(url))
        .filter((v): v is NonNullable<typeof v> => v !== null),
    [videos]
  );

  if (resolvedVideos.length === 0) return null;

  return (
    <section className="mt-8" aria-label="Hostel walkthrough videos">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-display text-xl font-semibold text-slate-900 dark:text-white">
          <Film className="h-5 w-5 text-[#10B981]" />
          <span>Hostel Walkthrough {resolvedVideos.length === 1 ? 'Video' : 'Videos'}</span>
        </h2>
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-[#065F46] dark:text-emerald-300">
          <PlayCircle className="h-3.5 w-3.5" /> Ready to play
        </span>
      </div>

      <div
        className={`mt-4 grid gap-4 ${
          resolvedVideos.length > 1 ? 'md:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {resolvedVideos.map((vid, idx) => (
          <div
            key={`${vid.originalUrl}-${idx}`}
            className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 shadow-sm dark:border-slate-800"
          >
            <div
              className={
                vid.isVertical
                  ? 'mx-auto aspect-9/16 max-h-[540px] w-full max-w-[320px] bg-black'
                  : 'aspect-video w-full bg-black'
              }
            >
              {vid.kind === 'native_video' ? (
                <video
                  src={vid.embedUrl}
                  poster={posterUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="h-full w-full bg-black object-contain"
                />
              ) : (
                <iframe
                  src={vid.embedUrl}
                  title={`${hostelName} — ${vid.providerLabel} ${idx + 1}`}
                  loading="lazy"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                  allowFullScreen
                  className="h-full w-full border-0"
                />
              )}
            </div>
            <div className="flex items-center justify-between border-t border-slate-800 px-3.5 py-2 text-xs text-slate-300">
              <span className="font-semibold text-white">{vid.providerLabel}</span>
              <span>{hostelName}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
