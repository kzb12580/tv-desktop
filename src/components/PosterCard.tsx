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

  return (
    <button
      onClick={onClick}
      className="group text-left w-full focus:outline-none"
    >
      <div className="relative aspect-[2/3] w-full rounded-xl overflow-hidden bg-surface-800 border border-white/10 group-hover:border-cyan-400/50 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-lg group-hover:shadow-cyan-500/10">
        {!imgErr && src ? (
          <img
            key={src}
            src={src}
            alt={title}
            loading="lazy"
            decoding="async"
            onError={() => setImgErr(true)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 bg-gradient-to-br from-surface-800 to-surface-900 px-2">
            <Film className="w-8 h-8 mb-2 opacity-50" />
            <span className="text-[11px] text-center line-clamp-2 opacity-75">
              {title}
            </span>
          </div>
        )}

        {/* Top badges */}
        {rate && (
          <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded-md bg-black/70 backdrop-blur-sm text-amber-300 text-[11px] font-semibold">
            ★ {rate}
          </span>
        )}
        {badge && (
          <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-cyan-500/85 text-slate-950 text-[10px] font-bold">
            {badge}
          </span>
        )}

        {/* Hover play overlay */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
          <div className="w-11 h-11 rounded-full bg-cyan-400/90 text-slate-950 flex items-center justify-center shadow-lg scale-90 group-hover:scale-100 transition-transform">
            <Play className="w-5 h-5 fill-current ml-0.5" />
          </div>
        </div>

        {/* Year pill */}
        {year && !progressPercent && (
          <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/65 text-slate-200 text-[10px]">
            {year}
          </span>
        )}

        {/* Watch progress bar */}
        {typeof progressPercent === 'number' && progressPercent > 0 && (
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/20">
            <div
              className="h-full bg-cyan-400"
              style={{ width: `${Math.min(100, Math.max(2, progressPercent))}%` }}
            />
          </div>
        )}
      </div>

      <div className="mt-2 px-0.5">
        <div className="text-[13px] font-medium text-slate-100 truncate group-hover:text-cyan-300 transition-colors">
          {title}
        </div>
        {subtitle && (
          <div className="text-[11px] text-slate-400 truncate mt-0.5">{subtitle}</div>
        )}
      </div>
    </button>
  );
}
