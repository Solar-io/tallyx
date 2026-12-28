'use client';

import { SyncStatus, useEngineStatus } from '@/components/sync/SyncStatus';
import { useEffect, useRef, useState } from 'react';
import {
  Sun,
  Star,
  Calendar,
  List,
  ChevronLeft,
  ChevronRight,
  Bell,
  Settings,
  CheckCircle,
  Archive,
  Search,
  XCircle,
  Plus,
} from 'lucide-react';
import Link from 'next/link';
import { useUIStore, SMART_VIEWS } from '@/stores/uiStore';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from '@/components/ui/tooltip';
import { DraggableCategoryTree } from '@/components/categories/DraggableCategoryTree';
import { CreateCategoryDialog } from '@/components/categories/CreateCategoryDialog';
import { BackupPausedChip } from '@/components/backup/BackupPausedChip';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import { cn } from '@/lib/utils';
import { SETTINGS_HOME } from '@/lib/config/target';
import { useTaskCounts } from '@/hooks/useTasks';
import {
  useSidebarDurations,
  formatMinutes,
} from '@/hooks/useSidebarDurations';
import { useAccount, accountDisplay } from '@/hooks/useCurrentUser';

// Icon mapping
const iconMap: Record<string, React.ComponentType<{ className?: string }>> = {
  Sun,
  Star,
  Calendar,
  List,
  Bell,
  CheckCircle,
  Archive,
};

interface LeftSidebarProps {
  collapsed?: boolean;
  /** The pointer is over the header or the views, where a folded sidebar opens itself. */
  onHoverExpand?: () => void;
}

export function LeftSidebar({ collapsed, onHoverExpand }: LeftSidebarProps) {
  const {
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    currentView,
    setCurrentView,
    selectedCategoryId,
    setMobileActivePanel,
    searchQuery,
    setSearchQuery,
  } = useUIStore();

  const { data } = useTaskCounts([
    'today',
    'important',
    'planned',
    'reminders',
    'all',
    'completed',
  ]);
  const counts = (data || {}) as Record<string, number>;

  const { views: viewDurations } = useSidebarDurations();

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [createListOpen, setCreateListOpen] = useState(false);

  const account = useAccount();
  // Device mode: say where the library lives. Its sync health is the status line above.
  const { status: syncStatus } = useEngineStatus();
  const deviceSubtitle = account.status === 'app' && account.relay && !syncStatus.cloudOff ? (syncStatus.lanOnly ? 'Synced on the local network' : 'Synced between devices') : 'On this device';
  const { name, subtitle, initials } = accountDisplay(account, deviceSubtitle);

  const isMobile =
    typeof window !== 'undefined' && window.innerWidth < 768;

  const showCollapsed =
    collapsed !== undefined ? collapsed : isMobile ? false : sidebarCollapsed;

  useEffect(() => {
    const handleResize = () => {
      if (
        window.innerWidth >= 768 &&
        window.innerWidth < 1024 &&
        !sidebarCollapsed
      ) {
        setSidebarCollapsed(true);
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [sidebarCollapsed, setSidebarCollapsed]);

  useEffect(() => {
    const handler = () => searchInputRef.current?.focus();
    window.addEventListener('tallyx:focus-search', handler);
    return () => window.removeEventListener('tallyx:focus-search', handler);
  }, []);

  const handleViewSelect = (viewId: typeof currentView) => {
    setCurrentView(viewId);
    if (isMobile) {
      setMobileActivePanel('center');
    }
  };

  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex flex-col h-full">
        {/* Header. Hovering it or the views opens a folded sidebar; the footer does not, as that
            would move the theme button from under the pointer. */}
        <div
          onMouseEnter={onHoverExpand}
          className={cn(
            'flex items-center h-11 px-[13px] border-b border-sidebar-border',
            showCollapsed ? 'justify-center' : 'justify-between',
          )}
        >
          {!showCollapsed && (
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden
                className="inline-block"
                style={{
                  width: '12px',
                  height: '12px',
                  borderRadius: '3px',
                  background: 'var(--primary)',
                  boxShadow:
                    '0 0 0 2px color-mix(in oklch, var(--primary) 25%, transparent)',
                }}
              />
              <h1
                className="text-sidebar-foreground tracking-tight"
                style={{
                  fontFamily: "Georgia, 'Times New Roman', serif",
                  fontSize: '19px',
                  fontWeight: 300,
                  textTransform: 'lowercase',
                }}
              >
                tallyx
              </h1>
            </div>
          )}
          {!isMobile && (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={showCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="inline-flex items-center justify-center rounded-[5px] text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent/40 transition-colors"
              style={{ width: '22px', height: '22px' }}
            >
              {showCollapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
            </button>
          )}
        </div>

        {/* Sidebar search — prototype .sb-search-box: dark slate bg, 1px white-12% border, 6px radius, h=28 */}
        {!showCollapsed && (
          <div className="px-2.5 pt-1.5 pb-1">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-sidebar-foreground/60" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="search tasks"
                className={cn(
                  'sidebar-search w-full h-7 pl-8 pr-10 rounded-[6px] text-[12px] outline-none',
                  'border',
                  'text-sidebar-foreground placeholder:text-sidebar-foreground/85',
                )}
                style={{
                  fontFamily: 'var(--font-inter)',
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-sidebar-foreground/60 hover:text-sidebar-foreground"
                >
                  <XCircle className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 kbd-chip"
                  style={{ pointerEvents: 'none', color: 'var(--sidebar-foreground)' }}
                >
                  ⌘K
                </span>
              )}
            </div>
          </div>
        )}

        {/* Nav */}
        <nav className="flex-1 pt-1 pb-2 overflow-y-auto" onMouseEnter={onHoverExpand}>
          {/* Views section header */}
          {!showCollapsed && <SectionHeader label="VIEWS" />}

          <div className="space-y-0.5 px-1.5">
            {SMART_VIEWS.map((view) => {
              const Icon = iconMap[view.icon] || List;
              // Lists and views are mutually exclusive — a view is only
              // "active" when no list is selected.
              const isActive = !selectedCategoryId && currentView === view.id;
              const isCompletedBucket = view.id === 'completed';
              const mins = isCompletedBucket
                ? 0
                : viewDurations[view.id] ?? 0;

              if (showCollapsed) {
                return (
                  <Tooltip key={view.id}>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => handleViewSelect(view.id)}
                        className={cn(
                          'flex items-center justify-center w-full h-8 transition-colors rounded-[5px]',
                          isActive
                            ? 'sidebar-active'
                            : 'text-sidebar-foreground hover:bg-sidebar-accent/30',
                        )}
                      >
                        <Icon
                          className={cn(
                            'h-4 w-4',
                            isActive
                              ? 'sidebar-on-text'
                              : 'text-sidebar-foreground/70 opacity-65',
                          )}
                        />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">
                      {view.label}
                      {counts[view.id] !== undefined
                        ? ` ${counts[view.id]}`
                        : ''}
                    </TooltipContent>
                  </Tooltip>
                );
              }

              return (
                <button
                  key={view.id}
                  onClick={() => handleViewSelect(view.id)}
                  className={cn(
                    'flex items-center gap-2.5 w-full rounded-[5px] transition-colors text-[12.5px]',
                    isActive
                      ? 'sidebar-active'
                      : 'text-sidebar-foreground hover:bg-sidebar-accent/30',
                  )}
                  style={{
                    fontFamily: 'var(--font-inter)',
                    height: '28px',
                    padding: '0 10px',
                  }}
                  title={
                    mins > 0
                      ? `${view.label} · ${formatMinutes(mins)} to complete`
                      : view.label
                  }
                >
                  <Icon
                    className={cn(
                      'h-4 w-4',
                      isActive
                        ? 'sidebar-on-text'
                        : 'text-sidebar-foreground/70 opacity-65',
                    )}
                  />
                  <span className="flex-1 text-left truncate">
                    {view.label}
                  </span>
                  {counts[view.id] !== undefined && (
                    <span
                      className={cn(
                        'text-[10.5px] font-medium ml-auto',
                        isActive
                          ? 'sidebar-active-count'
                          : 'text-sidebar-foreground/85',
                      )}
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {counts[view.id]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Lists (categories) header with inline + button */}
          {!showCollapsed && (
            <div
              className="flex items-center justify-between px-3 mt-3 mb-1"
            >
              <span
                className="text-[9.5px] tracking-[0.1em] text-sidebar-foreground/85 uppercase"
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                LISTS
              </span>
              <button
                type="button"
                aria-label="New list"
                onClick={() => setCreateListOpen(true)}
                className="inline-flex items-center justify-center rounded-[4px] text-sidebar-foreground/60 hover:text-sidebar-foreground hover:bg-sidebar-accent/40 transition-colors"
                style={{ width: '18px', height: '18px' }}
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          )}

          <DraggableCategoryTree collapsed={showCollapsed} />
        </nav>

        {/* Footer */}
        <div className="border-t border-sidebar-border" style={{ padding: '8px 10px' }}>
          <div style={{ marginBottom: '6px' }}>
            <SyncStatus compact={showCollapsed} />
          </div>
          <BackupPausedChip collapsed={showCollapsed} />
          {showCollapsed ? (
            <div className="flex flex-col gap-1">
              <ThemeToggle className="text-sidebar-foreground/85 hover:text-sidebar-foreground hover:bg-sidebar-accent" />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link href={SETTINGS_HOME} aria-label="Settings">
                    <button
                      type="button"
                      className="inline-flex items-center justify-center rounded-[5px] text-sidebar-foreground/85 hover:text-sidebar-foreground hover:bg-sidebar-accent/40 transition-colors"
                      style={{ width: '28px', height: '28px' }}
                    >
                      <Settings className="h-3.5 w-3.5" />
                    </button>
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="right">Settings</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <div
              className="flex items-center"
              style={{ gap: '8px' }}
            >
              <div className="flex items-center min-w-0" style={{ gap: '9px', flex: 1 }}>
                <div
                  aria-hidden
                  className="flex-shrink-0 inline-flex items-center justify-center text-white"
                  style={{
                    width: '26px',
                    height: '26px',
                    borderRadius: '6px',
                    background: 'var(--primary)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: '10px',
                    fontWeight: 600,
                    letterSpacing: '0.02em',
                  }}
                >
                  {initials}
                </div>
                <div className="flex flex-col min-w-0" style={{ lineHeight: 1.2 }}>
                  <div
                    className="text-sidebar-foreground truncate"
                    style={{
                      fontFamily: 'var(--font-inter)',
                      fontSize: '12px',
                      fontWeight: 500,
                    }}
                  >
                    {name}
                  </div>
                  {subtitle && (
                    <div
                      className="text-sidebar-foreground/85 truncate"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '10px',
                      }}
                    >
                      {subtitle}
                    </div>
                  )}
                </div>
              </div>
              <ThemeToggle className="text-sidebar-foreground/85 hover:text-sidebar-foreground hover:bg-sidebar-accent w-7 h-7" />
              <Link href={SETTINGS_HOME} aria-label="Settings">
                <button
                  type="button"
                  className="inline-flex items-center justify-center rounded-[5px] text-sidebar-foreground/85 hover:text-sidebar-foreground hover:bg-sidebar-accent/40 transition-colors"
                  style={{ width: '28px', height: '28px' }}
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </Link>
            </div>
          )}
        </div>
      </div>

      <CreateCategoryDialog
        open={createListOpen}
        onOpenChange={setCreateListOpen}
      />
    </TooltipProvider>
  );
}

function SectionHeader({ label }: { label: string }) {
  return (
    <div className="px-3 mt-2 mb-1">
      <span
        className="text-[9.5px] tracking-[0.1em] text-sidebar-foreground/85 uppercase"
        style={{ fontFamily: 'var(--font-mono)' }}
      >
        {label}
      </span>
    </div>
  );
}
