import { ArrowRight, Clock, Search, Settings, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import PosterCard from '@/components/PosterCard';
import { api, formatSeconds } from '@/lib/api';
import type { BgmCalendarDay, DoubanItem, PageRoute, PlayRecord, RuntimeInfo } from '@/types';

interface HomePageProps {
  runtime: RuntimeInfo | null;
  sourceCount: number;
  onSearch: (query: string) => void;
  onResume: (record: PlayRecord) => void;
  onNavigate: (route: PageRoute) => void;
}

export default function HomePage({
  runtime,
  sourceCount,
  onSearch,
  onResume,
  onNavigate,
}: HomePageProps) {
  const [query, setQuery] = useState('');
  const [records, setRecords] = useState<PlayRecord[]>([]);
  const [hotMovies, setHotMovies] = useState<DoubanItem[]>([]);
  const [hotTv, setHotTv] = useState<DoubanItem[]>([]);
  const [hotShows, setHotShows] = useState<DoubanItem[]>([]);
  const [todayAnime, setTodayAnime] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [metaError, setMetaError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setMetaError('');

    api
      .listPlayRecords()
      .then((list) => {
        if (active) setRecords(list.slice(0, 10));
      })
      .catch(() => {});

    Promise.allSettled([
      api.getDoubanHot('movie', '热门', '全部', 0, 14),
      api.getDoubanHot('tv', 'tv', 'tv', 0, 14),
      api.getDoubanHot('tv', 'show', 'show', 0, 14),
      api.getBangumiCalendar(),
    ]).then(([m, t, s, b]) => {
      if (!active) return;
      if (m.status === 'fulfilled') setHotMovies(m.value);
      if (t.status === 'fulfilled') setHotTv(t.value);
      if (s.status === 'fulfilled') setHotShows(s.value);
      if (b.status === 'fulfilled') {
        const jsDay = new Date().getDay();
        const bgmDay = jsDay === 0 ? 7 : jsDay;
        const found = b.value.find((d: BgmCalendarDay) => d.weekday === bgmDay);
        setTodayAnime((found?.items || b.value[0]?.items || []).slice(0, 14));
      }
      if (
        m.status === 'rejected' &&
        t.status === 'rejected' &&
        s.status === 'rejected' &&
        b.status === 'rejected'
      ) {
        setMetaError('推荐榜单暂未连通，可在「设置与源」中检查自动代理设置。');
      }
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (trimmed) onSearch(trimmed);
  };

  const handleDeleteRecord = async (e: React.MouseEvent, rec: PlayRecord) => {
    e.stopPropagation();
    await api.deletePlayRecord(rec.source, rec.videoId);
    setRecords((prev) =>
      prev.filter((r) => !(r.source === rec.source && r.videoId === rec.videoId))
    );
  };

  return (
    <div className="h-full overflow-y-auto px-7 py-6 space-y-8 pb-10">
      {/* Minimal Open Search Masthead (no heavy boxed hero banner) */}
      <section className="glass-panel rounded-3xl px-7 py-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-white tracking-tight">
            探索与即时搜索
          </h1>
          <p className="text-[13px] text-slate-400 mt-1">
            多源并发聚合检索，支持自定义壁纸与倍速清晰度播放。
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2.5 w-full lg:max-w-lg shrink-0">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入片名、剧集、动漫或综艺..."
              className="w-full h-11 pl-10 pr-4 rounded-xl glass-input text-[13px] placeholder:text-slate-500"
            />
          </div>
          <button
            type="submit"
            className="h-11 px-5 rounded-xl accent-btn text-[13px] flex items-center gap-1.5 shrink-0"
          >
            搜索
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </section>

      {/* No sources onboarding notice */}
      {sourceCount === 0 && (
        <div className="glass-panel-subtle rounded-2xl p-4 border-amber-400/25 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Settings className="w-5 h-5 text-amber-300 shrink-0" />
            <div>
              <div className="text-[13px] font-medium text-amber-100">尚未配置视频源</div>
              <div className="text-xs text-slate-400 mt-0.5">
                请前往「设置与源」导入订阅链接或本地 JSON 文件后即可搜索播放。
              </div>
            </div>
          </div>
          <button
            onClick={() => onNavigate('settings')}
            className="px-4 py-2 rounded-xl accent-btn text-xs shrink-0"
          >
            去导入源
          </button>
        </div>
      )}

      {/* Continue Watching */}
      {records.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-semibold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 accent-text" />
              继续观看
            </h2>
            <button
              onClick={() => onNavigate('library')}
              className="text-xs text-slate-400 hover:text-white transition-colors"
            >
              查看全部 →
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {records.slice(0, 6).map((rec) => {
              const pct = rec.totalTime > 0 ? (rec.playTime / rec.totalTime) * 100 : 0;
              return (
                <div key={`${rec.source}+${rec.videoId}`} className="relative group/rec">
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
                    onClick={(e) => handleDeleteRecord(e, rec)}
                    title="移除记录"
                    className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full glass-sidebar text-slate-300 hover:text-rose-300 flex items-center justify-center opacity-0 group-hover/rec:opacity-100 transition-opacity"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {metaError && (
        <div className="glass-panel-subtle rounded-2xl p-4 text-xs text-slate-300 flex items-center justify-between gap-4">
          <span>{metaError}</span>
          <button
            onClick={() => onNavigate('settings')}
            className="accent-text hover:opacity-80 font-medium shrink-0"
          >
            检查代理设置
          </button>
        </div>
      )}

      {/* Content Shelves */}
      {loading && hotMovies.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 gap-4">
          {Array.from({ length: 14 }).map((_, i) => (
            <div key={i} className="space-y-2.5">
              <div className="aspect-[2/3] rounded-2xl bg-white/[0.05] animate-pulse" />
              <div className="h-3.5 w-3/4 rounded bg-white/[0.05] animate-pulse" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {hotMovies.length > 0 && (
            <Shelf
              title="热门电影"
              items={hotMovies}
              runtime={runtime}
              onMore={() => onNavigate('movie')}
              onSelect={onSearch}
            />
          )}
          {hotTv.length > 0 && (
            <Shelf
              title="热门剧集"
              items={hotTv}
              runtime={runtime}
              onMore={() => onNavigate('tv')}
              onSelect={onSearch}
            />
          )}
          {todayAnime.length > 0 && (
            <Shelf
              title="今日番剧"
              items={todayAnime}
              runtime={runtime}
              onMore={() => onNavigate('anime')}
              onSelect={onSearch}
            />
          )}
          {hotShows.length > 0 && (
            <Shelf
              title="热门综艺"
              items={hotShows}
              runtime={runtime}
              onMore={() => onNavigate('show')}
              onSelect={onSearch}
            />
          )}
        </>
      )}
    </div>
  );
}

function Shelf({
  title,
  items,
  runtime,
  onMore,
  onSelect,
}: {
  title: string;
  items: DoubanItem[];
  runtime: RuntimeInfo | null;
  onMore: () => void;
  onSelect: (title: string) => void;
}) {
  return (
    <section className="space-y-3.5">
      <div className="flex items-center justify-between border-b border-white/[0.06] pb-2.5">
        <h2 className="text-[15px] font-semibold text-white">{title}</h2>
        <button
          onClick={onMore}
          className="text-xs text-slate-400 hover:text-white transition-colors"
        >
          更多 →
        </button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
        {items.map((item) => (
          <PosterCard
            key={`${title}-${item.id}`}
            title={item.title}
            poster={item.poster}
            rate={item.rate}
            year={item.year}
            runtime={runtime}
            onClick={() => onSelect(item.title)}
          />
        ))}
      </div>
    </section>
  );
}
