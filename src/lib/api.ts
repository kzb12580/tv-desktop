import { Channel, invoke } from '@tauri-apps/api/core';
import type {
  AppStats,
  BgmCalendarDay,
  DoubanItem,
  FakeSearchCheckItem,
  FavoriteItem,
  PlayRecord,
  ProbeResultItem,
  ProxyInfo,
  ProxyTestResult,
  RuntimeInfo,
  SearchResultItem,
  SearchStreamEvent,
  Settings,
  SkipConfig,
  SourceEntry,
  SourceHealthSnapshot,
  SubscriptionFetchResult,
} from '@/types';

let cachedRuntime: RuntimeInfo | null = null;
const META_CACHE_TTL_MS = 5 * 60 * 1000;
const metaCache = new Map<string, { data: unknown; expiresAt: number }>();

async function cachedInvoke<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = metaCache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data as T;
  }
  const data = await fn();
  if (metaCache.size > 120) {
    const firstKey = metaCache.keys().next().value;
    if (firstKey) metaCache.delete(firstKey);
  }
  metaCache.set(key, { data, expiresAt: Date.now() + META_CACHE_TTL_MS });
  return data;
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  if (cachedRuntime) return cachedRuntime;
  const info = await invoke<RuntimeInfo>('get_runtime_info');
  cachedRuntime = info;
  return info;
}

export function buildProxyImageUrl(
  rawUrl: string,
  runtime: RuntimeInfo | null
): string {
  if (!rawUrl || !runtime) return rawUrl;
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('/')) return rawUrl;
  if (rawUrl.includes('doubanio.com') || rawUrl.includes('bgm.tv') || rawUrl.includes('bangumi')) {
    return `${runtime.proxyBaseUrl}/proxy/image?url=${encodeURIComponent(rawUrl)}&t=${runtime.proxyToken}`;
  }
  return rawUrl;
}

export function buildProxyM3u8Url(
  rawUrl: string,
  runtime: RuntimeInfo | null,
  useLocalRelay: boolean
): string {
  if (!rawUrl) return '';
  if (!useLocalRelay || !runtime) return rawUrl;
  if (!rawUrl.toLowerCase().includes('.m3u8')) return rawUrl;
  return `${runtime.proxyBaseUrl}/proxy/m3u8?url=${encodeURIComponent(rawUrl)}&t=${runtime.proxyToken}`;
}

export const api = {
  getSettings: () => invoke<Settings>('get_settings'),
  saveSettings: (settings: Settings) => invoke<void>('save_settings', { settings }),

  detectProxy: () => invoke<ProxyInfo>('detect_current_proxy'),
  testProxy: () => invoke<ProxyTestResult>('test_proxy_connectivity'),

  listSources: () => invoke<SourceEntry[]>('list_sources'),
  saveSource: (source: SourceEntry) => invoke<SourceEntry>('save_source', { source }),
  deleteSource: (key: string) => invoke<void>('delete_source', { key }),
  toggleSource: (key: string, disabled: boolean) =>
    invoke<void>('toggle_source', { key, disabled }),
  batchDisableSources: (keys: string[], disabled: boolean) =>
    invoke<number>('batch_disable_sources', { keys, disabled }),
  clearSources: () => invoke<void>('clear_sources'),
  fetchSubscription: (url: string) =>
    invoke<SubscriptionFetchResult>('fetch_subscription', { url }),
  importSubscriptionJson: (rawJson: string) =>
    invoke<SubscriptionFetchResult>('import_subscription_json', { rawJson }),

  getSourceHealth: () => invoke<SourceHealthSnapshot[]>('get_source_health'),
  resetSourceHealth: (key?: string) =>
    invoke<void>('reset_source_health', { key: key ?? null }),
  probeSources: (query?: string) =>
    invoke<ProbeResultItem[]>('probe_sources_cmd', { query: query ?? null }),
  checkFakeSources: () => invoke<FakeSearchCheckItem[]>('check_fake_sources'),

  startSearch: (query: string, onEvent: (ev: SearchStreamEvent) => void) => {
    const channel = new Channel<SearchStreamEvent>(onEvent);
    return invoke<number>('start_search', { query, onEvent: channel });
  },
  cancelSearch: () => invoke<void>('cancel_search'),
  getVideoDetail: (sourceKey: string, videoId: string) =>
    invoke<SearchResultItem>('get_video_detail', { sourceKey, videoId }),

  getDoubanHot: (
    kind: 'movie' | 'tv',
    category: string,
    subType: string,
    start = 0,
    limit = 20
  ) =>
    cachedInvoke(`dhot:${kind}:${category}:${subType}:${start}:${limit}`, () =>
      invoke<DoubanItem[]>('get_douban_hot', {
        kind,
        category,
        subType,
        start,
        limit,
      })
    ),
  getDoubanRecommend: (
    kind: 'movie' | 'tv',
    category: string,
    region: string,
    year: string,
    sort: string,
    start = 0,
    limit = 24
  ) =>
    cachedInvoke(
      `drec:${kind}:${category}:${region}:${year}:${sort}:${start}:${limit}`,
      () =>
        invoke<DoubanItem[]>('get_douban_recommend', {
          kind,
          category,
          region,
          year,
          sort,
          start,
          limit,
        })
    ),
  getDoubanTop250: (start = 0) =>
    cachedInvoke(`dtop:${start}`, () =>
      invoke<DoubanItem[]>('get_douban_top250', { start })
    ),
  getBangumiCalendar: () =>
    cachedInvoke('bgm:cal', () =>
      invoke<BgmCalendarDay[]>('get_bangumi_calendar')
    ),
  getBangumiTrending: (start = 0, limit = 24) =>
    cachedInvoke(`bgm:tr:${start}:${limit}`, () =>
      invoke<DoubanItem[]>('get_bangumi_trending', { start, limit })
    ),
  getBangumiSeason: (
    year: string,
    season: string,
    sort: string,
    start = 0,
    limit = 24
  ) =>
    cachedInvoke(`bgm:sea:${year}:${season}:${sort}:${start}:${limit}`, () =>
      invoke<DoubanItem[]>('get_bangumi_season', {
        year,
        season,
        sort,
        start,
        limit,
      })
    ),

  listPlayRecords: () => invoke<PlayRecord[]>('list_play_records'),
  savePlayRecord: (record: PlayRecord) => invoke<void>('save_play_record', { record }),
  deletePlayRecord: (source: string, videoId: string) =>
    invoke<void>('delete_play_record', { source, videoId }),
  clearPlayRecords: () => invoke<void>('clear_play_records'),

  listFavorites: () => invoke<FavoriteItem[]>('list_favorites'),
  saveFavorite: (favorite: FavoriteItem) => invoke<void>('save_favorite', { favorite }),
  deleteFavorite: (source: string, videoId: string) =>
    invoke<void>('delete_favorite', { source, videoId }),
  clearFavorites: () => invoke<void>('clear_favorites'),

  listSearchHistory: () => invoke<string[]>('list_search_history'),
  addSearchHistory: (keyword: string) => invoke<void>('add_search_history', { keyword }),
  deleteSearchHistory: (keyword: string) =>
    invoke<void>('delete_search_history', { keyword }),
  clearSearchHistory: () => invoke<void>('clear_search_history'),

  getSkipConfig: (source: string, videoId: string) =>
    invoke<SkipConfig | null>('get_skip_config', { source, videoId }),
  saveSkipConfig: (config: SkipConfig) => invoke<void>('save_skip_config', { config }),
  deleteSkipConfig: (source: string, videoId: string) =>
    invoke<void>('delete_skip_config', { source, videoId }),

  getAppStats: () => invoke<AppStats>('get_app_stats'),
  openDataDir: () => invoke<void>('open_data_dir'),
  probeSourceResolutions: (items: Array<{ id: string; url: string }>) =>
    invoke<Array<{ id: string; width: number; height: number; label: string }>>(
      'probe_source_resolutions',
      { items }
    ),
};

export function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
