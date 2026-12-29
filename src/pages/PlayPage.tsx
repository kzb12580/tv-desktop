import {
  ArrowLeft,
  ArrowUpDown,
  Camera,
  ChevronLeft,
  ChevronRight,
  FastForward,
  FlipHorizontal2,
  Gauge,
  Heart,
  Info,
  Keyboard,
  PanelRightClose,
  PanelRightOpen,
  PictureInPicture2,
  Radio,
  RotateCw,
  Server,
  SlidersHorizontal,
  Subtitles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import VideoPlayer, {
  type PlayerStats,
  type QualityOption,
  type VideoPlayerHandle,
} from '@/components/VideoPlayer';
import { api, buildProxyM3u8Url, formatSeconds } from '@/lib/api';
import {
  PLAYBACK_RATES,
  loadPlayerPrefs,
  savePlayerPrefs,
} from '@/lib/playerPrefs';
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
  accentColor?: string;
  onBack: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ['Space', '播放 / 暂停'],
  ['← / →', '快退 / 快进 5 秒'],
  ['Shift + ← / →', '快退 / 快进 30 秒'],
  ['↑ / ↓', '调节音量 ±5%'],
  ['[ / ]', '降低 / 提高倍速'],
  ['R', '重置为 1.0x 倍速'],
  ['B / N', '上一集 / 下一集'],
  ['M', '静音切换'],
  ['F', '进入 / 退出全屏'],
  ['P', '画中画'],
  ['S', '截图保存'],
  ['T', '剧场模式（收起/展开选集）'],
  ['?', '显示 / 隐藏快捷键提示'],
];

export default function PlayPage({
  group,
  initialSource,
  initialEpisodeIndex = 0,
  initialTime = 0,
  runtime,
  settings,
  accentColor = '#38bdf8',
  onBack,
}: PlayPageProps) {
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const subInputRef = useRef<HTMLInputElement | null>(null);

  const initPrefs = useMemo(() => loadPlayerPrefs(), []);
  const [activeSource, setActiveSource] = useState<SearchResultItem>(initialSource);
  const [epIndex, setEpIndex] = useState(
    Math.min(initialEpisodeIndex, Math.max(0, initialSource.episodes.length - 1))
  );
  const [resumeTime, setResumeTime] = useState(initialTime);
  const [useLocalRelay, setUseLocalRelay] = useState(settings?.useLocalRelay ?? true);
  const [reloadSeed, setReloadSeed] = useState(0);

  const [isFavorite, setIsFavorite] = useState(false);
  const [introSec, setIntroSec] = useState(0);
  const [outroSec, setOutroSec] = useState(0);
  const [autoNext, setAutoNext] = useState(initPrefs.autoNext);
  const [autoSkipIntro, setAutoSkipIntro] = useState(initPrefs.autoSkipIntro);

  const [playbackRate, setPlaybackRate] = useState(initPrefs.playbackRate);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [currentQuality, setCurrentQuality] = useState(-1);
  const [stats, setStats] = useState<PlayerStats | null>(null);
  const [subtitleName, setSubtitleName] = useState('');
  const [sourceResMap, setSourceResMap] = useState<Record<string, string>>({});

  const [playerError, setPlayerError] = useState('');
  const [lastTime, setLastTime] = useState(initialTime);
  const [lastDuration, setLastDuration] = useState(0);
  const [skipPrompt, setSkipPrompt] = useState<{ show: boolean; sec: number }>({
    show: false,
    sec: 0,
  });

  const [theaterMode, setTheaterMode] = useState(false);
  const [reverseEps, setReverseEps] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showSkipPopover, setShowSkipPopover] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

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

  // Background probe real resolution (540P / 720P / 1080P / 4K) for every switchable source
  useEffect(() => {
    let active = true;
    const items = group.sources
      .map((src) => ({
        id: `${src.source}+${src.id}`,
        url: src.episodes[0] || '',
      }))
      .filter((it) => it.url.toLowerCase().includes('.m3u8'));
    if (items.length === 0) return;
    api
      .probeSourceResolutions(items)
      .then((res) => {
        if (!active) return;
        setSourceResMap((prev) => {
          const next = { ...prev };
          for (const r of res) {
            if (r.label) next[r.id] = r.label;
          }
          return next;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [group.sources]);

  // Authoritative update from active video decoder when playback metadata arrives
  useEffect(() => {
    if (!stats?.levelLabel) return;
    const key = `${activeSource.source}+${activeSource.id}`;
    setSourceResMap((prev) =>
      prev[key] === stats.levelLabel ? prev : { ...prev, [key]: stats.levelLabel }
    );
  }, [stats?.levelLabel, activeSource.source, activeSource.id]);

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

  const handleSelectEpisode = useCallback((idx: number, startSec = 0) => {
    setPlayerError('');
    setQualities([]);
    setCurrentQuality(-1);
    setSubtitleName('');
    setSkipPrompt({ show: false, sec: 0 });
    setEpIndex(idx);
    setResumeTime(startSec);
  }, []);

  const handleEnded = useCallback(() => {
    if (autoNext && epIndex + 1 < activeSource.episodes.length) {
      handleSelectEpisode(epIndex + 1, 0);
    }
  }, [autoNext, epIndex, activeSource.episodes.length, handleSelectEpisode]);

  const handleSwitchSource = useCallback(
    (next: SearchResultItem) => {
      setPlayerError('');
      setQualities([]);
      setCurrentQuality(-1);
      setSubtitleName('');
      const nextIdx = Math.min(epIndex, Math.max(0, next.episodes.length - 1));
      setActiveSource(next);
      setEpIndex(nextIdx);
      setResumeTime(lastTime > 5 ? lastTime : 0);
    },
    [epIndex, lastTime]
  );

  const nextAlternativeSource = useMemo(() => {
    const idx = group.sources.findIndex(
      (s) => s.source === activeSource.source && s.id === activeSource.id
    );
    if (group.sources.length <= 1) return null;
    return group.sources[(idx + 1) % group.sources.length] || null;
  }, [group.sources, activeSource.source, activeSource.id]);

  // Global cinema keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault();
        playerRef.current?.seekBy(30);
      } else if (e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        playerRef.current?.seekBy(-30);
      } else if (e.key === '[') {
        e.preventDefault();
        const curIdx = PLAYBACK_RATES.findIndex((r) => r >= playbackRate);
        const prevIdx = Math.max(0, (curIdx === -1 ? PLAYBACK_RATES.length - 1 : curIdx) - 1);
        playerRef.current?.setPlaybackRate(PLAYBACK_RATES[prevIdx]);
      } else if (e.key === ']') {
        e.preventDefault();
        const curIdx = PLAYBACK_RATES.findIndex((r) => r >= playbackRate);
        const nextIdx = Math.min(
          PLAYBACK_RATES.length - 1,
          (curIdx === -1 ? 0 : curIdx) + 1
        );
        playerRef.current?.setPlaybackRate(PLAYBACK_RATES[nextIdx]);
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        playerRef.current?.setPlaybackRate(1);
      } else if ((e.key === 'n' || e.key === 'N') && epIndex + 1 < activeSource.episodes.length) {
        e.preventDefault();
        handleSelectEpisode(epIndex + 1, 0);
      } else if ((e.key === 'b' || e.key === 'B') && epIndex > 0) {
        e.preventDefault();
        handleSelectEpisode(epIndex - 1, 0);
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        playerRef.current?.togglePip();
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        playerRef.current?.takeScreenshot();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        playerRef.current?.toggleMute();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        playerRef.current?.toggleFullscreen();
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        setTheaterMode((v) => !v);
      } else if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      } else if (e.key === 'Escape') {
        setShowShortcuts(false);
        setShowSkipPopover(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playbackRate, epIndex, activeSource.episodes.length, handleSelectEpisode]);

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

  const handleSubtitlePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await playerRef.current?.loadSubtitleFile(file);
      setSubtitleName(file.name);
    } catch {
      setPlayerError('字幕文件读取失败，请确认为 UTF-8 编码的 .srt 或 .vtt 文件');
    } finally {
      e.target.value = '';
    }
  };

  const currentEpTitle =
    activeSource.episodesTitles[epIndex] || `第${epIndex + 1}集`;

  const episodeIndices = useMemo(() => {
    const arr = activeSource.episodes.map((_, i) => i);
    return reverseEps ? arr.reverse() : arr;
  }, [activeSource.episodes, reverseEps]);

  const resolutionDisplay = stats?.levelLabel || (stats?.height ? `${stats.height}P` : '');

  return (
    <div className="h-full flex flex-col overflow-hidden p-3.5 gap-3">
      {/* Top Floating Glass Header */}
      <header className="glass-panel rounded-2xl px-4 py-2.5 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBack}
            title="返回"
            className="w-8 h-8 rounded-xl glass-control flex items-center justify-center shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-white truncate flex items-center gap-2">
              <span className="truncate">{activeSource.title}</span>
              <span className="accent-text font-medium shrink-0">{currentEpTitle}</span>
              {resolutionDisplay && (
                <span className="text-[11px] font-medium text-slate-300 num-tabular shrink-0">
                  {resolutionDisplay}
                </span>
              )}
            </h1>
            <div className="text-[11px] text-slate-400 truncate num-tabular">
              {activeSource.sourceName}
              {activeSource.latencyMs > 0 ? ` · ${activeSource.latencyMs}ms` : ''}
              {activeSource.year ? ` · ${activeSource.year}` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setUseLocalRelay((v) => !v)}
            title="切换本地中转与直连播放"
            className={`h-8 px-3 rounded-xl text-xs font-medium flex items-center gap-1.5 ${
              useLocalRelay ? 'glass-control glass-control-active' : 'glass-control'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{useLocalRelay ? '本地中转' : '直连'}</span>
          </button>
          <button
            onClick={() => setShowStats((v) => !v)}
            title="流媒体信息"
            className={`w-8 h-8 rounded-xl flex items-center justify-center ${
              showStats ? 'glass-control glass-control-active' : 'glass-control'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setShowShortcuts((v) => !v)}
            title="快捷键说明 (?)"
            className={`w-8 h-8 rounded-xl flex items-center justify-center ${
              showShortcuts ? 'glass-control glass-control-active' : 'glass-control'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setTheaterMode((v) => !v)}
            title="剧场模式 (T)"
            className={`w-8 h-8 rounded-xl flex items-center justify-center ${
              theaterMode ? 'glass-control glass-control-active' : 'glass-control'
            }`}
          >
            {theaterMode ? (
              <PanelRightOpen className="w-3.5 h-3.5" />
            ) : (
              <PanelRightClose className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            onClick={toggleFavorite}
            className={`h-8 px-3 rounded-xl text-xs font-medium flex items-center gap-1.5 ${
              isFavorite
                ? 'bg-rose-500/20 text-rose-200 border border-rose-400/35'
                : 'glass-control'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
            <span className="hidden sm:inline">{isFavorite ? '已收藏' : '收藏'}</span>
          </button>
        </div>
      </header>

      {/* Main Theater Area */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden gap-3 min-h-0">
        {/* Left Video Stage */}
        <div className="flex-1 flex flex-col min-w-0 min-h-[300px] gap-2.5">
          <div className="flex-1 min-h-0 relative">
            <VideoPlayer
              ref={playerRef}
              key={`${activeSource.source}-${activeSource.id}-${epIndex}-${useLocalRelay}-${reloadSeed}`}
              url={playUrl}
              initialTime={resumeTime}
              introSec={introSec}
              outroSec={outroSec}
              autoSkipIntro={autoSkipIntro}
              accentColor={accentColor}
              onProgress={handleProgress}
              onEnded={handleEnded}
              onError={(msg) => setPlayerError(msg)}
              onQualitiesChange={(opts, idx) => {
                setQualities(opts);
                setCurrentQuality(idx);
              }}
              onStatsChange={setStats}
              onRateChange={setPlaybackRate}
              onSkipIntroPrompt={(show, sec) => setSkipPrompt({ show, sec })}
            />

            {/* Floating Stream Info Overlay */}
            {showStats && stats && (
              <div className="absolute top-3 left-3 z-20 glass-panel rounded-xl px-3.5 py-2.5 text-[11px] text-slate-200 space-y-1 num-tabular pointer-events-none">
                <div>分辨率：{stats.width > 0 ? `${stats.width}×${stats.height}` : '检测中'}</div>
                <div>当前画质：{resolutionDisplay || '自动'}</div>
                <div>已缓冲：{stats.bufferSec.toFixed(1)} 秒</div>
                <div>倍速：{stats.playbackRate}x</div>
                <div>传输：{stats.codecHint} · {useLocalRelay ? '本地中转' : '直连'}</div>
              </div>
            )}

            {/* Floating Skip Intro Prompt */}
            {skipPrompt.show && (
              <button
                onClick={() => {
                  const cur = playerRef.current?.getCurrentTime() || 0;
                  playerRef.current?.seekBy(Math.max(1, skipPrompt.sec - cur));
                  setSkipPrompt({ show: false, sec: 0 });
                }}
                className="absolute bottom-16 right-4 z-20 px-3.5 py-2 rounded-xl accent-btn text-xs flex items-center gap-1.5"
              >
                <FastForward className="w-3.5 h-3.5" />
                跳过片头 ({Math.round(skipPrompt.sec)}s)
              </button>
            )}
          </div>

          {/* Error Recovery Banner */}
          {playerError && (
            <div className="rounded-xl px-4 py-2.5 bg-rose-950/75 backdrop-blur-md border border-rose-400/35 text-xs text-rose-200 flex flex-wrap items-center justify-between gap-2">
              <span className="break-words">{playerError}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => {
                    setPlayerError('');
                    setReloadSeed((s) => s + 1);
                  }}
                  className="px-2.5 py-1 rounded-lg glass-control flex items-center gap-1"
                >
                  <RotateCw className="w-3 h-3" />
                  重试
                </button>
                <button
                  onClick={() => {
                    setPlayerError('');
                    setUseLocalRelay((v) => !v);
                  }}
                  className="px-2.5 py-1 rounded-lg glass-control glass-control-active"
                >
                  切换为{useLocalRelay ? '直连' : '中转'}
                </button>
                {nextAlternativeSource && (
                  <button
                    onClick={() => handleSwitchSource(nextAlternativeSource)}
                    className="px-2.5 py-1 rounded-lg accent-btn"
                  >
                    换源：{nextAlternativeSource.sourceName}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Unified Glass Playback Control Dock */}
          <div className="glass-panel rounded-2xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-3 text-xs relative">
            {/* Episode Nav + Auto Next */}
            <div className="flex items-center gap-2">
              <button
                disabled={epIndex <= 0}
                onClick={() => handleSelectEpisode(epIndex - 1, 0)}
                className="h-8 px-2.5 rounded-lg glass-control disabled:opacity-35 flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                上一集
              </button>
              <button
                disabled={epIndex + 1 >= activeSource.episodes.length}
                onClick={() => handleSelectEpisode(epIndex + 1, 0)}
                className="h-8 px-2.5 rounded-lg glass-control disabled:opacity-35 flex items-center gap-1"
              >
                下一集
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <label className="hidden sm:flex items-center gap-1.5 text-slate-300 cursor-pointer ml-1">
                <input
                  type="checkbox"
                  checked={autoNext}
                  onChange={(e) => {
                    setAutoNext(e.target.checked);
                    savePlayerPrefs({ autoNext: e.target.checked });
                  }}
                  className="accent-[var(--accent)]"
                />
                自动连播
              </label>
            </div>

            {/* Quick Speed & Quality */}
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 glass-control rounded-lg px-2 h-8">
                <Gauge className="w-3.5 h-3.5 accent-text shrink-0" />
                <select
                  aria-label="播放倍速"
                  value={playbackRate}
                  onChange={(e) => playerRef.current?.setPlaybackRate(Number(e.target.value))}
                  className="bg-transparent text-xs text-slate-100 focus:outline-none num-tabular cursor-pointer"
                >
                  {PLAYBACK_RATES.map((r) => (
                    <option key={r} value={r}>
                      {r === 1 ? '1.0x 正常' : `${r}x 倍速`}
                    </option>
                  ))}
                </select>
              </div>

              {qualities.length > 2 ? (
                <div className="flex items-center gap-1.5 glass-control rounded-lg px-2 h-8">
                  <SlidersHorizontal className="w-3.5 h-3.5 accent-text shrink-0" />
                  <select
                    aria-label="清晰度"
                    value={currentQuality}
                    onChange={(e) => playerRef.current?.setQuality(Number(e.target.value))}
                    className="bg-transparent text-xs text-slate-100 focus:outline-none num-tabular cursor-pointer"
                  >
                    {qualities.map((q) => (
                      <option key={q.index} value={q.index}>
                        {q.index === -1
                          ? `自动${resolutionDisplay ? ` (${resolutionDisplay})` : ''}`
                          : q.bitrate > 0
                          ? `${q.label} · ${(q.bitrate / 1_000_000).toFixed(1)}M`
                          : q.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : resolutionDisplay ? (
                <div
                  title="当前视频源仅提供单一画质"
                  className="h-8 px-2.5 rounded-lg bg-white/[0.03] border border-white/10 text-slate-300 flex items-center gap-1 num-tabular"
                >
                  {resolutionDisplay} · 单画质
                </div>
              ) : null}
            </div>

            {/* Extra Tools: Subtitle, Flip, Screenshot, PiP, Skip Config */}
            <div className="flex items-center gap-1.5">
              <input
                ref={subInputRef}
                type="file"
                accept=".srt,.vtt"
                onChange={handleSubtitlePicked}
                className="hidden"
              />
              <button
                onClick={() => {
                  if (subtitleName) {
                    playerRef.current?.clearSubtitle();
                    setSubtitleName('');
                  } else {
                    subInputRef.current?.click();
                  }
                }}
                title={subtitleName ? `点击关闭字幕 (${subtitleName})` : '加载本地字幕 (.srt/.vtt)'}
                className={`h-8 px-2.5 rounded-lg flex items-center gap-1 ${
                  subtitleName ? 'glass-control glass-control-active' : 'glass-control'
                }`}
              >
                <Subtitles className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{subtitleName ? '关闭字幕' : '字幕'}</span>
              </button>
              <button
                onClick={() => playerRef.current?.toggleFlip()}
                title="水平镜像"
                className="w-8 h-8 rounded-lg glass-control flex items-center justify-center"
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => playerRef.current?.takeScreenshot()}
                title="截图 (S)"
                className="w-8 h-8 rounded-lg glass-control flex items-center justify-center"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => playerRef.current?.togglePip()}
                title="画中画 (P)"
                className="w-8 h-8 rounded-lg glass-control flex items-center justify-center"
              >
                <PictureInPicture2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setShowSkipPopover((v) => !v)}
                title="片头片尾跳过设置"
                className={`h-8 px-2.5 rounded-lg flex items-center gap-1 num-tabular ${
                  showSkipPopover || introSec > 0 || outroSec > 0
                    ? 'glass-control glass-control-active'
                    : 'glass-control'
                }`}
              >
                <FastForward className="w-3.5 h-3.5" />
                <span>
                  {introSec > 0 || outroSec > 0
                    ? `${Math.round(introSec)}/${Math.round(outroSec)}s`
                    : '跳过片头尾'}
                </span>
              </button>
            </div>

            {/* Popover for Intro/Outro Skip */}
            {showSkipPopover && (
              <div className="absolute bottom-14 right-2 z-30 w-72 glass-sidebar rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">片头片尾跳过设置</span>
                  <button
                    onClick={() => setShowSkipPopover(false)}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-400">跳过片头（秒）</span>
                    <input
                      type="number"
                      min={0}
                      max={600}
                      value={Math.round(introSec)}
                      onChange={(e) => saveSkip(Math.max(0, Number(e.target.value) || 0), outroSec)}
                      className="w-full h-8 px-2.5 rounded-lg glass-input text-center num-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">跳过片尾（秒）</span>
                    <input
                      type="number"
                      min={0}
                      max={600}
                      value={Math.round(outroSec)}
                      onChange={(e) => saveSkip(introSec, Math.max(0, Number(e.target.value) || 0))}
                      className="w-full h-8 px-2.5 rounded-lg glass-input text-center num-tabular"
                    />
                  </label>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    onClick={() => saveSkip(Math.round(playerRef.current?.getCurrentTime() || lastTime), outroSec)}
                    className="flex-1 h-7 rounded-lg glass-control"
                  >
                    当前作片头 ({formatSeconds(lastTime)})
                  </button>
                  <button
                    onClick={() => {
                      const dur = playerRef.current?.getDuration() || lastDuration;
                      const cur = playerRef.current?.getCurrentTime() || lastTime;
                      if (dur > cur) saveSkip(introSec, Math.round(dur - cur));
                    }}
                    className="flex-1 h-7 rounded-lg glass-control"
                  >
                    剩余作片尾
                  </button>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-white/10 text-[11px]">
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoSkipIntro}
                      onChange={(e) => {
                        setAutoSkipIntro(e.target.checked);
                        savePlayerPrefs({ autoSkipIntro: e.target.checked });
                      }}
                      className="accent-[var(--accent)]"
                    />
                    自动跳过片头
                  </label>
                  <button
                    onClick={() => saveSkip(0, 0)}
                    className="text-slate-400 hover:text-rose-300"
                  >
                    清零
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Floating Glass Sidebar: Sources & Episodes */}
        {!theaterMode && (
          <aside className="w-full lg:w-[320px] shrink-0 glass-panel rounded-2xl p-4 flex flex-col gap-4 overflow-hidden">
            {/* Source Switcher */}
            <div>
              <h2 className="text-xs font-semibold text-slate-200 flex items-center justify-between mb-2.5">
                <span className="flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 accent-text" />
                  播放线路
                </span>
                <span className="text-slate-400 font-normal num-tabular">
                  {group.sources.length} 个源
                </span>
              </h2>
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                {group.sources.map((src) => {
                  const key = `${src.source}+${src.id}`;
                  const selected =
                    src.source === activeSource.source && src.id === activeSource.id;
                  const resLabel = sourceResMap[key];
                  const isHighRes =
                    resLabel === '1080P' || resLabel === '2K' || resLabel === '4K';
                  return (
                    <button
                      key={key}
                      onClick={() => handleSwitchSource(src)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium num-tabular flex items-center gap-1.5 ${
                        selected ? 'glass-control glass-control-active' : 'glass-control text-slate-300'
                      }`}
                    >
                      <span>{src.sourceName}</span>
                      {resLabel && (
                        <span
                          className={
                            isHighRes
                              ? 'accent-text font-semibold'
                              : resLabel === '720P'
                              ? 'text-slate-200 font-medium'
                              : 'text-slate-400'
                          }
                        >
                          {resLabel}
                        </span>
                      )}
                      {src.latencyMs > 0 && (
                        <span className="text-slate-400">{src.latencyMs}ms</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Episodes Grid */}
            <div className="flex-1 flex flex-col min-h-0">
              <div className="flex items-center justify-between mb-2.5">
                <h2 className="text-xs font-semibold text-slate-200 num-tabular">
                  选集（{activeSource.episodes.length}）
                </h2>
                {activeSource.episodes.length > 1 && (
                  <button
                    onClick={() => setReverseEps((v) => !v)}
                    className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1"
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    {reverseEps ? '倒序' : '正序'}
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto grid grid-cols-3 gap-2 pr-1 content-start">
                {episodeIndices.map((idx) => {
                  const title = activeSource.episodesTitles[idx] || `第${idx + 1}集`;
                  const active = idx === epIndex;
                  return (
                    <button
                      key={idx}
                      onClick={() => handleSelectEpisode(idx, 0)}
                      className={`px-2 py-2 rounded-xl text-xs font-medium truncate ${
                        active ? 'accent-btn' : 'glass-control'
                      }`}
                    >
                      {title}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Synopsis */}
            {(activeSource.desc || group.desc) && (
              <div className="pt-3 border-t border-white/10">
                <div className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed">
                  {activeSource.desc || group.desc}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Shortcuts Modal */}
      {showShortcuts && (
        <div
          onClick={() => setShowShortcuts(false)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-sidebar rounded-2xl p-5 w-full max-w-md space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">播放器快捷键</h3>
              <button
                onClick={() => setShowShortcuts(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-white/[0.06] text-xs">
              {SHORTCUTS.map(([key, label]) => (
                <div key={key} className="py-2 flex items-center justify-between">
                  <span className="text-slate-300">{label}</span>
                  <kbd className="px-2 py-0.5 rounded-md bg-white/10 border border-white/15 text-slate-100 text-[11px] num-tabular">
                    {key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
