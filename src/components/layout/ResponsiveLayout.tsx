'use client';

import { useState, useCallback, useEffect } from 'react';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useStoreEvent } from '@/hooks/useStoreEvent';
import { LeftSidebar } from './LeftSidebar';
import { CenterPanel } from './CenterPanel';
import { RightPanel } from './RightPanel';
import { MobileNav } from './MobileNav';
import { TaskDetailsCard } from './TaskDetailsCard';
import { useUIStore } from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';

type LayoutMode = 'mobile' | 'tablet' | 'desktop';

export function ResponsiveLayout() {
  const isMobile = useMediaQuery('(max-width: 767px)');
  const isTablet = useMediaQuery('(min-width: 768px) and (max-width: 1023px)');

  const { editContext, mobileActivePanel, setMobileActivePanel, sidebarCollapsed } = useUIStore();
  const details = useLayoutStore((s) => s.layout.details);

  // Transient hover state for sidebar auto-expand (not persisted)
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const effectiveCollapsed = sidebarCollapsed && !sidebarHovered;

  const handleMouseEnter = useCallback(() => {
    if (sidebarCollapsed) setSidebarHovered(true);
  }, [sidebarCollapsed]);

  const handleMouseLeave = useCallback(() => {
    setSidebarHovered(false);
  }, []);

  const layoutMode: LayoutMode = isMobile ? 'mobile' : isTablet ? 'tablet' : 'desktop';

  // EXPLICIT: Auto-switch to task panel when task is selected on mobile
  useStoreEvent('editContextChanged', (payload) => {
    if (isMobile && payload.newContext) {
      setMobileActivePanel('right');
    }
  });

  // Beside the list: on a click, or always. A tablet has no room to keep an empty panel open.
  // Hidden: never beside it; asking for a task opens a card over the list instead. (On a phone
  // the details are their own page, whatever is picked.)
  const detailsDocked = details !== 'hidden' && (editContext !== null || (details === 'always' && layoutMode === 'desktop'));

  // Sidebar, list and details do not fit a tablet together (the list would be 200px), so the
  // sidebar folds as the details open. It can still be opened again by hand.
  const squeezed = isTablet && detailsDocked;
  useEffect(() => {
    if (squeezed) useUIStore.getState().setSidebarCollapsed(true);
  }, [squeezed]);

  if (layoutMode === 'mobile') {
    return (
      <div className="flex flex-col h-[calc(100vh-var(--notice-h,0px))] bg-background">
        <div className="flex-1 overflow-hidden">
          {/* The sidebar's text is light: it needs the sidebar's own ground, as beside the list. */}
          {mobileActivePanel === 'left' && (
            <div className="h-full bg-sidebar">
              <LeftSidebar />
            </div>
          )}
          {mobileActivePanel === 'center' && (
            <div className="h-full">
              <CenterPanel />
            </div>
          )}
          {mobileActivePanel === 'right' && (
            <div className="h-full">
              <RightPanel />
            </div>
          )}
        </div>
        <MobileNav />
      </div>
    );
  }

  if (layoutMode === 'tablet') {
    return (
      // The detail panel slides in from past the right edge: clip it, or it raises scrollbars that move the
      // window across a layout breakpoint and rebuild the panel again and again.
      <div className="flex h-[calc(100vh-var(--notice-h,0px))] overflow-hidden bg-background">
        <aside
          className={`${effectiveCollapsed ? 'w-[54px]' : 'w-[248px]'} flex-shrink-0 flex flex-col transition-[width] duration-200 ease-in-out`}
          onMouseLeave={handleMouseLeave}
        >
          <div className="flex-1 min-h-0 bg-sidebar sidebar-shadow overflow-hidden">
            <LeftSidebar collapsed={effectiveCollapsed} onHoverExpand={handleMouseEnter} />
          </div>
        </aside>
        <div className="relative flex-1 flex overflow-hidden">
          <main className="flex-1 min-w-0">
            <CenterPanel />
          </main>
          {detailsDocked && (
            <aside className="w-80 flex-shrink-0 border-l border-[color-mix(in_oklch,var(--border)_55%,transparent)] panel-slide-in">
              <RightPanel />
            </aside>
          )}
        </div>
        {details === 'hidden' && <TaskDetailsCard />}
      </div>
    );
  }

  // Desktop layout - three panels
  return (
    <div className="flex h-[calc(100vh-var(--notice-h,0px))] overflow-hidden bg-background">
      <aside
        className={`${effectiveCollapsed ? 'w-[54px]' : 'w-[248px]'} flex-shrink-0 flex flex-col transition-[width] duration-200 ease-in-out`}
        onMouseLeave={handleMouseLeave}
      >
        <div className="flex-1 min-h-0 bg-sidebar sidebar-shadow overflow-hidden">
          <LeftSidebar collapsed={effectiveCollapsed} onHoverExpand={handleMouseEnter} />
        </div>
      </aside>
      <main className="flex-1 min-w-0 bg-background">
        <CenterPanel />
      </main>
      {detailsDocked && (
        <aside
          className="flex-shrink-0 border-l border-[color-mix(in_oklch,var(--border)_55%,transparent)] panel-slide-in"
          style={{ width: '360px' }}
        >
          <RightPanel />
        </aside>
      )}
      {details === 'hidden' && <TaskDetailsCard />}
    </div>
  );
}
