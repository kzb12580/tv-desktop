import { Film, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { buildProxyImageUrl } from '@/lib/api';
import type { RuntimeInfo } from '@/types';

interface PosterCardProps {
  title: string;
  poster: string;
  rate?: string;
  year?: string;
  badge?: string;
  subtitle?: string;
  progressPercent?: number;
  runtime: RuntimeInfo | null;
  onClick: () => void;
}

export default function PosterCard({
  title,
  poster,
  rate,
  year,
  badge,
  subtitle,
  progressPercent,
  runtime,
  onClick,
}: PosterCardProps) {
  const [imgErr, setImgErr] = useState(false);
  const src = buildProxyImageUrl(poster, runtime);

  useEffect(() => {
    setImgErr(false);
  }, [src]);

  const metaLine = [subtitle, year].filter(Boolean).join(' · ');

  return (
    <button
      onClick={onClick}
      className="group text-left w-full focus:outline-none"
    >
      <div
        className="relative aspect-[2/3] w-full rounded-2xl overflow-hidden bg-black/35 border border-white/[0.09] accent-ring-hover transition-[transform,border-color,box-shadow] duration-200 group-hover:-translate-y-1"
        style={{ transitionTimingFunction: 'var(--ease-ui)' }}
      >
        {!imgErr && src ? (
          <img
            key={src}
            src={src}
            alt={title}
            loading="lazy"
            decoding="async"
            onError={() => setImgErr(true)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 bg-gradient-to-br from-white/[0.04] to-black/60 px-3">
            <Film className="w-7 h-7 mb-2 opacity-40" />
            <span className="text-[11px] text-center line-clamp-2 opacity-75">
              {title}
            </span>
          </div>
        )}

        {/* Hover luminous play overlay */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center">
          <div
            className="w-11 h-11 rounded-full flex items-center justify-center shadow-xl scale-90 group-hover:scale-100 transition-transform duration-200"
            style={{
              background: 'rgba(var(--accent-rgb), 0.92)',
              color: 'var(--accent-ink)',
            }}
          >
            <Play className="w-5 h-5 fill-current ml-0.5" />
          </div>
        </div>

        {/* Watch progress line */}
        {typeof progressPercent === 'number' && progressPercent > 0 && (
          <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/15">
            <div
              className="h-full"
              style={{
                width: `${Math.min(100, Math.max(2, progressPercent))}%`,
                background: 'var(--accent)',
              }}
            />
          </div>
        )}
      </div>

      {/* Clean typographic metadata below poster (no noisy floating pills) */}
      <div className="mt-2.5 px-0.5 space-y-0.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-[13px] font-medium text-slate-100 truncate group-hover:text-white transition-colors">
            {title}
          </div>
          {rate && (
            <span className="text-[11px] font-medium accent-text num-tabular shrink-0">
              {rate}
            </span>
          )}
        </div>
        {(metaLine || badge) && (
          <div className="text-[11px] text-slate-400 truncate num-tabular">
            {[badge, metaLine].filter(Boolean).join(' · ')}
          </div>
        )}
      </div>
    </button>
  );
}
