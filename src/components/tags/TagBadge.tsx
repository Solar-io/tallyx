'use client';

import { cn } from '@/lib/utils';
import { X } from 'lucide-react';

interface TagBadgeProps {
  name: string;
  color: string;
  count?: number;
  size?: 'sm' | 'md';
  removable?: boolean;
  onRemove?: () => void;
}

export function TagBadge({
  name,
  color,
  count,
  size = 'md',
  removable = false,
  onRemove,
}: TagBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-sm'
      )}
      style={{
        backgroundColor: `${color}20`,
        color: color,
      }}
    >
      {name}
      {count !== undefined && (
        <span className="opacity-70">({count})</span>
      )}
      {removable && onRemove && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="ml-1 hover:opacity-70"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}
