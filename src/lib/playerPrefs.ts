export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

export interface PlayerPrefs {
  playbackRate: number;
  autoNext: boolean;
  autoSkipIntro: boolean;
  volume: number;
}

const PREFS_KEY = 'vpsmootv_player_prefs_v1';

export const DEFAULT_PLAYER_PREFS: PlayerPrefs = {
  playbackRate: 1,
  autoNext: true,
  autoSkipIntro: true,
  volume: 0.9,
};

export function loadPlayerPrefs(): PlayerPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PLAYER_PREFS;
    const parsed = JSON.parse(raw) as Partial<PlayerPrefs>;
    const rate = Number(parsed.playbackRate);
    const vol = Number(parsed.volume);
    return {
      playbackRate: Number.isFinite(rate) && rate >= 0.5 && rate <= 3 ? rate : 1,
      autoNext: parsed.autoNext !== false,
      autoSkipIntro: parsed.autoSkipIntro !== false,
      volume: Number.isFinite(vol) && vol >= 0 && vol <= 1 ? vol : 0.9,
    };
  } catch {
    return DEFAULT_PLAYER_PREFS;
  }
}

export function savePlayerPrefs(patch: Partial<PlayerPrefs>): PlayerPrefs {
  const next = { ...loadPlayerPrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

/** 将 SRT 字幕文本转换为 WebVTT 格式，供浏览器 <track> 与 ArtPlayer 直接加载 */
export function convertSubtitleToVtt(raw: string, filename: string): string {
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (filename.toLowerCase().endsWith('.vtt') || cleaned.trimStart().startsWith('WEBVTT')) {
    return cleaned.trimStart().startsWith('WEBVTT') ? cleaned : `WEBVTT\n\n${cleaned}`;
  }
  // SRT timestamps use comma for ms: 00:01:23,456 --> 00:01:25,789
  const body = cleaned.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${body}`;
}

export function formatResolutionLabel(height: number, width = 0): string {
  if (width >= 3600 || height >= 2000) return '4K';
  if (width >= 2400 || height >= 1400) return '2K';
  if (width >= 1800 || height >= 1000) return '1080P';
  if (width >= 1200 || height >= 700) return '720P';
  if (width >= 900 || height >= 500) return '540P';
  if (width >= 760 || height >= 440) return '480P';
  if (width >= 580 || height >= 330) return '360P';
  if (height > 0) return `${height}P`;
  return '标清';
}
