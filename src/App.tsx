import { useEffect, useState } from 'react';
import Sidebar from '@/components/Sidebar';
import { api, getRuntimeInfo } from '@/lib/api';
import ExplorePage from '@/pages/ExplorePage';
import HomePage from '@/pages/HomePage';
import LibraryPage from '@/pages/LibraryPage';
import PlayPage from '@/pages/PlayPage';
import SearchPage from '@/pages/SearchPage';
import SettingsPage from '@/pages/SettingsPage';
import type {
  AggregatedVideo,
  PageRoute,
  PlayRecord,
  RuntimeInfo,
  SearchResultItem,
  Settings,
} from '@/types';

const DEFAULT_SETTINGS: Settings = {
  proxyMode: 'auto',
  proxyUrl: '',
  proxyForVideo: false,
  adultFilterEnabled: true,
  subscriptionUrl: '',
  maxSearchPages: 5,
  searchConcurrency: 16,
  useLocalRelay: true,
  lastSubscriptionCheck: '',
};

export default function App() {
  const [route, setRoute] = useState<PageRoute>('home');
  const [prevRoute, setPrevRoute] = useState<PageRoute>('home');
  const [collapsed, setCollapsed] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [sourceCount, setSourceCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  const [playCtx, setPlayCtx] = useState<{
    group: AggregatedVideo;
    source: SearchResultItem;
    epIndex: number;
    time: number;
  } | null>(null);
  const [toast, setToast] = useState('');

  const refreshSourceCount = async () => {
    try {
      const list = await api.listSources();
      setSourceCount(list.filter((s) => !s.disabled).length);
    } catch {
      setSourceCount(0);
    }
  };

  useEffect(() => {
    getRuntimeInfo().then(setRuntime).catch(() => {});
    api.getSettings().then(setSettings).catch(() => {});
    refreshSourceCount();
  }, []);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((c) => (c === msg ? '' : c)), 3500);
  };

  const handleSearch = (query: string) => {
    setSearchQuery(query);
    setPrevRoute(route);
    setRoute('search');
  };

  const handlePlay = (group: AggregatedVideo, selectedSource?: SearchResultItem) => {
    const src = selectedSource || group.sources[0];
    if (!src) return;
    setPrevRoute(route);
    setPlayCtx({ group, source: src, epIndex: 0, time: 0 });
    setRoute('play');
  };

  const handleResume = async (record: PlayRecord) => {
    try {
      const detail = await api.getVideoDetail(record.source, record.videoId);
      const group: AggregatedVideo = {
        groupKey: `${detail.title}::${detail.year}`,
        title: detail.title,
        poster: detail.poster || record.cover,
        year: detail.year || record.year,
        typeName: detail.typeName,
        desc: detail.desc,
        sources: [detail],
      };
      setPrevRoute(route);
      setPlayCtx({
        group,
        source: detail,
        epIndex: record.epIndex,
        time: record.playTime,
      });
      setRoute('play');
    } catch {
      flash(`源 ${record.sourceName} 暂不可用，改为搜索「${record.searchTitle || record.title}」`);
      handleSearch(record.searchTitle || record.title);
    }
  };

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-surface-950 text-slate-100">
      <Sidebar
        active={route}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        onNavigate={(next) => {
          setPrevRoute(route);
          setRoute(next);
        }}
        sourceCount={sourceCount}
        adultFilterEnabled={settings.adultFilterEnabled}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden relative">
        {toast && (
          <div className="fixed top-4 right-5 z-50 px-4 py-2 rounded-xl bg-surface-900/95 border border-cyan-400/35 text-xs text-cyan-200 shadow-lg">
            {toast}
          </div>
        )}

        {route === 'home' && (
          <HomePage
            runtime={runtime}
            sourceCount={sourceCount}
            onSearch={handleSearch}
            onResume={handleResume}
            onNavigate={setRoute}
          />
        )}

        {(route === 'movie' || route === 'tv' || route === 'anime' || route === 'show') && (
          <ExplorePage key={route} mode={route} runtime={runtime} onSearch={handleSearch} />
        )}

        {route === 'search' && (
          <SearchPage
            initialQuery={searchQuery}
            runtime={runtime}
            settings={settings}
            onPlay={handlePlay}
            onOpenSettings={() => setRoute('settings')}
          />
        )}

        {route === 'play' && playCtx && (
          <PlayPage
            group={playCtx.group}
            initialSource={playCtx.source}
            initialEpisodeIndex={playCtx.epIndex}
            initialTime={playCtx.time}
            runtime={runtime}
            settings={settings}
            onBack={() => setRoute(prevRoute === 'play' ? 'search' : prevRoute)}
          />
        )}

        {route === 'library' && (
          <LibraryPage
            runtime={runtime}
            onResume={handleResume}
            onSearch={handleSearch}
          />
        )}

        {route === 'settings' && (
          <SettingsPage
            runtime={runtime}
            settings={settings}
            onSettingsChanged={setSettings}
            onSourcesChanged={refreshSourceCount}
          />
        )}
      </main>
    </div>
  );
}
