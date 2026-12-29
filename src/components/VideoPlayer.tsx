import Artplayer from 'artplayer';
import Hls, { type Level } from 'hls.js';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  PLAYBACK_RATES,
  convertSubtitleToVtt,
  formatResolutionLabel,
  loadPlayerPrefs,
  savePlayerPrefs,
} from '@/lib/playerPrefs';

export interface QualityOption {
  index: number; // -1 = auto
  label: string;
  height: number;
  bitrate: number;
}

export interface PlayerStats {
  width: number;
  height: number;
  levelLabel: string;
  bufferSec: number;
  playbackRate: number;
  codecHint: string;
}

export interface VideoPlayerHandle {
  setPlaybackRate: (rate: number) => void;
  setQuality: (levelIndex: number) => void;
  loadSubtitleFile: (file: File) => Promise<void>;
  clearSubtitle: () => void;
  toggleFullscreen: () => void;
  togglePip: () => void;
  takeScreenshot: () => void;
  toggleFlip: () => void;
  seekBy: (deltaSec: number) => void;
  toggleMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
}

interface VideoPlayerProps {
  url: string;
  poster?: string;
  initialTime?: number;
  introSec?: number;
  outroSec?: number;
  autoSkipIntro?: boolean;
  accentColor?: string;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
  onQualitiesChange?: (options: QualityOption[], currentIndex: number) => void;
  onStatsChange?: (stats: PlayerStats) => void;
  onRateChange?: (rate: number) => void;
  onSkipIntroPrompt?: (show: boolean, introSec: number) => void;
}

function formatLevels(levels: Level[]): QualityOption[] {
  const mapped: QualityOption[] = levels.map((lvl, idx) => {
    const label =
      lvl.height > 0 || lvl.width > 0
        ? formatResolutionLabel(lvl.height, lvl.width)
        : lvl.bitrate > 0
        ? `${(lvl.bitrate / 1_000_000).toFixed(1)} Mbps`
        : `线路 ${idx + 1}`;
    return {
      index: idx,
      label,
      height: lvl.height || 0,
      bitrate: lvl.bitrate || 0,
    };
  });
  mapped.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
  return [{ index: -1, label: '自动', height: 0, bitrate: 0 }, ...mapped];
}

const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    url,
    poster,
    initialTime = 0,
    introSec = 0,
    outroSec = 0,
    autoSkipIntro = true,
    accentColor = '#38bdf8',
    onProgress,
    onEnded,
    onError,
    onQualitiesChange,
    onStatsChange,
    onRateChange,
    onSkipIntroPrompt,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const artRef = useRef<Artplayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const subtitleUrlRef = useRef<string | null>(null);

  const progressCbRef = useRef(onProgress);
  const endedCbRef = useRef(onEnded);
  const errorCbRef = useRef(onError);
  const qualitiesCbRef = useRef(onQualitiesChange);
  const statsCbRef = useRef(onStatsChange);
  const rateCbRef = useRef(onRateChange);
  const skipPromptCbRef = useRef(onSkipIntroPrompt);
  const introRef = useRef(introSec);
  const outroRef = useRef(outroSec);
  const autoSkipRef = useRef(autoSkipIntro);

  progressCbRef.current = onProgress;
  endedCbRef.current = onEnded;
  errorCbRef.current = onError;
  qualitiesCbRef.current = onQualitiesChange;
  statsCbRef.current = onStatsChange;
  rateCbRef.current = onRateChange;
  skipPromptCbRef.current = onSkipIntroPrompt;
  introRef.current = introSec;
  outroRef.current = outroSec;
  autoSkipRef.current = autoSkipIntro;

  useImperativeHandle(ref, () => ({
    setPlaybackRate(rate: number) {
      const art = artRef.current;
      if (!art) return;
      const clamped = Math.max(0.5, Math.min(3, rate));
      art.playbackRate = clamped;
      savePlayerPrefs({ playbackRate: clamped });
      rateCbRef.current?.(clamped);
      art.notice.show = `倍速 ${clamped}x`;
    },
    setQuality(levelIndex: number) {
      const hls = hlsRef.current;
      const art = artRef.current;
      if (!hls || !art) return;
      hls.currentLevel = levelIndex;
      const label =
        levelIndex === -1
          ? '自动'
          : hls.levels[levelIndex]?.height || hls.levels[levelIndex]?.width
          ? formatResolutionLabel(hls.levels[levelIndex].height, hls.levels[levelIndex].width)
          : `画质 ${levelIndex + 1}`;
      qualitiesCbRef.current?.(formatLevels(hls.levels), levelIndex);
      art.notice.show = `清晰度：${label}`;
    },
    async loadSubtitleFile(file: File) {
      const art = artRef.current;
      if (!art) return;
      const text = await file.text();
      const vtt = convertSubtitleToVtt(text, file.name);
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
      }
      const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      subtitleUrlRef.current = blobUrl;
      await art.subtitle.switch(blobUrl, { name: file.name, type: 'vtt' });
      art.subtitle.show = true;
      art.notice.show = `已加载字幕：${file.name}`;
    },
    clearSubtitle() {
      const art = artRef.current;
      if (!art) return;
      art.subtitle.show = false;
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = null;
      }
      art.notice.show = '已关闭字幕';
    },
    toggleFullscreen() {
      const art = artRef.current;
      if (art) art.fullscreen = !art.fullscreen;
    },
    togglePip() {
      const art = artRef.current;
      if (art) art.pip = !art.pip;
    },
    takeScreenshot() {
      const art = artRef.current;
      if (art) {
        art.screenshot();
        art.notice.show = '已截图保存';
      }
    },
    toggleFlip() {
      const art = artRef.current;
      if (!art) return;
      art.flip = art.flip === 'horizontal' ? 'normal' : 'horizontal';
      art.notice.show = art.flip === 'horizontal' ? '画面已镜像' : '画面已恢复';
    },
    seekBy(deltaSec: number) {
      const art = artRef.current;
      if (!art || !art.duration) return;
      const next = Math.max(0, Math.min(art.duration - 0.5, art.currentTime + deltaSec));
      art.currentTime = next;
      art.notice.show = deltaSec > 0 ? `快进 ${deltaSec}s` : `快退 ${Math.abs(deltaSec)}s`;
    },
    toggleMute() {
      const art = artRef.current;
      if (!art) return;
      art.muted = !art.muted;
      art.notice.show = art.muted ? '已静音' : `音量 ${Math.round(art.volume * 100)}%`;
    },
    getCurrentTime() {
      return artRef.current?.currentTime || 0;
    },
    getDuration() {
      return artRef.current?.duration || 0;
    },
  }));

  useEffect(() => {
    if (artRef.current) {
      artRef.current.theme = accentColor;
    }
  }, [accentColor]);

  useEffect(() => {
    if (!containerRef.current || !url) return;

    const prefs = loadPlayerPrefs();
    let hls: Hls | null = null;
    let seekedInitial = false;
    let triggeredOutro = false;
    let lastReportAt = 0;
    let networkRetryCount = 0;
    let activeLevelLabel = '';

    const emitStats = (art: Artplayer) => {
      const video = art.video;
      if (!video) return;
      const w = video.videoWidth || 0;
      const h = video.videoHeight || 0;
      let bufferSec = 0;
      if (video.buffered && video.buffered.length > 0) {
        const ct = video.currentTime || 0;
        for (let i = 0; i < video.buffered.length; i++) {
          if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
            bufferSec = Math.max(0, video.buffered.end(i) - ct);
            break;
          }
        }
      }
      const levelLabel =
        activeLevelLabel || (h > 0 || w > 0 ? formatResolutionLabel(h, w) : '');
      statsCbRef.current?.({
        width: w,
        height: h,
        levelLabel,
        bufferSec,
        playbackRate: art.playbackRate || 1,
        codecHint: url.toLowerCase().includes('.m3u8') ? 'HLS' : 'MP4',
      });
    };

    const art = new Artplayer({
      container: containerRef.current,
      url,
      poster: poster || '',
      volume: prefs.volume,
      autoplay: true,
      pip: true,
      autoMini: false,
      screenshot: true,
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      flip: true,
      fullscreen: true,
      fullscreenWeb: true,
      mutex: true,
      backdrop: true,
      playsInline: true,
      fastForward: true,
      hotkey: true,
      theme: accentColor,
      lang: 'zh-cn',
      subtitle: {
        type: 'vtt',
        encoding: 'utf-8',
        style: {
          color: '#f8fafc',
          fontSize: '22px',
          textShadow: '0 2px 6px rgba(0,0,0,0.85)',
        },
      },
      settings: [
        {
          html: '播放倍速',
          width: 180,
          tooltip: `${prefs.playbackRate}x`,
          selector: PLAYBACK_RATES.map((r) => ({
            html: r === 1 ? '1.0x 正常' : `${r}x`,
            value: r,
            default: r === prefs.playbackRate,
          })),
          onSelect(item) {
            const val = Number(item.value) || 1;
            art.playbackRate = val;
            savePlayerPrefs({ playbackRate: val });
            rateCbRef.current?.(val);
            return `${val}x`;
          },
        },
      ],
      customType: {
        m3u8(video: HTMLVideoElement, playUrl: string) {
          if (Hls.isSupported()) {
            if (hls) {
              hls.destroy();
            }
            hls = new Hls({
              maxBufferLength: 45,
              maxMaxBufferLength: 90,
              backBufferLength: 30,
              enableWorker: true,
              abrEwmaDefaultEstimate: 2_000_000,
              fragLoadingTimeOut: 20000,
              manifestLoadingTimeOut: 15000,
              levelLoadingTimeOut: 15000,
              fragLoadingMaxRetry: 4,
            });
            hlsRef.current = hls;
            hls.loadSource(playUrl);
            hls.attachMedia(video);

            hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
              networkRetryCount = 0;
              const options = formatLevels(data.levels || []);
              qualitiesCbRef.current?.(options, -1);

              if (data.levels && data.levels.length > 1) {
                art.setting.update({
                  name: 'quality-selector',
                  html: '清晰度',
                  width: 200,
                  tooltip: '自动',
                  selector: options.map((opt) => ({
                    html:
                      opt.index === -1
                        ? '自动（推荐）'
                        : opt.bitrate > 0
                        ? `${opt.label} · ${(opt.bitrate / 1_000_000).toFixed(1)}M`
                        : opt.label,
                    value: opt.index,
                    default: opt.index === -1,
                  })),
                  onSelect(item) {
                    const idx = Number(item.value);
                    if (hlsRef.current) {
                      hlsRef.current.currentLevel = idx;
                    }
                    const chosen = options.find((o) => o.index === idx);
                    const lbl = chosen?.label || '自动';
                    activeLevelLabel = idx === -1 ? '' : lbl;
                    qualitiesCbRef.current?.(options, idx);
                    return lbl;
                  },
                });
              }

              emitStats(art);
            });

            hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
              const lvl = hls?.levels[data.level];
              if (lvl && (lvl.height > 0 || lvl.width > 0)) {
                activeLevelLabel = formatResolutionLabel(lvl.height, lvl.width);
              }
              emitStats(art);
            });

            hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_ev, data) => {
              if (data.audioTracks && data.audioTracks.length > 1) {
                art.setting.update({
                  name: 'audio-track',
                  html: '音轨',
                  width: 180,
                  tooltip: data.audioTracks[0]?.name || '默认',
                  selector: data.audioTracks.map((t, idx) => ({
                    html: t.name || t.lang || `音轨 ${idx + 1}`,
                    value: idx,
                    default: idx === (hls?.audioTrack ?? 0),
                  })),
                  onSelect(item) {
                    if (hlsRef.current) hlsRef.current.audioTrack = Number(item.value);
                    return item.html;
                  },
                });
              }
            });

            hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_ev, data) => {
              if (data.subtitleTracks && data.subtitleTracks.length > 0) {
                art.setting.update({
                  name: 'hls-subtitle',
                  html: '内嵌字幕',
                  width: 180,
                  tooltip: '关',
                  selector: [
                    { html: '关闭', value: -1, default: true },
                    ...data.subtitleTracks.map((t, idx) => ({
                      html: t.name || t.lang || `字幕 ${idx + 1}`,
                      value: idx,
                    })),
                  ],
                  onSelect(item) {
                    if (hlsRef.current) {
                      hlsRef.current.subtitleTrack = Number(item.value);
                      hlsRef.current.subtitleDisplay = Number(item.value) >= 0;
                    }
                    return item.html;
                  },
                });
              }
            });

            hls.on(Hls.Events.ERROR, (_ev, data) => {
              if (data.fatal) {
                if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                  networkRetryCount += 1;
                  if (networkRetryCount <= 3) {
                    hls?.startLoad();
                    art.notice.show = `网络波动，重试中 (${networkRetryCount}/3)...`;
                  } else {
                    errorCbRef.current?.(`网络加载失败: ${data.details}`);
                  }
                } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                  hls?.recoverMediaError();
                } else {
                  errorCbRef.current?.(`播放器致命错误: ${data.details}`);
                }
              }
            });
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = playUrl;
          } else {
            errorCbRef.current?.('当前环境不支持 HLS 播放');
          }
        },
      },
      type: url.toLowerCase().includes('m3u8') ? 'm3u8' : '',
    });

    artRef.current = art;
    art.playbackRate = prefs.playbackRate;
    rateCbRef.current?.(prefs.playbackRate);

    art.on('video:loadedmetadata', () => {
      emitStats(art);
    });

    art.on('video:volumechange', () => {
      savePlayerPrefs({ volume: art.muted ? 0 : art.volume });
    });

    art.on('video:ratechange', () => {
      const r = Number(art.playbackRate.toFixed(2));
      rateCbRef.current?.(r);
      savePlayerPrefs({ playbackRate: r });
      emitStats(art);
    });

    art.on('video:canplay', () => {
      if (!seekedInitial) {
        seekedInitial = true;
        if (initialTime > 5 && art.duration > initialTime + 5) {
          art.currentTime = initialTime;
        } else if (introRef.current > 0 && art.duration > introRef.current + 10) {
          if (autoSkipRef.current) {
            art.currentTime = introRef.current;
            art.notice.show = `已自动跳过片头 ${Math.round(introRef.current)}s`;
          } else {
            skipPromptCbRef.current?.(true, introRef.current);
          }
        }
      }
      emitStats(art);
    });

    art.on('video:timeupdate', () => {
      const now = Date.now();
      const ct = art.currentTime || 0;
      const dur = art.duration || 0;
      if (!autoSkipRef.current && introRef.current > 0 && ct > introRef.current + 2) {
        skipPromptCbRef.current?.(false, introRef.current);
      }
      if (now - lastReportAt >= 2000 && dur > 0) {
        emitStats(art);
      }
      if (now - lastReportAt >= 5000 && dur > 0) {
        lastReportAt = now;
        progressCbRef.current?.(ct, dur);
      }
      if (
        !triggeredOutro &&
        outroRef.current > 0 &&
        dur > outroRef.current + 30 &&
        dur - ct <= outroRef.current
      ) {
        triggeredOutro = true;
        endedCbRef.current?.();
      }
    });

    art.on('video:pause', () => {
      if (art.duration > 0) {
        progressCbRef.current?.(art.currentTime || 0, art.duration);
      }
    });

    art.on('video:ended', () => {
      if (!triggeredOutro) {
        triggeredOutro = true;
        endedCbRef.current?.();
      }
    });

    return () => {
      if (art.duration > 0 && art.currentTime > 0) {
        progressCbRef.current?.(art.currentTime, art.duration);
      }
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = null;
      }
      hlsRef.current = null;
      artRef.current = null;
      if (hls) {
        hls.destroy();
        hls = null;
      }
      art.destroy(false);
    };
  }, [url, poster, initialTime]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full bg-black/95 rounded-2xl overflow-hidden shadow-2xl border border-white/10"
    />
  );
});

export default VideoPlayer;
