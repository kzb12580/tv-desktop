import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  Info,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type {
  AppStats,
  FakeSearchCheckItem,
  ProxyInfo,
  ProxyMode,
  ProxyTestResult,
  RuntimeInfo,
  Settings,
  SourceEntry,
  SourceHealthSnapshot,
} from '@/types';

interface SettingsPageProps {
  runtime: RuntimeInfo | null;
  settings: Settings;
  onSettingsChanged: (next: Settings) => void;
  onSourcesChanged: () => void;
  onOpenSkin: () => void;
}

export default function SettingsPage({
  runtime,
  settings,
  onSettingsChanged,
  onSourcesChanged,
  onOpenSkin,
}: SettingsPageProps) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [subUrl, setSubUrl] = useState(settings.subscriptionUrl || '');
  const [proxyInfo, setProxyInfo] = useState<ProxyInfo | null>(null);
  const [proxyTest, setProxyTest] = useState<ProxyTestResult | null>(null);
  const [testingProxy, setTestingProxy] = useState(false);

  const [sources, setSources] = useState<SourceEntry[]>([]);
  const [healthMap, setHealthMap] = useState<Record<string, SourceHealthSnapshot>>({});
  const [stats, setStats] = useState<AppStats | null>(null);
  const [sourceQuery, setSourceQuery] = useState('');
  const [showAdultOnly, setShowAdultOnly] = useState<'all' | 'normal' | 'adult'>('all');

  const [fetchingSub, setFetchingSub] = useState(false);
  const [probing, setProbing] = useState(false);
  const [checkingFake, setCheckingFake] = useState(false);
  const [fakeResults, setFakeResults] = useState<FakeSearchCheckItem[]>([]);
  const [showSubUrl, setShowSubUrl] = useState(false);
  const [showSourceList, setShowSourceList] = useState(false);
  const [showSourceUrls, setShowSourceUrls] = useState(false);
  const [toast, setToast] = useState<{
    msg: string;
    kind: 'info' | 'success' | 'error';
  } | null>(null);

  // Manual add modal fields
  const [newName, setNewName] = useState('');
  const [newApi, setNewApi] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const formatErrorReason = (err: unknown): string => {
    const raw = String(err ?? '').replace(/^Error:\s*/i, '').trim();
    if (!raw) return '未知错误';
    if (/timeout/i.test(raw)) return `请求超时（${raw}）`;
    if (/dns|resolve|no such host/i.test(raw)) return `域名解析失败（${raw}）`;
    if (/connection refused|os error 10061/i.test(raw)) return `连接被拒绝（${raw}）`;
    if (/certificate|tls|ssl/i.test(raw)) return `TLS 证书校验失败（${raw}）`;
    return raw;
  };

  const flash = (msg: string, kind: 'info' | 'success' | 'error' = 'info', durationMs = 2000) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ msg, kind });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const reloadSources = async () => {
    const [list, health, st] = await Promise.all([
      api.listSources(),
      api.getSourceHealth(),
      api.getAppStats(),
    ]);
    setSources(list);
    const map: Record<string, SourceHealthSnapshot> = {};
    for (const h of health) map[h.key] = h;
    setHealthMap(map);
    setStats(st);
    onSourcesChanged();
  };

  const refreshProxy = async () => {
    const info = await api.detectProxy();
    setProxyInfo(info);
  };

  useEffect(() => {
    setDraft(settings);
    setSubUrl(settings.subscriptionUrl || '');
  }, [settings]);

  useEffect(() => {
    reloadSources().catch(() => {});
    refreshProxy().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistSettings = async (next: Settings, notify = true) => {
    setDraft(next);
    await api.saveSettings(next);
    onSettingsChanged(next);
    await refreshProxy();
    if (notify) flash('设置已保存');
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setProxyTest(null);
    try {
      await persistSettings(draft, false);
      const res = await api.testProxy();
      setProxyTest(res);
    } finally {
      setTestingProxy(false);
    }
  };

  const handleFetchSub = async () => {
    const trimmed = subUrl.trim();
    if (!trimmed) {
      flash('导入失败：请先输入订阅地址', 'error', 2000);
      return;
    }
    setFetchingSub(true);
    try {
      const res = await api.fetchSubscription(trimmed);
      const nextSettings = { ...draft, subscriptionUrl: trimmed };
      setDraft(nextSettings);
      onSettingsChanged(nextSettings);
      setShowSubUrl(false);
      flash(
        `导入成功，共 ${res.totalParsed} 个源（新增 ${res.added}，更新 ${res.updated}）`,
        'success',
        2000
      );
      await reloadSources();
    } catch (e) {
      flash(`导入失败：${formatErrorReason(e)}`, 'error', 2000);
    } finally {
      setFetchingSub(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (!text.trim()) {
        flash('导入失败：文件内容为空', 'error', 2000);
        return;
      }
      const res = await api.importSubscriptionJson(text);
      flash(
        `导入成功，共 ${res.totalParsed} 个源（新增 ${res.added}，更新 ${res.updated}）`,
        'success',
        2000
      );
      await reloadSources();
    } catch (err) {
      flash(`导入失败：${formatErrorReason(err)}`, 'error', 2000);
    } finally {
      e.target.value = '';
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.saveSource({
        key: '',
        name: newName,
        api: newApi,
        detail: '',
        isAdult: false,
        disabled: false,
        origin: 'custom',
      });
      setNewName('');
      setNewApi('');
      setShowAddForm(false);
      flash('导入成功，已添加 1 个源', 'success', 2000);
      await reloadSources();
    } catch (err) {
      flash(`导入失败：${formatErrorReason(err)}`, 'error', 2000);
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      const res = await api.probeSources('庆余年');
      const okCount = res.filter((r) => r.ok).length;
      flash(`测活完成：${okCount}/${res.length} 个源正常响应`);
      await reloadSources();
    } finally {
      setProbing(false);
    }
  };

  const handleCheckFake = async () => {
    setCheckingFake(true);
    setFakeResults([]);
    try {
      const res = await api.checkFakeSources();
      setFakeResults(res);
      flash(
        res.length > 0
          ? `检测到 ${res.length} 个忽略搜索关键词(wd=)的假搜索源，可一键禁用`
          : '未发现假搜索源，所有启用源均正常过滤关键词'
      );
    } finally {
      setCheckingFake(false);
    }
  };

  const filteredSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    return sources.filter((s) => {
      if (showAdultOnly === 'normal' && s.isAdult) return false;
      if (showAdultOnly === 'adult' && !s.isAdult) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.key.toLowerCase().includes(q) ||
        s.api.toLowerCase().includes(q)
      );
    });
  }, [sources, sourceQuery, showAdultOnly]);

  const healthCounts = useMemo(() => {
    let healthy = 0;
    let degraded = 0;
    let open = 0;
    for (const s of sources) {
      const st = healthMap[s.key]?.state;
      if (st === 'healthy') healthy++;
      else if (st === 'degraded') degraded++;
      else if (st === 'open') open++;
    }
    return { healthy, degraded, open };
  }, [sources, healthMap]);

  return (
    <div className="h-full overflow-y-auto px-7 py-6 space-y-6 pb-12">
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-5 left-1/2 -translate-x-1/2 z-50 max-w-[90vw] sm:max-w-lg px-4 py-2.5 rounded-xl border shadow-2xl backdrop-blur-md text-xs flex items-start gap-2 whitespace-normal break-words ${
            toast.kind === 'success'
              ? 'bg-emerald-950/95 border-emerald-400/45 text-emerald-200'
              : toast.kind === 'error'
              ? 'bg-rose-950/95 border-rose-400/45 text-rose-200'
              : 'bg-surface-900/95 border-cyan-400/40 text-cyan-200'
          }`}
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : toast.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          )}
          <span className="leading-relaxed">{toast.msg}</span>
        </div>
      )}

      <div className="glass-panel rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">设置与视频源管理</h1>
          <p className="text-xs text-slate-400 mt-1">
            所有配置与观影记录均保存在本地 SQLite 数据库中，无需 VPS 或 Redis。
          </p>
        </div>
        <button
          onClick={onOpenSkin}
          className="h-9 px-3.5 rounded-xl glass-control text-xs font-medium flex items-center gap-1.5"
        >
          <Palette className="w-3.5 h-3.5 accent-text" />
          皮肤与毛玻璃
        </button>
      </div>

      {/* 1. Network & Auto Proxy Detection */}
      <section className="glass-panel rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Globe className="w-4 h-4 text-cyan-300" />
            网络与自动代理检测
          </h2>
          <span className="text-[11px] text-slate-400">
            用于拉取订阅源、豆瓣、Bangumi 与海报
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {(
            [
              ['auto', '自动检测代理（推荐）', '直连失败时自动回退系统/本地代理'],
              ['direct', '强制直连', '忽略任何代理，直接访问'],
              ['custom', '自定义代理', '手动指定 HTTP / SOCKS5 地址'],
            ] as Array<[ProxyMode, string, string]>
          ).map(([mode, title, desc]) => (
            <button
              key={mode}
              onClick={() => persistSettings({ ...draft, proxyMode: mode })}
              className={`text-left p-3.5 rounded-xl border transition-[background-color,border-color] duration-150 ${
                draft.proxyMode === mode
                  ? 'glass-control-active text-white'
                  : 'glass-control text-slate-300'
              }`}
            >
              <div className="text-xs font-semibold">{title}</div>
              <div className="text-[11px] text-slate-400 mt-1">{desc}</div>
            </button>
          ))}
        </div>

        {draft.proxyMode === 'custom' && (
          <div className="flex gap-2.5">
            <input
              type="text"
              value={draft.proxyUrl}
              onChange={(e) => setDraft({ ...draft, proxyUrl: e.target.value })}
              placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
              className="flex-1 h-9 px-3 rounded-lg bg-surface-950 border border-white/15 text-xs text-white focus:border-cyan-400/60 focus:outline-none"
            />
            <button
              onClick={() => persistSettings(draft)}
              className="px-4 h-9 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold"
            >
              保存地址
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <Wifi
              className={`w-3.5 h-3.5 ${
                proxyInfo?.detected ? 'text-emerald-400' : 'text-slate-500'
              }`}
            />
            <span>
              当前检测：
              {proxyInfo?.detected ? (
                <b className="text-emerald-300 ml-1">
                  {proxyInfo.url}（{proxyInfo.detail}）
                </b>
              ) : (
                <span className="text-slate-400 ml-1">
                  {proxyInfo?.detail || '未检测到'}
                </span>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer mr-2">
              <input
                type="checkbox"
                checked={draft.proxyForVideo}
                onChange={(e) =>
                  persistSettings({ ...draft, proxyForVideo: e.target.checked })
                }
                className="accent-[var(--accent)]"
              />
              视频流也走代理
            </label>
            <button
              onClick={refreshProxy}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition"
            >
              重新检测
            </button>
            <button
              onClick={handleTestProxy}
              disabled={testingProxy}
              className="px-3 py-1.5 rounded-xl glass-control glass-control-active flex items-center gap-1.5"
            >
              {testingProxy && <Loader2 className="w-3 h-3 animate-spin" />}
              测试连通性
            </button>
          </div>
        </div>

        {proxyTest && (
          <div
            className={`text-xs px-3 py-2 rounded-lg border ${
              proxyTest.ok
                ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-300'
                : 'bg-rose-500/10 border-rose-400/25 text-rose-200'
            }`}
          >
            {proxyTest.message} · 耗时 {proxyTest.latencyMs}ms
          </div>
        )}
      </section>

      {/* 2. Source Subscription & Health Management */}
      <section className="glass-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-cyan-300" />
            视频源订阅与健康管理
          </h2>
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <span className="text-emerald-300">健康 {healthCounts.healthy}</span>
            <span>·</span>
            <span className="text-amber-300">降级 {healthCounts.degraded}</span>
            <span>·</span>
            <span className="text-rose-300">熔断 {healthCounts.open}</span>
            <span>·</span>
            <span>总计 {sources.length}</span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[260px]">
            <input
              type={showSubUrl ? 'text' : 'password'}
              autoComplete="off"
              value={subUrl}
              onChange={(e) => setSubUrl(e.target.value)}
              placeholder="粘贴订阅 JSON 地址（默认隐藏，点右侧眼睛可查看）"
              className="w-full h-9 pl-3 pr-9 rounded-xl glass-input text-xs"
            />
            <button
              type="button"
              onClick={() => setShowSubUrl((v) => !v)}
              title={showSubUrl ? '隐藏订阅地址' : '显示订阅地址'}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-0.5 transition"
            >
              {showSubUrl ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
          <button
            onClick={handleFetchSub}
            disabled={fetchingSub}
            className="h-9 px-4 rounded-xl accent-btn text-xs flex items-center gap-1.5 disabled:opacity-50"
          >
            {fetchingSub ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            拉取并合并
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportFile}
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="h-9 px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-slate-200 flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            导入 JSON
          </button>
          <button
            onClick={() => setShowAddForm((v) => !v)}
            className="h-9 px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-slate-200 flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            手动添加
          </button>
        </div>

        {showAddForm && (
          <form
            onSubmit={handleAddSource}
            className="p-3 rounded-xl bg-surface-950/70 border border-white/10 flex flex-wrap gap-2"
          >
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="源名称"
              required
              className="w-44 h-8 px-2.5 rounded bg-surface-900 border border-white/15 text-xs text-white"
            />
            <input
              value={newApi}
              onChange={(e) => setNewApi(e.target.value)}
              placeholder="https://example.com/api.php/provide/vod"
              required
              className="flex-1 min-w-[240px] h-8 px-2.5 rounded bg-surface-900 border border-white/15 text-xs text-white"
            />
            <button
              type="submit"
              className="h-8 px-4 rounded bg-cyan-500 text-slate-950 text-xs font-semibold"
            >
              保存
            </button>
          </form>
        )}

        {/* Action buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-2">
            <button
              onClick={handleProbe}
              disabled={probing}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 flex items-center gap-1.5"
            >
              {probing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5 text-emerald-300" />
              )}
              一键测活
            </button>
            <button
              onClick={handleCheckFake}
              disabled={checkingFake}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 flex items-center gap-1.5"
            >
              {checkingFake ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5 text-amber-300" />
              )}
              检测假搜索源 (wd=)
            </button>
            <button
              onClick={async () => {
                await api.resetSourceHealth();
                flash('已重置全部源熔断状态');
                await reloadSources();
              }}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              重置熔断
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowSourceList((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-slate-200 flex items-center gap-1.5"
          >
            {showSourceList ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
            {showSourceList ? '收起源列表' : `展开源列表 (${sources.length})`}
          </button>
        </div>

        {/* Fake search warning box */}
        {fakeResults.length > 0 && (
          <div className="rounded-xl p-3.5 bg-amber-500/10 border border-amber-400/30 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-amber-200 font-medium">
                发现 {fakeResults.length} 个忽略搜索词的假源：
                {fakeResults.map((f) => f.name).join('、')}
              </span>
              <button
                onClick={async () => {
                  await api.batchDisableSources(
                    fakeResults.map((f) => f.key),
                    true
                  );
                  setFakeResults([]);
                  flash('已批量禁用全部假搜索源');
                  await reloadSources();
                }}
                className="px-3 py-1 rounded bg-amber-400 text-slate-950 font-semibold shrink-0"
              >
                一键全部禁用
              </button>
            </div>
          </div>
        )}

        {/* Sources Table (collapsed by default; detailed URLs hidden by default) */}
        {showSourceList && (
          <div className="space-y-2.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <input
                  value={sourceQuery}
                  onChange={(e) => setSourceQuery(e.target.value)}
                  placeholder="筛选源..."
                  className="w-40 h-8 px-2.5 rounded-lg bg-surface-950 border border-white/15 text-xs text-white"
                />
                <select
                  value={showAdultOnly}
                  onChange={(e) => setShowAdultOnly(e.target.value as 'all' | 'normal' | 'adult')}
                  className="h-8 px-2 rounded-lg bg-surface-950 border border-white/15 text-xs text-slate-200"
                >
                  <option value="all">全部源</option>
                  <option value="normal">仅普通源</option>
                  <option value="adult">仅成人源</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => setShowSourceUrls((v) => !v)}
                className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-slate-300 flex items-center gap-1.5"
              >
                {showSourceUrls ? (
                  <EyeOff className="w-3 h-3" />
                ) : (
                  <Eye className="w-3 h-3" />
                )}
                {showSourceUrls ? '隐藏接口地址' : '显示接口地址'}
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto rounded-xl border border-white/10">
              <table className="w-full text-xs text-left">
                <thead className="bg-surface-900/90 sticky top-0 text-slate-400">
                  <tr>
                    <th className="py-2 px-3">启用</th>
                    <th className="py-2 px-3">名称</th>
                    <th className="py-2 px-3">状态</th>
                    <th className="py-2 px-3">延迟</th>
                    {showSourceUrls && <th className="py-2 px-3">接口地址</th>}
                    <th className="py-2 px-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredSources.length === 0 ? (
                    <tr>
                      <td colSpan={showSourceUrls ? 6 : 5} className="py-8 text-center text-slate-500">
                        暂无视频源
                      </td>
                    </tr>
                  ) : (
                    filteredSources.map((s) => {
                      const h = healthMap[s.key];
                      return (
                        <tr key={s.key} className="hover:bg-white/[0.03]">
                          <td className="py-2 px-3">
                            <input
                              type="checkbox"
                              checked={!s.disabled}
                              onChange={async (e) => {
                                await api.toggleSource(s.key, !e.target.checked);
                                await reloadSources();
                              }}
                              className="accent-cyan-400 cursor-pointer"
                            />
                          </td>
                          <td className="py-2 px-3 font-medium text-slate-200 whitespace-nowrap">
                            {s.name}
                            {s.isAdult && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">
                                成人
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {h?.state === 'healthy' ? (
                              <span className="text-emerald-300">健康</span>
                            ) : h?.state === 'degraded' ? (
                              <span className="text-amber-300">降级</span>
                            ) : h?.state === 'open' ? (
                              <span className="text-rose-300">
                                熔断 {h.cooldownRemainingSec}s
                              </span>
                            ) : (
                              <span className="text-slate-500">未测</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                            {h?.lastLatencyMs ?? s.latencyMs
                              ? `${h?.lastLatencyMs ?? s.latencyMs}ms`
                              : '-'}
                          </td>
                          {showSourceUrls && (
                            <td className="py-2 px-3 text-slate-400 max-w-[260px] truncate">
                              {s.api}
                            </td>
                          )}
                          <td className="py-2 px-3 text-right">
                            <button
                              onClick={async () => {
                                await api.deleteSource(s.key);
                                await reloadSources();
                              }}
                              className="text-slate-500 hover:text-rose-400 transition"
                            >
                              <Trash2 className="w-3.5 h-3.5 inline" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 3. Filtering & Playback Preferences */}
      <section className="glass-panel rounded-2xl p-5 space-y-4">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-300" />
          内容过滤与播放偏好
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <label className="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/10 cursor-pointer">
            <div>
              <div className="font-medium text-slate-100">过滤成人源与成人分类</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                开启时自动跳过 is_adult / AV- / 🔞 源及敏感分类
              </div>
            </div>
            <input
              type="checkbox"
              checked={draft.adultFilterEnabled}
              onChange={(e) =>
                persistSettings({ ...draft, adultFilterEnabled: e.target.checked })
              }
              className="w-4 h-4 accent-[var(--accent)]"
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/10 cursor-pointer">
            <div>
              <div className="font-medium text-slate-100">默认使用本地安全中转</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                仅监听 127.0.0.1 随机端口，解决跨域与防盗链
              </div>
            </div>
            <input
              type="checkbox"
              checked={draft.useLocalRelay}
              onChange={(e) =>
                persistSettings({ ...draft, useLocalRelay: e.target.checked })
              }
              className="w-4 h-4 accent-[var(--accent)]"
            />
          </label>

          <div className="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/10">
            <div>
              <div className="font-medium text-slate-100">单源最大搜索页数</div>
              <div className="text-[11px] text-slate-400 mt-0.5">推荐 3–5 页（1–10）</div>
            </div>
            <input
              type="number"
              min={1}
              max={10}
              value={draft.maxSearchPages}
              onChange={(e) =>
                persistSettings({
                  ...draft,
                  maxSearchPages: Math.max(1, Math.min(10, Number(e.target.value) || 5)),
                })
              }
              className="w-16 h-8 px-2 rounded bg-surface-950 border border-white/15 text-center text-white"
            />
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/10">
            <div>
              <div className="font-medium text-slate-100">并发搜索线程数</div>
              <div className="text-[11px] text-slate-400 mt-0.5">本地 PC 可适当调高（4–32）</div>
            </div>
            <input
              type="number"
              min={4}
              max={32}
              value={draft.searchConcurrency}
              onChange={(e) =>
                persistSettings({
                  ...draft,
                  searchConcurrency: Math.max(4, Math.min(32, Number(e.target.value) || 16)),
                })
              }
              className="w-16 h-8 px-2 rounded bg-surface-950 border border-white/15 text-center text-white"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10 text-xs text-slate-400">
          <div>
            数据目录：<span className="text-slate-300">{runtime?.dataDir || '-'}</span>
            {stats && (
              <span className="ml-2">
                （数据库 {(stats.dbSizeBytes / 1024).toFixed(1)} KB · 记录 {stats.playRecords} · 收藏 {stats.favorites}）
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => api.openDataDir()}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              打开数据目录
            </button>
          </div>
        </div>
      </section>

      {/* 4. About & Upstream Attribution */}
      <section className="glass-panel rounded-2xl p-5 space-y-2 text-xs text-slate-300 leading-relaxed">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <Info className="w-4 h-4 text-cyan-300" />
          关于与原作者致谢
        </h2>
        <p>
          <b>VPSMoonTV Desktop</b> v{runtime?.version || '1.1.0'} — 基于 Tauri 2 + Rust 重构的 Windows 本地桌面端聚合播放器，彻底脱离 VPS / Docker / Redis。
        </p>
        <p className="text-slate-400">
          本项目基于{' '}
          <a
            href="https://github.com/MoonTechLab/LunaTV"
            target="_blank"
            rel="noreferrer"
            className="text-cyan-300 hover:underline"
          >
            MoonTechLab / LunaTV (MoonTV)
          </a>{' '}
          与 VPSMoonTV 衍生开发，遵循 <b>CC BY-NC-SA 4.0</b> 开源协议。仅提供聚合检索与本地播放框架，不内置、不存储任何受版权保护的视频资源；所有第三方订阅源均由用户自行配置。
        </p>
      </section>
    </div>
  );
}
