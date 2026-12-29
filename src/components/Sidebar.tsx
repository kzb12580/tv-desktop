import {
  Bookmark,
  Cat,
  Clover,
  Film,
  Home,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Tv,
} from 'lucide-react';
import type { PageRoute } from '@/types';

interface SidebarProps {
  active: PageRoute;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNavigate: (route: PageRoute) => void;
  sourceCount: number;
  adultFilterEnabled: boolean;
}

const NAV_ITEMS: Array<{ id: PageRoute; label: string; icon: typeof Home }> = [
  { id: 'home', label: '首页', icon: Home },
  { id: 'search', label: '聚合搜索', icon: Search },
  { id: 'movie', label: '电影', icon: Film },
  { id: 'tv', label: '剧集', icon: Tv },
  { id: 'anime', label: '动漫', icon: Cat },
  { id: 'show', label: '综艺', icon: Clover },
  { id: 'library', label: '片单记录', icon: Bookmark },
  { id: 'settings', label: '设置与源', icon: Settings },
];

export default function Sidebar({
  active,
  collapsed,
  onToggleCollapse,
  onNavigate,
  sourceCount,
  adultFilterEnabled,
}: SidebarProps) {
  return (
    <aside
      className={`glass-sidebar flex flex-col h-full shrink-0 transition-all duration-200 ${
        collapsed ? 'w-[68px]' : 'w-[224px]'
      }`}
    >
      {/* Brand header */}
      <div className="h-16 px-3 flex items-center justify-between border-b border-white/5">
        {!collapsed && (
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/logo.png"
              alt="VPSMoonTV"
              className="w-8 h-8 rounded-lg shrink-0 object-contain"
            />
            <div className="min-w-0">
              <div className="font-semibold text-sm text-white truncate tracking-wide">
                VPSMoonTV
              </div>
              <div className="text-[10px] text-cyan-300/80 tracking-wider uppercase">
                Desktop · Rust
              </div>
            </div>
          </div>
        )}
        <button
          onClick={onToggleCollapse}
          title={collapsed ? '展开侧栏' : '收起侧栏'}
          className={`w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition ${
            collapsed ? 'mx-auto' : ''
          }`}
        >
          {collapsed ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeftClose className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-2.5 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id || (active === 'play' && item.id === 'search');
          return (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              title={collapsed ? item.label : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all ${
                collapsed ? 'justify-center px-0' : ''
              } ${
                isActive
                  ? 'bg-gradient-to-r from-cyan-500/20 to-indigo-500/20 text-white border border-cyan-400/25 shadow-sm shadow-cyan-500/10'
                  : 'text-slate-300/85 hover:text-white hover:bg-white/5 border border-transparent'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive ? 'text-cyan-300' : 'text-slate-400'
                }`}
              />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Bottom status badge */}
      {!collapsed && (
        <div className="p-3 border-t border-white/5 space-y-1.5 text-[11px] text-slate-400">
          <div className="flex items-center justify-between">
            <span>已接入源</span>
            <span className="text-slate-200 font-medium">{sourceCount} 个</span>
          </div>
          <div className="flex items-center justify-between">
            <span>成人过滤</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                adultFilterEnabled
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/25'
                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/25'
              }`}
            >
              {adultFilterEnabled ? '已开启' : '已关闭'}
            </span>
          </div>
        </div>
      )}
    </aside>
  );
}
