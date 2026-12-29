import Artplayer from 'artplayer';
import Hls from 'hls.js';
import { useEffect, useRef } from 'react';

interface VideoPlayerProps {
  url: string;
  poster?: string;
  initialTime?: number;
  introSec?: number;
  outroSec?: number;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
}

export default function VideoPlayer({
  url,
  poster,
  initialTime = 0,
  introSec = 0,
  outroSec = 0,
  onProgress,
  onEnded,
  onError,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const progressCbRef = useRef(onProgress);
  const endedCbRef = useRef(onEnded);
  const errorCbRef = useRef(onError);
  const introRef = useRef(introSec);
  const outroRef = useRef(outroSec);

  progressCbRef.current = onProgress;
  endedCbRef.current = onEnded;
  errorCbRef.current = onError;
  introRef.current = introSec;
  outroRef.current = outroSec;

  useEffect(() => {
    if (!containerRef.current || !url) return;

    let hls: Hls | null = null;
    let seekedInitial = false;
    let triggeredOutro = false;
    let lastReportAt = 0;

    const art = new Artplayer({
      container: containerRef.current,
      url,
      poster: poster || '',
      volume: 0.9,
      autoplay: true,
      pip: true,
      autoMini: false,
      screenshot: true,
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      mutex: true,
      backdrop: true,
      playsInline: true,
      fastForward: true,
      hotkey: true,
      theme: '#22d3ee',
      lang: 'zh-cn',
      customType: {
        m3u8(video: HTMLVideoElement, playUrl: string) {
          if (Hls.isSupported()) {
            if (hls) {
              hls.destroy();
            }
            hls = new Hls({
              maxBufferLength: 30,
              maxMaxBufferLength: 60,
              enableWorker: true,
              fragLoadingTimeOut: 20000,
              manifestLoadingTimeOut: 15000,
              levelLoadingTimeOut: 15000,
              fragLoadingMaxRetry: 4,
            });
            hls.loadSource(playUrl);
            hls.attachMedia(video);
            hls.on(Hls.Events.ERROR, (_ev, data) => {
              if (data.fatal) {
                if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                  hls?.startLoad();
                  errorCbRef.current?.(`网络加载失败: ${data.details}`);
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

    art.on('video:canplay', () => {
      if (!seekedInitial) {
        seekedInitial = true;
        const target = initialTime > 5 ? initialTime : introRef.current > 0 ? introRef.current : 0;
        if (target > 0 && art.duration > target + 5) {
          art.currentTime = target;
        }
      }
    });

    art.on('video:timeupdate', () => {
      const now = Date.now();
      const ct = art.currentTime || 0;
      const dur = art.duration || 0;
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
      className="w-full h-full bg-black rounded-2xl overflow-hidden shadow-2xl"
    />
  );
}
