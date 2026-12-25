import { useSyncExternalStore } from 'react';
import { isDesktop } from '@/lib/desktop/bridge';

const never = () => () => {};

/** True in the Mac app. False in the prerendered page, so hydration matches. */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(never, isDesktop, () => false);
}
