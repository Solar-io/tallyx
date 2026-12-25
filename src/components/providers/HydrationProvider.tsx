'use client';

import { useEffect, ReactNode } from 'react';
import { useUIStore } from '@/stores/uiStore';
import '@/stores/layoutStore'; // decides a new browser's starting layout as it loads: see seedLayout

/**
 * HydrationProvider: Explicitly rehydrates Zustand persisted state on client mount.
 *
 * In Next.js SSR environments, Zustand's persist middleware doesn't automatically
 * trigger rehydration on the client. This provider ensures that persisted state
 * (viewSettings, sidebar state, etc.) is loaded from localStorage on mount.
 *
 * Must be placed in the component tree before components that use useUIStore.
 */
export function HydrationProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    // Explicitly trigger Zustand persist rehydration
    // This loads persisted state from localStorage on the client
    useUIStore.persist.rehydrate();
  }, []);

  return <>{children}</>;
}
