import { History, Loader2, Search, ShieldCheck, Square, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import PosterCard from '@/components/PosterCard';
import { api } from '@/lib/api';
import type {
  AggregatedVideo,
  RuntimeInfo,
  SearchResultItem,
  Settings,
} from '@/types';

interface SearchPageProps {
  initialQuery: string;
  runtime: RuntimeInfo | null;
  settings: Settings | null;
  onPlay: (group: AggregatedVideo, selectedSource?: SearchResultItem) => void;
  onOpenSettings: () => void;
}

function normalizeTitle(t: string): string {
  return t.toLowerCase().replace(/[\s·:：\-—_（）()【】\[\]]+/g, '');
}

export default function SearchPage({
  initialQuery,
  runtime,
  settings,
  onPlay,
  onOpenSettings,
}: SearchPageProps) {
  const [input, setInput] = useState(initialQuery);
  const [activeQuery, setActiveQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [completedSources, setCompletedSources] = useState(0);
  const [totalSources, setTotalSources] = useState(0);
  const [errorCount, setErrorCount] = useState(0);
  const [searchError, setSearchError] = useState('');
  const [rawResults, setRawResults] = useState<SearchResultItem[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<'sources' | 'year' | 'latency'>('sources');
  const [exactOnly, setExactOnly] = useState(false);
  const activeSearchIdRef = useRef(0);

  useEffect(() => {
    api.listSearchHistory().then(setHistory).catch(() => {});
    return () => {
      activeSearchIdRef.current += 1;
      api.cancelSearch().catch(() => {});
    };
  }, []);

  const executeSearch = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    const localSearchId = ++activeSearchIdRef.current;
    setInput(trimmed);
    setActiveQuery(trimmed);
    setRawResults([]);
    setCompletedSources(0);
    setTotalSources(0);
    setErrorCount(0);
    setSearchError('');
    setSearching(true);
    try {
      await api.startSearch(trimmed, (ev) => {
        if (localSearchId !== activeSearchIdRef.current) return;
        if (ev.type === 'start') {
          setTotalSources(ev.totalSources);
          setCompletedSources(0);
          setErrorCount(0);
          setSearching(true);
        } else if (ev.type === 'source_result') {
          setCompletedSources(ev.completedSources);
          setTotalSources(ev.totalSources);
          if (ev.results.length > 0) {
            setRawResults((prev) => [...prev, ...ev.results]);
          }
        } else if (ev.type === 'source_error') {
          setCompletedSources(ev.completedSources);
          setTotalSources(ev.totalSources);
          setErrorCount((c) => c + 1);
        } else if (ev.type === 'complete') {
          setCompletedSources(ev.completedSources);
          setTotalSources(ev.totalSources);
          setSearching(false);
        }
      });
      api.listSearchHistory().then(setHistory).catch(() => {});
    } catch (err) {
      if (localSearchId === activeSearchIdRef.current) {
        setSearchError(err instanceof Error ? err.message : String(err));
        setSearching(false);
      }
    }
  };

  useEffect(() => {
    if (initialQuery && initialQuery !== activeQuery) {
      executeSearch(initialQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery]);

  const handleStop = async () => {
    activeSearchIdRef.current += 1;
    setSearching(false);
    await api.cancelSearch();
  };

  const aggregated = useMemo(() => {
    const map = new Map<string, AggregatedVideo>();
    const qNorm = normalizeTitle(activeQuery);
    for (const item of rawResults) {
      const titleNorm = normalizeTitle(item.title);
      if (exactOnly && qNorm && !titleNorm.includes(qNorm) && !qNorm.includes(titleNorm)) {
        continue;
      }
      const groupKey = `${titleNorm}::${item.year || ''}`;
      const existing = map.get(groupKey);
      if (existing) {
        if (!existing.sources.some((s) => s.source === item.source && s.id === item.id)) {
          existing.sources.push(item);
        }
        if (!existing.poster && item.poster) existing.poster = item.poster;
        if (!existing.desc && item.desc) existing.desc = item.desc;
      } else {
        map.set(groupKey, {
          groupKey,
          title: item.title,
          poster: item.poster,
          year: item.year,
          typeName: item.typeName,
          desc: item.desc,
          sources: [item],
        });
      }
    }

    const list = Array.from(map.values());
    list.forEach((g) => g.sources.sort((a, b) => a.latencyMs - b.latencyMs));

    list.sort((a, b) => {
      if (sortBy === 'sources') {
        const aExact = qNorm && normalizeTitle(a.title) === qNorm ? 1 : 0;
        const bExact = qNorm && normalizeTitle(b.title) === qNorm ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        return b.sources.length - a.sources.length;
      }
      if (sortBy === 'year') {
        return (Number(b.year) || 0) - (Number(a.year) || 0);
      }
      return (a.sources[0]?.latencyMs || 99999) - (b.sources[0]?.latencyMs || 99999);
    });
    return list;
  }, [rawResults, sortBy, exactOnly, activeQuery]);

  const pct = totalSources > 0 ? Math.round((completedSources / totalSources) * 100) : 0;

  return (
    <div className="h-full overflow-y-auto px-7 py-6 space-y-5">
      {/* Search Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          executeSearch(input);
        }}
        className="flex gap-2.5"
      >
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入影片关键词，并发流式聚合所有启用源..."
            className="w-full h-11 pl-10 pr-4 rounded-xl bg-surface-900 border border-white/15 focus:border-cyan-400/60 focus:outline-none text-sm text-white placeholder:text-slate-500"
          />
        </div>
        {searching ? (
          <button
            type="button"
            onClick={handleStop}
            className="h-11 px-5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/35 text-rose-200 text-sm font-medium flex items-center gap-1.5 transition shrink-0"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            停止
          </button>
        ) : (
          <button
            type="submit"
            className="h-11 px-6 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-500 hover:from-cyan-400 hover:to-blue-400 text-slate-950 font-semibold text-sm transition shrink-0"
          >
            搜索
          </button>
        )}
      </form>

      {/* Search History */}
      {history.length > 0 && !activeQuery && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" />
              搜索历史
            </span>
            <button
              onClick={async () => {
                await api.clearSearchHistory();
                setHistory([]);
              }}
              className="hover:text-rose-300 flex items-center gap-1 transition"
            >
              <Trash2 className="w-3 h-3" />
              清空
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {history.map((kw) => (
              <button
                key={kw}
                onClick={() => executeSearch(kw)}
                className="px-3 py-1.5 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 transition"
              >
                {kw}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Status + Filter Bar */}
      {activeQuery && (
        <div className="glass-panel rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-slate-300">
            {searching ? (
              <Loader2 className="w-4 h-4 text-cyan-300 animate-spin" />
            ) : (
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
            )}
            <span>
              {searching ? '正在搜索' : '已完成'}{' '}
              <b className="text-white">{activeQuery}</b> · {completedSources}/{totalSources} 源（{pct}%） ·{' '}
              聚合 <b className="text-cyan-300">{aggregated.length}</b> 部影片（{rawResults.length} 条记录
              {errorCount > 0 ? `，${errorCount} 源超时/失败` : ''}）
            </span>
            {settings?.adultFilterEnabled && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[11px]">
                <ShieldCheck className="w-3 h-3" />
                已过滤成人源
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={exactOnly}
                onChange={(e) => setExactOnly(e.target.checked)}
                className="accent-cyan-400"
              />
              仅看相关标题
            </label>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'sources' | 'year' | 'latency')}
              className="px-2.5 py-1 rounded-lg bg-surface-800 border border-white/15 text-slate-200 focus:outline-none"
            >
              <option value="sources">按源数量排序</option>
              <option value="year">按年份排序</option>
              <option value="latency">按延迟排序</option>
            </select>
          </div>
        </div>
      )}

      {/* Streaming progress bar */}
      {searching && totalSources > 0 && (
        <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-cyan-400 to-indigo-400 transition-all duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {/* Error notice */}
      {searchError && (
        <div className="rounded-xl p-3.5 bg-rose-500/15 border border-rose-400/30 text-xs text-rose-200">
          搜索启动失败：{searchError}
        </div>
      )}

      {/* Empty state */}
      {!searching && activeQuery && aggregated.length === 0 && (
        <div className="glass-panel rounded-2xl p-10 text-center space-y-3">
          <div className="text-slate-200 font-medium">没有找到相关影片</div>
          <div className="text-xs text-slate-400">
            {totalSources === 0
              ? '目前没有可用的视频源，请先前往「设置与源」导入订阅源。'
              : '可以尝试更换更简短的关键词，或检查视频源健康状态。'}
          </div>
          {totalSources === 0 && (
            <button
              onClick={onOpenSettings}
              className="px-4 py-2 rounded-xl bg-cyan-500 text-slate-950 text-xs font-semibold"
            >
              前往配置源
            </button>
          )}
        </div>
      )}

      {/* Aggregated Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4 pb-8">
        {aggregated.map((group) => (
          <PosterCard
            key={group.groupKey}
            title={group.title}
            poster={group.poster}
            year={group.year}
            badge={group.sources.length > 1 ? `${group.sources.length}源` : undefined}
            subtitle={
              group.sources[0]
                ? `${group.sources[0].sourceName} · ${group.sources[0].episodes.length}集`
                : undefined
            }
            runtime={runtime}
            onClick={() => onPlay(group, group.sources[0])}
          />
        ))}
      </div>
    </div>
  );
}
