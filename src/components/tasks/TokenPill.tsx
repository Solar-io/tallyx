'use client';

import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface TokenPillProps {
  type: 'priority' | 'category' | 'dueDate' | 'reminder' | 'duration' | 'difficulty';
  value: string;        // Display value ("High", "Work", "Tomorrow")
  color?: string;       // Pill background color
  onRemove: () => void;
}

export function TokenPill({ type, value, color, onRemove }: TokenPillProps) {
  // Get default className based on type if no color provided
  const getTypeClassName = () => {
    switch (type) {
      case 'priority':
        return 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-400';
      case 'category':
        return 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-400';
      case 'dueDate':
        return 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300';
      case 'reminder':
        return 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-400';
      case 'duration':
        return 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-400';
      case 'difficulty':
        return 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400';
      default:
        return 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300';
    }
  };

  return (
    <span
      contentEditable={false}
      className={cn(
        'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium',
        'transition-all duration-150',
        'group/pill cursor-default select-none',
        !color && getTypeClassName()
      )}
      style={color ? {
        backgroundColor: `${color}15`,
        color: color,
      } : undefined}
    >
      <span>{value}</span>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onRemove();
        }}
        className={cn(
          'opacity-0 group-hover/pill:opacity-100',
          'transition-opacity duration-150',
          'hover:scale-110 active:scale-95',
          'focus:outline-none focus:ring-1 focus:ring-offset-1 rounded-full'
        )}
        tabIndex={-1}
      >
        <X className="w-3 h-3" />
      </button>
    </span>
  );
}
