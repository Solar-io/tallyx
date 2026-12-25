import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AppearanceSettings } from '@/types/theme';
import { useThemeStore } from '@/stores/themeStore';
import { isDeviceMode } from '@/lib/localdb/device/mode';

const APPEARANCE_KEY = ['appearance-settings'];

export function useAppearanceQuery() {
  const query = useQuery<AppearanceSettings>({
    queryKey: APPEARANCE_KEY,
    enabled: !isDeviceMode(), // no server to load from in a device library
    queryFn: async () => {
      const res = await fetch('/api/settings/appearance');
      if (!res.ok) throw new Error('Failed to load appearance settings');
      return res.json();
    },
  });

  // TanStack Query v5 removed onSuccess from useQuery.
  // Use a useEffect to sync server data into the Zustand store.
  // Use getState() to avoid recreating the dependency on every render.
  useEffect(() => {
    if (query.data) {
      useThemeStore.getState().initFromServer(query.data);
    }
  }, [query.data]);

  return query;
}

export function useUpdateAppearance() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (settings: Partial<AppearanceSettings>) => {
      if (isDeviceMode()) return settings; // nothing to save to: the theme store keeps it on this device
      const res = await fetch('/api/settings/appearance', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      if (!res.ok) throw new Error('Failed to save appearance settings');
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: APPEARANCE_KEY });
    },
    onError: () => {
      toast.error('Failed to save appearance settings');
    },
  });
}
