import { ArrowRight, Clock, Film, PlayCircle, Search, Settings, Sparkles, X } from 'lucide-react';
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
        setMetaError('推荐榜单暂未连通，可在「设置与源」中开启自动检测代理或填写本地代理地址。');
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
    <div className="h-full overflow-y-auto px-7 py-6 space-y-8">
      {/* Hero Search Banner */}
      <section className="glass-panel rounded-3xl p-7 relative overflow-hidden">
        <div className="absolute -right-12 -top-12 w-60 h-60 rounded-full bg-cyan-500/15 blur-3xl pointer-events-none" />
        <div className="absolute -left-10 -bottom-16 w-60 h-60 rounded-full bg-indigo-500/15 blur-3xl pointer-events-none" />
        <div className="relative z-10 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/20 text-cyan-300 text-xs mb-3">
            <Sparkles className="w-3.5 h-3.5" />
            本地 Rust 聚合引擎 · 零 VPS · 智能代理回退
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">
            想看什么，直接搜
          </h1>
          <p className="text-sm text-slate-400 mt-1.5">
            多源并发流式聚合，内置本地安全转发、自动熔断与成人内容过滤。
          </p>

          <form onSubmit={handleSubmit} className="mt-5 flex gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入片名、剧集、动漫或综艺关键词..."
                className="w-full h-11 pl-10 pr-4 rounded-xl bg-surface-950/75 border border-white/15 focus:border-cyan-400/60 focus:outline-none text-sm text-white placeholder:text-slate-500"
              />
            </div>
            <button
              type="submit"
              className="h-11 px-5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-500 hover:from-cyan-400 hover:to-blue-400 text-slate-950 font-semibold text-sm flex items-center gap-1.5 transition shrink-0"
            >
              搜索
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </section>

      {/* No sources onboarding banner */}
      {sourceCount === 0 && (
        <div className="rounded-2xl p-4 bg-amber-500/10 border border-amber-400/25 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Settings className="w-5 h-5 text-amber-300 shrink-0" />
            <div>
              <div className="text-sm font-medium text-amber-200">
                尚未配置视频源
              </div>
              <div className="text-xs text-amber-200/75 mt-0.5">
                本客户端不内置任何第三方片源。请前往「设置与源」导入订阅链接（兼容 LunaTV / MoonTV / VPSMoonTV 格式）或本地 JSON 文件。
              </div>
            </div>
          </div>
          <button
            onClick={() => onNavigate('settings')}
            className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-semibold shrink-0 transition"
          >
            去配置源
          </button>
        </div>
      )}

      {/* Continue Watching */}
      {records.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3.5">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-cyan-300" />
              继续观看
            </h2>
            <button
              onClick={() => onNavigate('library')}
              className="text-xs text-slate-400 hover:text-cyan-300 transition"
            >
              查看全部 →
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {records.slice(0, 6).map((rec) => {
              const pct =
                rec.totalTime > 0 ? (rec.playTime / rec.totalTime) * 100 : 0;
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
                    className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-surface-900 border border-white/15 text-slate-300 hover:text-rose-400 hover:border-rose-400/40 flex items-center justify-center opacity-0 group-hover/rec:opacity-100 transition"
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
        <div className="rounded-2xl p-4 bg-white/5 border border-white/10 text-xs text-slate-300 flex items-center justify-between gap-4">
          <span>{metaError}</span>
          <button
            onClick={() => onNavigate('settings')}
            className="text-cyan-300 hover:text-cyan-200 font-medium shrink-0"
          >
            检查代理设置
          </button>
        </div>
      )}

      {/* Shelves */}
      {loading && hotMovies.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 gap-4">
          {Array.from({ length: 14 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-[2/3] rounded-xl bg-white/5 animate-pulse" />
              <div className="h-3.5 w-3/4 rounded bg-white/5 animate-pulse" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {hotMovies.length > 0 && (
            <Shelf
              title="热门电影"
              icon={<Film className="w-4 h-4 text-cyan-300" />}
              items={hotMovies}
              runtime={runtime}
              onMore={() => onNavigate('movie')}
              onSelect={onSearch}
            />
          )}
          {hotTv.length > 0 && (
            <Shelf
              title="热门剧集"
              icon={<PlayCircle className="w-4 h-4 text-indigo-300" />}
              items={hotTv}
              runtime={runtime}
              onMore={() => onNavigate('tv')}
              onSelect={onSearch}
            />
          )}
          {todayAnime.length > 0 && (
            <Shelf
              title="今日番剧"
              icon={<Sparkles className="w-4 h-4 text-pink-300" />}
              items={todayAnime}
              runtime={runtime}
              onMore={() => onNavigate('anime')}
              onSelect={onSearch}
            />
          )}
          {hotShows.length > 0 && (
            <Shelf
              title="热门综艺"
              icon={<PlayCircle className="w-4 h-4 text-emerald-300" />}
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
  icon,
  items,
  runtime,
  onMore,
  onSelect,
}: {
  title: string;
  icon: React.ReactNode;
  items: DoubanItem[];
  runtime: RuntimeInfo | null;
  onMore: () => void;
  onSelect: (title: string) => void;
}) {
  return (
    <section>
      <div className="flex items-center justify-between mb-3.5">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          {icon}
          {title}
        </h2>
        <button
          onClick={onMore}
          className="text-xs text-slate-400 hover:text-cyan-300 transition"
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
