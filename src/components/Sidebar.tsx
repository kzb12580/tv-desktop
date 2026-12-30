import {
  Bookmark,
  Cat,
  Clover,
  Film,
  Home,
  Palette,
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
  onOpenSkin: () => void;
  sourceCount: number;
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
  onOpenSkin,
  sourceCount,
}: SidebarProps) {
  return (
    <aside
      className={`glass-sidebar m-3 mr-0 rounded-2xl flex flex-col shrink-0 transition-[width] duration-200 ${
        collapsed ? 'w-[68px]' : 'w-[216px]'
      }`}
      style={{ transitionTimingFunction: 'var(--ease-ui)' }}
    >
      {/* Brand header */}
      <div className="h-16 px-3.5 flex items-center justify-between border-b border-white/[0.06]">
        {!collapsed && (
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/logo.png"
              alt="TV Desktop"
              className="w-8 h-8 rounded-xl shrink-0 object-contain ring-1 ring-white/15"
            />
            <span className="font-semibold text-[15px] text-white truncate tracking-tight">
              TV Desktop
            </span>
          </div>
        )}
        <button
          onClick={onToggleCollapse}
          title={collapsed ? '展开侧栏' : '收起侧栏'}
          className={`w-8 h-8 rounded-xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/[0.07] ${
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
          const isActive =
            active === item.id || (active === 'play' && item.id === 'search');
          return (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              title={collapsed ? item.label : undefined}
              className={`relative w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-medium transition-[background-color,color,border-color,box-shadow] duration-150 ${
                collapsed ? 'justify-center px-0' : ''
              } ${
                isActive
                  ? 'glass-control-active border'
                  : 'text-slate-300/80 hover:text-white hover:bg-white/[0.05] border border-transparent'
              }`}
            >
              {isActive && !collapsed && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-2.5 bottom-2.5 w-[2.5px] rounded-full"
                  style={{ background: 'var(--accent)' }}
                />
              )}
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive ? 'accent-text' : 'text-slate-400'
                }`}
              />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Bottom quick skin trigger & source count */}
      <div className="p-2.5 border-t border-white/[0.06] space-y-1.5">
        <button
          onClick={onOpenSkin}
          title="外观与换肤"
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl glass-control text-xs font-medium ${
            collapsed ? 'justify-center px-0' : ''
          }`}
        >
          <Palette className="w-4 h-4 accent-text shrink-0" />
          {!collapsed && (
            <span className="flex-1 text-left truncate">皮肤与毛玻璃</span>
          )}
        </button>

        {!collapsed && (
          <div className="px-3 pt-1 flex items-center justify-between text-[11px] text-slate-400 num-tabular">
            <span>可用视频源</span>
            <span className="text-slate-200 font-medium">{sourceCount} 个</span>
          </div>
        )}
      </div>
    </aside>
  );
}
