'use client';

import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ThemePreset } from '@/types/theme';

interface PresetCardProps {
  preset: ThemePreset;
  isActive: boolean;
  onSelect: (id: string) => void;
}

// Key colors to show in the swatch preview
const SWATCH_KEYS = ['--background', '--primary', '--secondary', '--accent'] as const;

// Fallback swatches for the default preset (which has empty color maps)
const DEFAULT_SWATCH_FALLBACKS: Record<string, string> = {
  '--background': '#faf9f7',
  '--primary': '#171717',
  '--secondary': '#f5f5f4',
  '--accent': '#fefce8',
};

export function PresetCard({ preset, isActive, onSelect }: PresetCardProps) {
  // Use light mode colors for preview; fall back for default preset
  const colors = preset.colors.light;
  const isDefault = Object.keys(colors).length === 0;

  return (
    <button
      onClick={() => onSelect(preset.id)}
      className={cn(
        'relative flex flex-col gap-3 rounded-lg border bg-card p-4 text-left transition-all',
        'hover:border-primary/50 hover:shadow-md cursor-pointer',
        isActive && 'border-primary shadow-md ring-2 ring-primary/20',
      )}
    >
      {/* Active indicator */}
      {isActive && (
        <div className="absolute top-2 right-2 h-5 w-5 rounded-full bg-primary flex items-center justify-center">
          <Check className="h-3 w-3 text-primary-foreground" />
        </div>
      )}

      {/* Preset name */}
      <h3 className="font-medium text-sm">{preset.name}</h3>

      {/* Color swatches */}
      <div className="flex gap-2">
        {SWATCH_KEYS.map((key) => {
          const color = isDefault
            ? DEFAULT_SWATCH_FALLBACKS[key] || '#e5e5e5'
            : colors[key] || '#e5e5e5';
          return (
            <div
              key={key}
              className="h-8 w-8 rounded border border-border/50 shadow-sm"
              style={{ backgroundColor: color }}
              title={key}
            />
          );
        })}
      </div>

      {/* Description */}
      <p className="text-xs text-muted-foreground">{preset.description}</p>
    </button>
  );
}
