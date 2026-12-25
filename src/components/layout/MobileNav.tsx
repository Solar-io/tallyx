'use client';

import { Home, ListTodo, Menu } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/uiStore';

type MobilePanel = 'left' | 'center' | 'right';

interface NavItem {
  panel: MobilePanel;
  icon: typeof Home;
  label: string;
}

const navItems: NavItem[] = [
  { panel: 'left', icon: Menu, label: 'Menu' },
  { panel: 'center', icon: ListTodo, label: 'Tasks' },
];

export function MobileNav() {
  const { mobileActivePanel, setMobileActivePanel } = useUIStore();

  return (
    <nav className="flex items-center justify-around border-t bg-background py-2 px-4 safe-area-pb">
      {navItems.map(({ panel, icon: Icon, label }) => {
        const isActive = mobileActivePanel === panel;

        return (
          <button
            key={panel}
            onClick={() => setMobileActivePanel(panel)}
            className={cn(
              'flex flex-col items-center gap-1 px-4 py-2 rounded-lg transition-colors',
              isActive && 'text-primary bg-primary/10',
              !isActive && 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Icon className="h-5 w-5" />
            <span className="text-xs font-medium">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
