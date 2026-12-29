import { Clock, Heart, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import PosterCard from '@/components/PosterCard';
import { api, formatSeconds } from '@/lib/api';
import type { FavoriteItem, PlayRecord, RuntimeInfo } from '@/types';

interface LibraryPageProps {
  runtime: RuntimeInfo | null;
  onResume: (record: PlayRecord) => void;
  onSearch: (title: string) => void;
}

export default function LibraryPage({
  runtime,
  onResume,
  onSearch,
}: LibraryPageProps) {
  const [tab, setTab] = useState<'history' | 'favorites'>('history');
  const [records, setRecords] = useState<PlayRecord[]>([]);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);

  const reload = () => {
    api.listPlayRecords().then(setRecords).catch(() => {});
    api.listFavorites().then(setFavorites).catch(() => {});
  };

  useEffect(() => {
    reload();
  }, []);

  return (
    <div className="h-full overflow-y-auto px-7 py-6 space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setTab('history')}
            className={`px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 transition border ${
              tab === 'history'
                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/35'
                : 'bg-white/5 text-slate-300 border-white/10 hover:bg-white/10'
            }`}
          >
            <Clock className="w-4 h-4" />
            观看历史 ({records.length})
          </button>
          <button
            onClick={() => setTab('favorites')}
            className={`px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 transition border ${
              tab === 'favorites'
                ? 'bg-rose-500/20 text-rose-200 border-rose-400/35'
                : 'bg-white/5 text-slate-300 border-white/10 hover:bg-white/10'
            }`}
          >
            <Heart className="w-4 h-4" />
            我的收藏 ({favorites.length})
          </button>
        </div>

        <button
          onClick={async () => {
            if (tab === 'history') {
              await api.clearPlayRecords();
              setRecords([]);
            } else {
              await api.clearFavorites();
              setFavorites([]);
            }
          }}
          className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-rose-500/15 border border-white/10 hover:border-rose-400/30 text-xs text-slate-300 hover:text-rose-200 flex items-center gap-1.5 transition"
        >
          <Trash2 className="w-3.5 h-3.5" />
          清空当前列表
        </button>
      </div>

      {tab === 'history' ? (
        records.length === 0 ? (
          <div className="glass-panel rounded-2xl p-12 text-center text-sm text-slate-400">
            暂无观看历史
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4 pb-8">
            {records.map((rec) => {
              const pct = rec.totalTime > 0 ? (rec.playTime / rec.totalTime) * 100 : 0;
              return (
                <div key={`${rec.source}+${rec.videoId}`} className="relative group/item">
                  <PosterCard
                    title={rec.title}
                    poster={rec.cover}
                    year={rec.year}
                    badge={`第${rec.epIndex + 1}集`}
                    subtitle={`${formatSeconds(rec.playTime)} · ${rec.sourceName}`}
                    progressPercent={pct}
                    runtime={runtime}
                    onClick={() => onResume(rec)}
                  />
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      await api.deletePlayRecord(rec.source, rec.videoId);
                      setRecords((prev) =>
                        prev.filter((x) => !(x.source === rec.source && x.videoId === rec.videoId))
                      );
                    }}
                    className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-surface-900 border border-white/15 text-slate-300 hover:text-rose-400 flex items-center justify-center opacity-0 group-hover/item:opacity-100 transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )
      ) : favorites.length === 0 ? (
        <div className="glass-panel rounded-2xl p-12 text-center text-sm text-slate-400">
          暂无收藏影片
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4 pb-8">
          {favorites.map((fav) => (
            <div key={`${fav.source}+${fav.videoId}`} className="relative group/item">
              <PosterCard
                title={fav.title}
                poster={fav.cover}
                year={fav.year}
                subtitle={`${fav.sourceName} · ${fav.totalEpisodes}集`}
                runtime={runtime}
                onClick={() => onSearch(fav.searchTitle || fav.title)}
              />
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  await api.deleteFavorite(fav.source, fav.videoId);
                  setFavorites((prev) =>
                    prev.filter((x) => !(x.source === fav.source && x.videoId === fav.videoId))
                  );
                }}
                className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-surface-900 border border-white/15 text-slate-300 hover:text-rose-400 flex items-center justify-center opacity-0 group-hover/item:opacity-100 transition"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
