import { useEffect, useRef, useState } from 'react';
import Sidebar from '@/components/Sidebar';
import SkinBackdrop from '@/components/SkinBackdrop';
import SkinDrawer from '@/components/SkinDrawer';
import { api, getRuntimeInfo } from '@/lib/api';
import {
  ACCENT_OPTIONS,
  DEFAULT_SKIN,
  applySkinTokens,
  clearCustomWallpaperBlob,
  loadCustomWallpaperBlob,
  loadSkinSettings,
  saveCustomWallpaperBlob,
  saveSkinSettings,
  type SkinSettings,
} from '@/lib/skin';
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

  const [skin, setSkin] = useState<SkinSettings>(() => loadSkinSettings());
  const [customImageUrl, setCustomImageUrl] = useState<string | null>(null);
  const [skinDrawerOpen, setSkinDrawerOpen] = useState(false);
  const customUrlRef = useRef<string | null>(null);

  const [playCtx, setPlayCtx] = useState<{
    group: AggregatedVideo;
    source: SearchResultItem;
    epIndex: number;
    time: number;
  } | null>(null);
  const [toast, setToast] = useState('');

  const setManagedCustomUrl = (blob: Blob | null) => {
    if (customUrlRef.current) {
      URL.revokeObjectURL(customUrlRef.current);
      customUrlRef.current = null;
    }
    if (blob) {
      const url = URL.createObjectURL(blob);
      customUrlRef.current = url;
      setCustomImageUrl(url);
    } else {
      setCustomImageUrl(null);
    }
  };

  useEffect(() => {
    applySkinTokens(skin);
    saveSkinSettings(skin);
  }, [skin]);

  useEffect(() => {
    loadCustomWallpaperBlob().then((blob) => {
      if (blob) setManagedCustomUrl(blob);
    });
    return () => {
      if (customUrlRef.current) {
        URL.revokeObjectURL(customUrlRef.current);
      }
    };
  }, []);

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

  const updateSkin = (patch: Partial<SkinSettings>) => {
    setSkin((prev) => ({ ...prev, ...patch }));
  };

  const handleUploadWallpaper = async (file: File) => {
    await saveCustomWallpaperBlob(file);
    setManagedCustomUrl(file);
    setSkin((prev) => ({
      ...prev,
      mode: 'custom',
      customName: file.name,
      bgDim: prev.bgDim < 0.2 ? 0.36 : prev.bgDim,
    }));
  };

  const handleClearWallpaper = async () => {
    await clearCustomWallpaperBlob();
    setManagedCustomUrl(null);
    setSkin((prev) => ({
      ...prev,
      mode: 'preset',
      customName: '',
    }));
  };

  const handleResetSkin = async () => {
    await clearCustomWallpaperBlob();
    setManagedCustomUrl(null);
    setSkin(DEFAULT_SKIN);
  };

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? '' : c)), 3000);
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

  const accentHex =
    ACCENT_OPTIONS.find((a) => a.id === skin.accent)?.hex || ACCENT_OPTIONS[0].hex;

  return (
    <div className="h-screen w-screen flex overflow-hidden relative text-slate-100">
      <SkinBackdrop skin={skin} customImageUrl={customImageUrl} />

      <div className="relative z-10 flex w-full h-full overflow-hidden">
        <Sidebar
          active={route}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
          onNavigate={(next) => {
            setPrevRoute(route);
            setRoute(next);
          }}
          onOpenSkin={() => setSkinDrawerOpen(true)}
          sourceCount={sourceCount}
        />

        <main className="flex-1 min-w-0 h-full overflow-hidden relative">
          {toast && (
            <div className="fixed top-5 right-6 z-50 px-4 py-2.5 rounded-xl glass-sidebar text-xs text-slate-100 shadow-2xl">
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
              accentColor={accentHex}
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
              onOpenSkin={() => setSkinDrawerOpen(true)}
            />
          )}
        </main>
      </div>

      <SkinDrawer
        open={skinDrawerOpen}
        skin={skin}
        hasCustomImage={Boolean(customImageUrl)}
        onClose={() => setSkinDrawerOpen(false)}
        onUpdate={updateSkin}
        onUploadImage={handleUploadWallpaper}
        onClearCustomImage={handleClearWallpaper}
        onReset={handleResetSkin}
      />
    </div>
  );
}
