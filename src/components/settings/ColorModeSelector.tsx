'use client';

import { Sun, Moon, Monitor } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ColorMode } from '@/types/theme';

interface ColorModeSelectorProps {
  value: ColorMode;
  onChange: (mode: ColorMode) => void;
}

const options = [
  { value: 'light' as const, label: 'Light', icon: Sun },
  { value: 'dark' as const, label: 'Dark', icon: Moon },
  { value: 'system' as const, label: 'System', icon: Monitor },
];

export function ColorModeSelector({ value, onChange }: ColorModeSelectorProps) {
  return (
    <div className="flex gap-2">
      {options.map(({ value: v, label, icon: Icon }) => (
        <Button
          key={v}
          variant={value === v ? 'default' : 'outline'}
          size="sm"
          onClick={() => onChange(v)}
          className="gap-2"
        >
          <Icon className="h-4 w-4" />
          {label}
        </Button>
      ))}
    </div>
  );
}
