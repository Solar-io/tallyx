'use client';

import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ColorPickerInput } from './ColorPickerInput';
import { ThemePreview } from './ThemePreview';
import type {
  CustomTheme,
  ThemeColors,
  ThemePresetId,
} from '@/types/theme';
import { THEME_TOKEN_GROUPS, THEME_PRESET_IDS } from '@/types/theme';
import { THEME_PRESETS } from '@/lib/themes';

// Generate UUID v4 compatible with all browsers
function generateUUID(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Default fallback colors for when a preset has empty maps (default preset)
const DEFAULT_FALLBACK_LIGHT: ThemeColors = {
  '--background': '#faf9f7',
  '--foreground': '#171717',
  '--card': '#ffffff',
  '--card-foreground': '#171717',
  '--popover': '#ffffff',
  '--popover-foreground': '#171717',
  '--primary': '#171717',
  '--primary-foreground': '#faf9f7',
  '--secondary': '#f5f5f4',
  '--secondary-foreground': '#171717',
  '--muted': '#f5f5f4',
  '--muted-foreground': '#78716c',
  '--accent': '#fefce8',
  '--accent-foreground': '#171717',
  '--destructive': '#dc2626',
  '--destructive-foreground': '#fafafa',
  '--border': '#e5e5e4',
  '--input': '#e5e5e4',
  '--ring': '#171717',
  '--chart-1': '#e76e50',
  '--chart-2': '#2a9d90',
  '--chart-3': '#274754',
  '--chart-4': '#e8c468',
  '--chart-5': '#f4a462',
  '--sidebar': '#ffffff',
  '--sidebar-foreground': '#171717',
  '--sidebar-primary': '#171717',
  '--sidebar-primary-foreground': '#faf9f7',
  '--sidebar-accent': '#fefce8',
  '--sidebar-accent-foreground': '#171717',
  '--sidebar-border': '#e5e5e4',
  '--sidebar-ring': '#171717',
};

const DEFAULT_FALLBACK_DARK: ThemeColors = {
  '--background': '#0a0a0a',
  '--foreground': '#fafafa',
  '--card': '#0a0a0a',
  '--card-foreground': '#fafafa',
  '--popover': '#0a0a0a',
  '--popover-foreground': '#fafafa',
  '--primary': '#fafafa',
  '--primary-foreground': '#171717',
  '--secondary': '#262626',
  '--secondary-foreground': '#fafafa',
  '--muted': '#262626',
  '--muted-foreground': '#a3a3a3',
  '--accent': '#292524',
  '--accent-foreground': '#fafafa',
  '--destructive': '#7f1d1d',
  '--destructive-foreground': '#fef2f2',
  '--border': '#262626',
  '--input': '#262626',
  '--ring': '#d4d4d4',
  '--chart-1': '#e76e50',
  '--chart-2': '#2a9d90',
  '--chart-3': '#e8c468',
  '--chart-4': '#e690a0',
  '--chart-5': '#f4a462',
  '--sidebar': '#0a0a0a',
  '--sidebar-foreground': '#fafafa',
  '--sidebar-primary': '#fafafa',
  '--sidebar-primary-foreground': '#171717',
  '--sidebar-accent': '#292524',
  '--sidebar-accent-foreground': '#fafafa',
  '--sidebar-border': '#262626',
  '--sidebar-ring': '#d4d4d4',
};

function getPresetColors(
  presetId: ThemePresetId,
  mode: 'light' | 'dark',
): ThemeColors {
  const preset = THEME_PRESETS[presetId];
  const colors = mode === 'light' ? preset.colors.light : preset.colors.dark;
  // If empty (default preset), use fallback
  if (Object.keys(colors).length === 0) {
    return mode === 'light'
      ? { ...DEFAULT_FALLBACK_LIGHT }
      : { ...DEFAULT_FALLBACK_DARK };
  }
  return { ...colors };
}

interface ThemeBuilderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingTheme?: CustomTheme | null;
  onSave: (theme: CustomTheme) => void;
}

export function ThemeBuilderDialog({
  open,
  onOpenChange,
  existingTheme,
  onSave,
}: ThemeBuilderDialogProps) {
  const [themeName, setThemeName] = useState('');
  const [editingMode, setEditingMode] = useState<'light' | 'dark'>('light');
  const [lightColors, setLightColors] = useState<ThemeColors>({});
  const [darkColors, setDarkColors] = useState<ThemeColors>({});
  const [selectedPreset, setSelectedPreset] =
    useState<ThemePresetId>('default');

  // Initialize state when dialog opens or existingTheme changes
  useEffect(() => {
    if (open) {
      if (existingTheme) {
        // Editing mode - load existing theme
        setThemeName(existingTheme.name);
        setLightColors(existingTheme.light);
        setDarkColors(existingTheme.dark);
      } else {
        // Creation mode - initialize with default preset fallbacks
        setThemeName('');
        setLightColors(getPresetColors('default', 'light'));
        setDarkColors(getPresetColors('default', 'dark'));
      }
      setEditingMode('light');
      setSelectedPreset('default');
    }
  }, [open, existingTheme]);

  const handlePresetChange = (preset: ThemePresetId) => {
    setSelectedPreset(preset);
    // Copy ALL colors from the selected preset
    setLightColors(getPresetColors(preset, 'light'));
    setDarkColors(getPresetColors(preset, 'dark'));
  };

  const handleColorChange = (key: string, value: string) => {
    if (editingMode === 'light') {
      setLightColors((prev) => ({ ...prev, [key]: value }));
    } else {
      setDarkColors((prev) => ({ ...prev, [key]: value }));
    }
  };

  const handleSave = () => {
    // Validate theme name
    const trimmedName = themeName.trim();
    if (!trimmedName) {
      return;
    }

    const theme: CustomTheme = {
      id: existingTheme?.id || generateUUID(),
      name: trimmedName,
      light: lightColors,
      dark: darkColors,
      createdAt: existingTheme?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    onSave(theme);
    onOpenChange(false);
  };

  const handleCancel = () => {
    onOpenChange(false);
  };

  const currentColors = editingMode === 'light' ? lightColors : darkColors;
  const isNameEmpty = !themeName.trim();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>
            {existingTheme
              ? `Edit "${existingTheme.name}"`
              : 'Create Custom Theme'}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-hidden flex flex-col gap-6">
          {/* Theme Name Input */}
          <div className="space-y-2">
            <Label htmlFor="theme-name">Theme Name</Label>
            <Input
              id="theme-name"
              placeholder="Enter theme name"
              value={themeName}
              onChange={(e) => setThemeName(e.target.value)}
              className="max-w-md"
            />
          </div>

          {/* Mode Toggle and Preset Selector */}
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex gap-2">
              <Button
                variant={editingMode === 'light' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setEditingMode('light')}
              >
                Light
              </Button>
              <Button
                variant={editingMode === 'dark' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setEditingMode('dark')}
              >
                Dark
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Label htmlFor="preset-select" className="whitespace-nowrap">
                Start from:
              </Label>
              <Select
                value={selectedPreset}
                onValueChange={(v) =>
                  handlePresetChange(v as ThemePresetId)
                }
              >
                <SelectTrigger id="preset-select" className="w-[180px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {THEME_PRESET_IDS.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option.charAt(0).toUpperCase() + option.slice(1)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Color Sections - scrollable */}
          <div className="flex-1 overflow-y-auto pr-2 space-y-6">
            {Object.entries(THEME_TOKEN_GROUPS).map(([groupKey, group]) => (
              <div key={groupKey} className="space-y-3">
                <h3 className="text-sm font-medium text-foreground">
                  {group.label}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {group.tokens.map((token) => (
                    <div key={token.key}>
                      <ColorPickerInput
                        label={token.label}
                        value={currentColors[token.key] || '#000000'}
                        onChange={(value) =>
                          handleColorChange(token.key, value)
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Preview Section */}
          <div className="border-t pt-4">
            <h3 className="text-sm font-medium mb-3">Preview</h3>
            <ThemePreview colors={currentColors} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleCancel}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={isNameEmpty}>
            Save Theme
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
