/**
 * True while an unsent report form is open. Whatever would replace the screen it is on waits, so
 * typed text is not lost.
 */
import { useSyncExternalStore } from 'react';

let held = false;
const listeners = new Set<() => void>();

export function setReportHold(value: boolean): void {
  held = value;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useReportHold(): boolean {
  return useSyncExternalStore(subscribe, () => held, () => false);
}
