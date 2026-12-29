import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import PosterCard from '@/components/PosterCard';
import { api } from '@/lib/api';
import type { DoubanItem, RuntimeInfo } from '@/types';

interface ExplorePageProps {
  mode: 'movie' | 'tv' | 'anime' | 'show';
  runtime: RuntimeInfo | null;
  onSearch: (title: string) => void;
}

const MOVIE_REGIONS = new Set(['华语', '欧美', '韩国', '日本']);

const META = {
  movie: {
    title: '电影片库',
    categories: ['热门', '最新', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '动作', '喜剧', '科幻', '悬疑', '爱情'],
  },
  tv: {
    title: '热门剧集',
    categories: ['全部', '国产剧', '美剧', '日剧', '韩剧', '港剧', '英剧', '动画', '纪录片'],
  },
  anime: {
    title: '动漫番剧',
    categories: ['热门趋势', '季度新番'],
  },
  show: {
    title: '综艺节目',
    categories: ['全部', '真人秀', '脱口秀', '音乐', '选秀', '访谈'],
  },
};

export default function ExplorePage({ mode, runtime, onSearch }: ExplorePageProps) {
  const cfg = META[mode];
  const [category, setCategory] = useState(cfg.categories[0]);
  const [sort, setSort] = useState(mode === 'anime' ? 'heat' : 'U');
  const [year, setYear] = useState(new Date().getFullYear().toString());
  const [season, setSeason] = useState('all');
  const [items, setItems] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pageStart, setPageStart] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const reqIdRef = useRef(0);

  const loadPage = async (start: number, append: boolean) => {
    const reqId = ++reqIdRef.current;
    if (!append) {
      setItems([]);
      setError('');
    }
    setLoading(true);
    try {
      let data: DoubanItem[] = [];
      if (mode === 'anime') {
        if (category === '热门趋势') {
          data = await api.getBangumiTrending(start, 24);
        } else {
          data = await api.getBangumiSeason(year, season, sort, start, 24);
        }
      } else if (mode === 'movie') {
        if (['热门', '最新', '豆瓣高分', '冷门佳片'].includes(category)) {
          data = await api.getDoubanHot('movie', category, '全部', start, 24);
        } else if (MOVIE_REGIONS.has(category)) {
          data = await api.getDoubanRecommend('movie', 'all', category, 'all', sort, start, 24);
        } else {
          data = await api.getDoubanRecommend('movie', category, 'all', 'all', sort, start, 24);
        }
      } else if (mode === 'tv') {
        if (category === '全部') {
          data = await api.getDoubanHot('tv', 'tv', 'tv', start, 24);
        } else {
          data = await api.getDoubanRecommend('tv', category, 'all', 'all', sort, start, 24);
        }
      } else {
        if (category === '全部') {
          data = await api.getDoubanHot('tv', 'show', 'show', start, 24);
        } else {
          data = await api.getDoubanRecommend('tv', category, 'all', 'all', sort, start, 24);
        }
      }
      if (reqId !== reqIdRef.current) return;
      setItems((prev) => (append ? [...prev, ...data] : data));
      setHasMore(data.length >= 16);
      setPageStart(start);
    } catch (e) {
      if (reqId !== reqIdRef.current) return;
      setError(String(e));
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    loadPage(0, false);
    return () => {
      reqIdRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, sort, year, season]);

  return (
    <div className="h-full overflow-y-auto px-7 py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-white">{cfg.title}</h1>
        {mode === 'anime' && category === '季度新番' && (
          <div className="flex items-center gap-2 text-xs">
            <select
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-surface-800 border border-white/15 text-slate-200 focus:outline-none"
            >
              {Array.from({ length: 8 }).map((_, i) => {
                const y = (new Date().getFullYear() - i).toString();
                return (
                  <option key={y} value={y}>
                    {y}年
                  </option>
                );
              })}
            </select>
            <select
              value={season}
              onChange={(e) => setSeason(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-surface-800 border border-white/15 text-slate-200 focus:outline-none"
            >
              <option value="all">全年</option>
              <option value="winter">1月冬番</option>
              <option value="spring">4月春番</option>
              <option value="summer">7月夏番</option>
              <option value="autumn">10月秋番</option>
            </select>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-surface-800 border border-white/15 text-slate-200 focus:outline-none"
            >
              <option value="heat">按热度</option>
              <option value="rank">按评分</option>
            </select>
          </div>
        )}
      </div>

      {/* Category chips */}
      <div className="flex flex-wrap gap-2">
        {cfg.categories.map((cat) => (
          <button
            key={cat}
            onClick={() => setCategory(cat)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition border ${
              category === cat
                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/40'
                : 'bg-white/5 text-slate-300 border-white/10 hover:bg-white/10'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-xl p-4 bg-rose-500/10 border border-rose-400/25 text-xs text-rose-200">
          获取数据失败：{error}（可在「设置与源」中开启自动检测代理或检查网络）
        </div>
      )}

      {items.length === 0 && loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4">
          {Array.from({ length: 21 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-[2/3] rounded-xl bg-white/5 animate-pulse" />
              <div className="h-3.5 w-3/4 rounded bg-white/5 animate-pulse" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4">
            {items.map((item) => (
              <PosterCard
                key={`${mode}-${category}-${item.id}`}
                title={item.title}
                poster={item.poster}
                rate={item.rate}
                year={item.year}
                runtime={runtime}
                onClick={() => onSearch(item.title)}
              />
            ))}
          </div>
          {hasMore && (
            <div className="flex justify-center pt-4 pb-6">
              <button
                onClick={() => loadPage(pageStart + 24, true)}
                disabled={loading}
                className="px-6 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-sm text-white flex items-center gap-2 transition disabled:opacity-50"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                加载更多
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
