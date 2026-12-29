export interface RuntimeInfo {
  proxyBaseUrl: string;
  proxyToken: string;
  dataDir: string;
  version: string;
}

export type ProxyMode = 'auto' | 'direct' | 'custom';

export interface Settings {
  proxyMode: ProxyMode;
  proxyUrl: string;
  proxyForVideo: boolean;
  adultFilterEnabled: boolean;
  subscriptionUrl: string;
  maxSearchPages: number;
  searchConcurrency: number;
  useLocalRelay: boolean;
  lastSubscriptionCheck: string;
}

export interface SourceEntry {
  key: string;
  name: string;
  api: string;
  detail: string;
  isAdult: boolean;
  disabled: boolean;
  origin: string;
  latencyMs?: number | null;
}

export interface SearchResultItem {
  id: string;
  title: string;
  poster: string;
  episodes: string[];
  episodesTitles: string[];
  source: string;
  sourceName: string;
  className: string;
  year: string;
  desc: string;
  typeName: string;
  doubanId: number;
  latencyMs: number;
}

export type SearchStreamEvent =
  | {
      type: 'start';
      generation: number;
      query: string;
      totalSources: number;
    }
  | {
      type: 'source_result';
      generation: number;
      source: string;
      sourceName: string;
      results: SearchResultItem[];
      completedSources: number;
      totalSources: number;
    }
  | {
      type: 'source_error';
      generation: number;
      source: string;
      sourceName: string;
      error: string;
      completedSources: number;
      totalSources: number;
    }
  | {
      type: 'complete';
      generation: number;
      totalResults: number;
      completedSources: number;
      totalSources: number;
      cancelled: boolean;
    };

export interface AggregatedVideo {
  groupKey: string;
  title: string;
  poster: string;
  year: string;
  typeName: string;
  desc: string;
  sources: SearchResultItem[];
}

export interface PlayRecord {
  source: string;
  videoId: string;
  title: string;
  sourceName: string;
  cover: string;
  epIndex: number;
  totalEpisodes: number;
  playTime: number;
  totalTime: number;
  year: string;
  saveTime: number;
  searchTitle: string;
}

export interface FavoriteItem {
  source: string;
  videoId: string;
  title: string;
  sourceName: string;
  cover: string;
  year: string;
  totalEpisodes: number;
  saveTime: number;
  searchTitle: string;
}

export interface SkipConfig {
  source: string;
  videoId: string;
  introSec: number;
  outroSec: number;
}

export interface SourceHealthSnapshot {
  key: string;
  name: string;
  state: 'healthy' | 'degraded' | 'open' | 'unknown';
  okCount: number;
  failCount: number;
  consecutiveFailures: number;
  avgLatencyMs: number;
  lastLatencyMs?: number | null;
  lastOkAt?: number | null;
  lastFailAt?: number | null;
  lastError?: string | null;
  lastStatusCode?: number | null;
  circuitOpenUntil: number;
  circuitTrips: number;
  cooldownRemainingSec: number;
}

export interface ProxyInfo {
  detected: boolean;
  url: string;
  source: 'system' | 'env' | 'local_port' | 'custom' | 'none';
  detail: string;
}

export interface ProxyTestResult {
  ok: boolean;
  usedProxy?: string | null;
  latencyMs: number;
  message: string;
}

export interface SubscriptionFetchResult {
  totalParsed: number;
  added: number;
  updated: number;
  usedProxy?: string | null;
  totalSources: number;
}

export interface ProbeResultItem {
  key: string;
  name: string;
  ok: boolean;
  statusCode?: number | null;
  latencyMs: number;
  error?: string | null;
}

export interface FakeSearchCheckItem {
  key: string;
  name: string;
  isFake: boolean;
  nonsenseCount: number;
  nonsenseTotal: number;
  sampleTitle: string;
}

export interface DoubanItem {
  id: string;
  title: string;
  poster: string;
  rate: string;
  year: string;
}

export interface BgmCalendarDay {
  weekday: number;
  name: string;
  items: DoubanItem[];
}

export interface AppStats {
  totalSources: number;
  enabledSources: number;
  adultSources: number;
  playRecords: number;
  favorites: number;
  searchHistory: number;
  dbSizeBytes: number;
}

export type PageRoute =
  | 'home'
  | 'movie'
  | 'tv'
  | 'anime'
  | 'show'
  | 'search'
  | 'play'
  | 'library'
  | 'settings';
