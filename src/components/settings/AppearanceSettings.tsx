'use client';

import { useState, useCallback } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useThemeStore } from '@/stores/themeStore';
import { useAppearanceQuery, useUpdateAppearance } from '@/hooks/useAppearance';
import { useTheme } from '@/components/providers/ThemeProvider';
import { THEME_PRESETS } from '@/lib/themes';
import { THEME_PRESET_IDS } from '@/types/theme';
import type { ColorMode, ThemePresetId, CustomTheme, PriorityShading } from '@/types/theme';
import { ColorModeSelector } from './ColorModeSelector';
import { PresetCard } from './PresetCard';
import { ThemeCard } from './ThemeCard';
import { ThemeBuilderDialog } from './ThemeBuilderDialog';
import { PriorityShadingSettings } from './PriorityShadingSettings';

const MAX_CUSTOM_THEMES = 10;

export function AppearanceSettings() {
  // Fetch settings from server on mount
  useAppearanceQuery();

  const { setTheme: setNextTheme } = useTheme();
  const updateAppearance = useUpdateAppearance();

  // Theme store state
  const colorMode = useThemeStore((s) => s.colorMode);
  const activePreset = useThemeStore((s) => s.activePreset);
  const activeCustomThemeId = useThemeStore((s) => s.activeCustomThemeId);
  const customThemes = useThemeStore((s) => s.customThemes);
  const setColorMode = useThemeStore((s) => s.setColorMode);
  const setActivePreset = useThemeStore((s) => s.setActivePreset);
  const setActiveCustomTheme = useThemeStore((s) => s.setActiveCustomTheme);
  const addCustomTheme = useThemeStore((s) => s.addCustomTheme);
  const updateCustomTheme = useThemeStore((s) => s.updateCustomTheme);
  const deleteCustomTheme = useThemeStore((s) => s.deleteCustomTheme);

  // Dialog state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingTheme, setEditingTheme] = useState<CustomTheme | null>(null);

  // Handlers
  const handleColorModeChange = useCallback(
    (mode: ColorMode) => {
      setColorMode(mode);
      setNextTheme(mode);
      updateAppearance.mutate({ colorMode: mode });
    },
    [setColorMode, setNextTheme, updateAppearance],
  );

  const handlePresetSelect = useCallback(
    (id: string) => {
      const presetId = id as ThemePresetId;
      setActivePreset(presetId);
      updateAppearance.mutate({
        activePreset: presetId,
        activeCustomThemeId: null,
      });
    },
    [setActivePreset, updateAppearance],
  );

  const handleCustomThemeApply = useCallback(
    (themeId: string) => {
      setActiveCustomTheme(themeId);
      updateAppearance.mutate({ activeCustomThemeId: themeId });
    },
    [setActiveCustomTheme, updateAppearance],
  );

  const handleEditTheme = useCallback((theme: CustomTheme) => {
    setEditingTheme(theme);
    setBuilderOpen(true);
  }, []);

  const handleDeleteTheme = useCallback(
    (themeId: string) => {
      const wasActive = activeCustomThemeId === themeId;
      deleteCustomTheme(themeId);

      const updatedThemes = customThemes.filter((t) => t.id !== themeId);

      if (wasActive) {
        // Revert to default preset
        setActivePreset('default');
        updateAppearance.mutate({
          activePreset: 'default',
          activeCustomThemeId: null,
          customThemes: updatedThemes,
        });
      } else {
        updateAppearance.mutate({
          customThemes: updatedThemes,
        });
      }
    },
    [
      activeCustomThemeId,
      customThemes,
      deleteCustomTheme,
      setActivePreset,
      updateAppearance,
    ],
  );

  const handleCreateTheme = useCallback(() => {
    if (customThemes.length >= MAX_CUSTOM_THEMES) {
      return;
    }
    setEditingTheme(null);
    setBuilderOpen(true);
  }, [customThemes.length]);

  const handleSaveTheme = useCallback(
    (theme: CustomTheme) => {
      const isEditing = customThemes.some((t) => t.id === theme.id);

      if (isEditing) {
        updateCustomTheme(theme);
      } else {
        addCustomTheme(theme);
      }

      // Persist all custom themes to server
      const updatedThemes = isEditing
        ? customThemes.map((t) => (t.id === theme.id ? theme : t))
        : [...customThemes, theme];

      updateAppearance.mutate({
        customThemes: updatedThemes,
        activeCustomThemeId: theme.id,
      });

      // Also apply the saved theme
      setActiveCustomTheme(theme.id);
    },
    [
      customThemes,
      updateCustomTheme,
      addCustomTheme,
      updateAppearance,
      setActiveCustomTheme,
    ],
  );

  const handlePriorityShadingSave = useCallback(
    (priorityShading: PriorityShading) => {
      updateAppearance.mutate({ priorityShading });
    },
    [updateAppearance],
  );

  const isPresetActive =
    activeCustomThemeId === null || activeCustomThemeId === undefined;

  return (
    <div className="space-y-8">
      {/* Color Mode Section */}
      <section>
        <h2 className="text-lg font-semibold mb-3">Color Mode</h2>
        <ColorModeSelector value={colorMode} onChange={handleColorModeChange} />
      </section>

      {/* Theme Presets Section */}
      <section>
        <h2 className="text-lg font-semibold mb-3">Theme</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {THEME_PRESET_IDS.map((id) => (
            <PresetCard
              key={id}
              preset={THEME_PRESETS[id]}
              isActive={isPresetActive && activePreset === id}
              onSelect={handlePresetSelect}
            />
          ))}
        </div>
      </section>

      {/* Custom Themes Section */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-semibold">Custom Themes</h2>
          <Button
            onClick={handleCreateTheme}
            size="sm"
            disabled={customThemes.length >= MAX_CUSTOM_THEMES}
          >
            <Plus className="h-4 w-4 mr-1" /> Create Theme
          </Button>
        </div>

        {customThemes.length >= MAX_CUSTOM_THEMES && (
          <p className="text-sm text-muted-foreground mb-3">
            Maximum of {MAX_CUSTOM_THEMES} custom themes reached. Delete an
            existing theme to create a new one.
          </p>
        )}

        {customThemes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No custom themes yet. Create one to get started.
          </p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            {customThemes.map((theme) => (
              <ThemeCard
                key={theme.id}
                theme={theme}
                isActive={activeCustomThemeId === theme.id}
                onEdit={handleEditTheme}
                onDelete={handleDeleteTheme}
                onApply={handleCustomThemeApply}
              />
            ))}
          </div>
        )}
      </section>

      <PriorityShadingSettings onSave={handlePriorityShadingSave} />

      <ThemeBuilderDialog
        open={builderOpen}
        onOpenChange={setBuilderOpen}
        existingTheme={editingTheme}
        onSave={handleSaveTheme}
      />
    </div>
  );
}
