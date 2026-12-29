import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Heart,
  Radio,
  Server,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import VideoPlayer from '@/components/VideoPlayer';
import { api, buildProxyM3u8Url, formatSeconds } from '@/lib/api';
import type {
  AggregatedVideo,
  RuntimeInfo,
  SearchResultItem,
  Settings,
} from '@/types';

interface PlayPageProps {
  group: AggregatedVideo;
  initialSource: SearchResultItem;
  initialEpisodeIndex?: number;
  initialTime?: number;
  runtime: RuntimeInfo | null;
  settings: Settings | null;
  onBack: () => void;
}

export default function PlayPage({
  group,
  initialSource,
  initialEpisodeIndex = 0,
  initialTime = 0,
  runtime,
  settings,
  onBack,
}: PlayPageProps) {
  const [activeSource, setActiveSource] = useState<SearchResultItem>(initialSource);
  const [epIndex, setEpIndex] = useState(
    Math.min(initialEpisodeIndex, Math.max(0, initialSource.episodes.length - 1))
  );
  const [resumeTime, setResumeTime] = useState(initialTime);
  const [useLocalRelay, setUseLocalRelay] = useState(settings?.useLocalRelay ?? true);
  const [isFavorite, setIsFavorite] = useState(false);
  const [introSec, setIntroSec] = useState(0);
  const [outroSec, setOutroSec] = useState(0);
  const [playerError, setPlayerError] = useState('');
  const [lastTime, setLastTime] = useState(initialTime);
  const [lastDuration, setLastDuration] = useState(0);

  useEffect(() => {
    api.listFavorites().then((list) => {
      setIsFavorite(
        list.some(
          (f) => f.source === activeSource.source && f.videoId === activeSource.id
        )
      );
    });
    api.getSkipConfig(activeSource.source, activeSource.id).then((cfg) => {
      setIntroSec(cfg?.introSec || 0);
      setOutroSec(cfg?.outroSec || 0);
    });
  }, [activeSource.source, activeSource.id]);

  const rawEpUrl = activeSource.episodes[epIndex] || '';
  const playUrl = useMemo(
    () => buildProxyM3u8Url(rawEpUrl, runtime, useLocalRelay),
    [rawEpUrl, runtime, useLocalRelay]
  );

  const handleProgress = useCallback(
    (ct: number, dur: number) => {
      setLastTime(ct);
      setLastDuration(dur);
      api
        .savePlayRecord({
          source: activeSource.source,
          videoId: activeSource.id,
          title: activeSource.title,
          sourceName: activeSource.sourceName,
          cover: activeSource.poster || group.poster,
          epIndex,
          totalEpisodes: activeSource.episodes.length,
          playTime: ct,
          totalTime: dur,
          year: activeSource.year || group.year,
          saveTime: Date.now(),
          searchTitle: group.title,
        })
        .catch(() => {});
    },
    [activeSource, epIndex, group.poster, group.title, group.year]
  );

  const handleSelectEpisode = (idx: number, startSec = 0) => {
    setPlayerError('');
    setEpIndex(idx);
    setResumeTime(startSec);
  };

  const handleEnded = useCallback(() => {
    if (epIndex + 1 < activeSource.episodes.length) {
      handleSelectEpisode(epIndex + 1, 0);
    }
  }, [epIndex, activeSource.episodes.length]);

  const handleSwitchSource = (next: SearchResultItem) => {
    setPlayerError('');
    const nextIdx = Math.min(epIndex, Math.max(0, next.episodes.length - 1));
    setActiveSource(next);
    setEpIndex(nextIdx);
    setResumeTime(lastTime > 5 ? lastTime : 0);
  };

  const toggleFavorite = async () => {
    if (isFavorite) {
      await api.deleteFavorite(activeSource.source, activeSource.id);
      setIsFavorite(false);
    } else {
      await api.saveFavorite({
        source: activeSource.source,
        videoId: activeSource.id,
        title: activeSource.title,
        sourceName: activeSource.sourceName,
        cover: activeSource.poster || group.poster,
        year: activeSource.year || group.year,
        totalEpisodes: activeSource.episodes.length,
        saveTime: Date.now(),
        searchTitle: group.title,
      });
      setIsFavorite(true);
    }
  };

  const saveSkip = async (intro: number, outro: number) => {
    setIntroSec(intro);
    setOutroSec(outro);
    await api.saveSkipConfig({
      source: activeSource.source,
      videoId: activeSource.id,
      introSec: intro,
      outroSec: outro,
    });
  };

  const currentEpTitle =
    activeSource.episodesTitles[epIndex] || `第${epIndex + 1}集`;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Top Bar */}
      <div className="px-6 py-3 border-b border-white/10 flex items-center justify-between gap-4 shrink-0 bg-surface-900/60">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBack}
            className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center text-slate-300 hover:text-white transition shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-white truncate">
              {activeSource.title}
              <span className="ml-2 text-cyan-300 font-normal">
                {currentEpTitle}
              </span>
            </h1>
            <div className="text-[11px] text-slate-400 truncate">
              当前源：{activeSource.sourceName}
              {activeSource.latencyMs > 0 ? ` · ${activeSource.latencyMs}ms` : ''}
              {activeSource.year ? ` · ${activeSource.year}` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setUseLocalRelay((v) => !v)}
            title="本地中转用于解决跨域与防盗链问题"
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition ${
              useLocalRelay
                ? 'bg-cyan-500/15 text-cyan-300 border-cyan-400/30'
                : 'bg-white/5 text-slate-300 border-white/15 hover:bg-white/10'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            {useLocalRelay ? '本地中转' : '直连播放'}
          </button>
          <button
            onClick={toggleFavorite}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition ${
              isFavorite
                ? 'bg-rose-500/20 text-rose-300 border-rose-400/35'
                : 'bg-white/5 text-slate-300 border-white/15 hover:bg-white/10'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
            {isFavorite ? '已收藏' : '收藏'}
          </button>
        </div>
      </div>

      {/* Main Theater Area */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden p-5 gap-5">
        {/* Left Player */}
        <div className="flex-1 flex flex-col min-w-0 min-h-[320px] gap-3">
          <div className="flex-1 min-h-0 relative">
            <VideoPlayer
              key={`${activeSource.source}-${activeSource.id}-${epIndex}-${useLocalRelay}`}
              url={playUrl}
              initialTime={resumeTime}
              introSec={introSec}
              outroSec={outroSec}
              onProgress={handleProgress}
              onEnded={handleEnded}
              onError={(msg) => setPlayerError(msg)}
            />
          </div>

          {playerError && (
            <div className="rounded-xl px-3.5 py-2 bg-rose-500/15 border border-rose-400/30 text-xs text-rose-200 flex items-center justify-between gap-2">
              <span className="truncate">{playerError}</span>
              <button
                onClick={() => setUseLocalRelay((v) => !v)}
                className="text-cyan-300 hover:text-cyan-200 font-medium shrink-0"
              >
                切换为{useLocalRelay ? '直连模式' : '本地中转'}重试
              </button>
            </div>
          )}

          {/* Playback Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <button
                disabled={epIndex <= 0}
                onClick={() => handleSelectEpisode(epIndex - 1, 0)}
                className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-35 border border-white/10 text-slate-200 flex items-center gap-1 transition"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                上一集
              </button>
              <button
                disabled={epIndex + 1 >= activeSource.episodes.length}
                onClick={() => handleSelectEpisode(epIndex + 1, 0)}
                className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-35 border border-white/10 text-slate-200 flex items-center gap-1 transition"
              >
                下一集
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-slate-300">
              <FastForward className="w-3.5 h-3.5 text-cyan-300" />
              <span>片头跳过</span>
              <input
                type="number"
                min={0}
                max={600}
                value={Math.round(introSec)}
                onChange={(e) => saveSkip(Math.max(0, Number(e.target.value) || 0), outroSec)}
                className="w-14 px-2 py-1 rounded bg-surface-800 border border-white/15 text-center text-white"
              />
              <span>秒</span>
              <span className="ml-2">片尾跳过</span>
              <input
                type="number"
                min={0}
                max={600}
                value={Math.round(outroSec)}
                onChange={(e) => saveSkip(introSec, Math.max(0, Number(e.target.value) || 0))}
                className="w-14 px-2 py-1 rounded bg-surface-800 border border-white/15 text-center text-white"
              />
              <span>秒</span>
              {lastDuration > 0 && (
                <button
                  onClick={() => saveSkip(Math.round(lastTime), outroSec)}
                  className="px-2 py-1 rounded bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 transition"
                >
                  设为当前({formatSeconds(lastTime)})
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Panel: Episodes + Source Switcher */}
        <aside className="w-full lg:w-[330px] shrink-0 glass-panel rounded-2xl p-4 flex flex-col gap-4 overflow-hidden">
          {/* Source Switcher */}
          <div>
            <h2 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5 mb-2">
              <Server className="w-3.5 h-3.5 text-cyan-300" />
              线路切换（{group.sources.length} 个源）
            </h2>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
              {group.sources.map((src) => {
                const selected =
                  src.source === activeSource.source && src.id === activeSource.id;
                return (
                  <button
                    key={`${src.source}+${src.id}`}
                    onClick={() => handleSwitchSource(src)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${
                      selected
                        ? 'bg-cyan-500/25 text-cyan-200 border-cyan-400/45'
                        : 'bg-white/5 text-slate-300 border-white/10 hover:bg-white/10'
                    }`}
                  >
                    {src.sourceName}
                    {src.latencyMs > 0 ? ` ${src.latencyMs}ms` : ''}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Episodes Grid */}
          <div className="flex-1 flex flex-col min-h-0">
            <h2 className="text-xs font-semibold text-slate-300 mb-2">
              选集（共 {activeSource.episodes.length} 集）
            </h2>
            <div className="flex-1 overflow-y-auto grid grid-cols-3 gap-2 pr-1 content-start">
              {activeSource.episodes.map((_, idx) => {
                const title = activeSource.episodesTitles[idx] || `第${idx + 1}集`;
                const active = idx === epIndex;
                return (
                  <button
                    key={idx}
                    onClick={() => handleSelectEpisode(idx, 0)}
                    className={`px-2 py-2 rounded-lg text-xs font-medium truncate border transition ${
                      active
                        ? 'bg-gradient-to-r from-cyan-500 to-blue-500 text-slate-950 border-transparent font-semibold'
                        : 'bg-white/5 text-slate-200 border-white/10 hover:bg-white/10 hover:border-cyan-400/30'
                    }`}
                  >
                    {title}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Brief Description */}
          {(activeSource.desc || group.desc) && (
            <div className="pt-2 border-t border-white/10">
              <div className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed">
                {activeSource.desc || group.desc}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
