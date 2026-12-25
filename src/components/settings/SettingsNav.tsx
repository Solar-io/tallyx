'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { User, Bell, Palette, Database, ScrollText, HardDrive, Import, LayoutList, Plug, Info, LifeBuoy } from 'lucide-react';
import { IS_STATIC_TARGET } from '@/lib/config/target';

const navItems = [
  {
    href: '/settings/profile',
    label: 'Profile',
    icon: User,
  },
  {
    href: '/settings/storage',
    label: 'Where your tasks live',
    icon: HardDrive,
  },
  {
    href: '/settings/notifications',
    label: 'Notifications',
    icon: Bell,
  },
  {
    href: '/settings/layout',
    label: 'Layout',
    icon: LayoutList,
  },
  {
    href: '/settings/appearance',
    label: 'Appearance',
    icon: Palette,
  },
  {
    href: '/settings/backup',
    label: 'Backup & Restore',
    icon: Database,
  },
  {
    href: '/settings/import',
    label: 'Import',
    icon: Import,
  },
  {
    href: '/settings/ai',
    label: 'Connect my AI',
    icon: Plug,
  },
  {
    href: '/settings/whats-new',
    label: "What's New",
    icon: ScrollText,
  },
  {
    href: '/settings/help',
    label: 'Help',
    icon: LifeBuoy,
  },
  {
    href: '/settings/about',
    label: 'About',
    icon: Info,
  },
];

export function SettingsNav() {
  const pathname = usePathname();
  // The profile page reads the signed-in account on a server; the static build has neither.
  const items = IS_STATIC_TARGET ? navItems.filter((i) => i.href !== '/settings/profile') : navItems;

  return (
    <nav className="flex flex-wrap gap-2 mb-6">
      {items.map((item) => {
        const Icon = item.icon;
        // The static build serves every page with a trailing slash.
        const isActive = pathname.replace(/\/+$/, '') === item.href;
        return (
          <Link key={item.href} href={item.href}>
            <span className={cn('ce-chip', isActive && 'is-on')}>
              <Icon className="h-3 w-3" />
              {item.label.toLowerCase()}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
