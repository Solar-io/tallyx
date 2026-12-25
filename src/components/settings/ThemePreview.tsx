'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface ThemePreviewProps {
  colors: Record<string, string>;
  className?: string;
}

/**
 * A miniature mockup of the Tallyx UI showing how theme colors would look.
 * Layout: sidebar (left) + content area (right) with task list items.
 * Colors are applied via inline CSS variables scoped to the preview container.
 */
export function ThemePreview({ colors, className }: ThemePreviewProps) {
  return (
    <div
      className={cn(
        'w-[280px] h-[180px] rounded-lg overflow-hidden border border-border/50',
        className,
      )}
      style={
        {
          '--preview-bg': colors['--background'] ?? '#faf9f7',
          '--preview-fg': colors['--foreground'] ?? '#171717',
          '--preview-card': colors['--card'] ?? '#ffffff',
          '--preview-card-fg': colors['--card-foreground'] ?? '#171717',
          '--preview-primary': colors['--primary'] ?? '#171717',
          '--preview-primary-fg': colors['--primary-foreground'] ?? '#ffffff',
          '--preview-secondary': colors['--secondary'] ?? '#f5f5f4',
          '--preview-secondary-fg':
            colors['--secondary-foreground'] ?? '#171717',
          '--preview-muted-fg': colors['--muted-foreground'] ?? '#78716c',
          '--preview-border': colors['--border'] ?? '#e5e5e4',
          '--preview-sidebar': colors['--sidebar'] ?? '#ffffff',
          '--preview-sidebar-fg':
            colors['--sidebar-foreground'] ?? '#171717',
          '--preview-sidebar-primary':
            colors['--sidebar-primary'] ?? '#171717',
          '--preview-sidebar-accent':
            colors['--sidebar-accent'] ?? '#fefce8',
          '--preview-sidebar-accent-fg':
            colors['--sidebar-accent-foreground'] ?? '#171717',
        } as React.CSSProperties
      }
    >
      <div className="flex h-full">
        {/* Sidebar mockup */}
        <div
          className="w-[64px] flex flex-col py-2 px-1.5 gap-1.5"
          style={{ backgroundColor: 'var(--preview-sidebar)' }}
        >
          {/* App icon area */}
          <div
            className="w-full h-5 rounded opacity-80 mb-1"
            style={{ backgroundColor: 'var(--preview-sidebar-primary)' }}
          />
          {/* Active nav item */}
          <div
            className="w-full h-4 rounded px-1"
            style={{
              backgroundColor: 'var(--preview-sidebar-accent)',
              color: 'var(--preview-sidebar-accent-fg)',
            }}
          >
            <div
              className="h-1.5 w-8 rounded mt-1.5"
              style={{
                backgroundColor: 'var(--preview-sidebar-accent-fg)',
                opacity: 0.7,
              }}
            />
          </div>
          {/* Inactive nav items */}
          {[1, 2, 3].map((i) => (
            <div key={i} className="w-full h-4 rounded px-1">
              <div
                className="h-1.5 w-7 rounded mt-1.5"
                style={{
                  backgroundColor: 'var(--preview-sidebar-fg)',
                  opacity: 0.3,
                }}
              />
            </div>
          ))}
        </div>

        {/* Main content area */}
        <div
          className="flex-1 flex flex-col p-2 gap-1.5"
          style={{ backgroundColor: 'var(--preview-bg)' }}
        >
          {/* Header / search bar */}
          <div className="flex items-center gap-1 mb-0.5">
            <div
              className="h-2 w-14 rounded"
              style={{
                backgroundColor: 'var(--preview-fg)',
                opacity: 0.7,
              }}
            />
            <div
              className="h-2 w-2 rounded-full ml-auto"
              style={{
                backgroundColor: 'var(--preview-muted-fg)',
                opacity: 0.5,
              }}
            />
          </div>

          {/* Task card items */}
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="rounded p-1.5 flex items-center gap-1.5"
              style={{
                backgroundColor: 'var(--preview-card)',
                border: `1px solid var(--preview-border)`,
              }}
            >
              {/* Checkbox circle */}
              <div
                className="h-3 w-3 rounded-full shrink-0"
                style={{
                  border: `1.5px solid var(--preview-primary)`,
                  backgroundColor:
                    i === 2 ? 'var(--preview-primary)' : 'var(--preview-card)',
                }}
              />
              {/* Task text lines */}
              <div className="flex-1 flex flex-col gap-0.5">
                <div
                  className="h-1.5 rounded"
                  style={{
                    width: i === 1 ? '80%' : i === 2 ? '60%' : '70%',
                    backgroundColor: 'var(--preview-card-fg)',
                    opacity: i === 2 ? 0.4 : 0.6,
                    textDecoration: i === 2 ? 'line-through' : 'none',
                  }}
                />
                <div
                  className="h-1 w-1/2 rounded"
                  style={{
                    backgroundColor: 'var(--preview-muted-fg)',
                    opacity: 0.3,
                  }}
                />
              </div>
            </div>
          ))}

          {/* Primary button */}
          <div className="flex gap-1.5 mt-auto">
            <div
              className="px-2 py-0.5 rounded text-[8px] font-medium"
              style={{
                backgroundColor: 'var(--preview-primary)',
                color: 'var(--preview-primary-fg)',
              }}
            >
              Add Task
            </div>
            <div
              className="px-2 py-0.5 rounded text-[8px] font-medium"
              style={{
                backgroundColor: 'var(--preview-secondary)',
                color: 'var(--preview-secondary-fg)',
              }}
            >
              Filter
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
