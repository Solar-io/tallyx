/**
 * React hook for subscribing to UIStore events
 *
 * Automatically handles cleanup on unmount and dependency changes.
 */

import { useEffect, useRef, useCallback } from 'react';
import { uiEventBus } from '@/lib/eventBus';
import type {
  UIStoreEventType,
  UIStoreEventPayloads,
  UIStoreEventHandler,
} from '@/types';

/**
 * Subscribe to a UIStore event with automatic cleanup
 *
 * @example
 * ```tsx
 * useStoreEvent('editContextChanged', ({ oldContext, newContext }) => {
 *   if (newContext?.taskId) {
 *     loadTaskDetails(newContext.taskId);
 *   }
 * });
 * ```
 */
export function useStoreEvent<T extends UIStoreEventType>(
  event: T,
  handler: UIStoreEventHandler<T>,
  deps: React.DependencyList = []
): void {
  // Use ref to always have latest handler without re-subscribing
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  // Stable callback that uses ref
  const stableHandler = useCallback((payload: UIStoreEventPayloads[T]) => {
    handlerRef.current(payload);
  }, []);

  useEffect(() => {
    const unsubscribe = uiEventBus.subscribe(event, stableHandler);
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event, stableHandler, ...deps]);
}

/**
 * Subscribe to multiple events with the same handler
 */
export function useStoreEvents<T extends UIStoreEventType>(
  events: T[],
  handler: (event: T, payload: UIStoreEventPayloads[T]) => void,
  deps: React.DependencyList = []
): void {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    const unsubscribes = events.map((event) =>
      uiEventBus.subscribe(event, (payload) => {
        handlerRef.current(event, payload);
      })
    );

    return () => {
      unsubscribes.forEach((unsub) => unsub());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(events), ...deps]);
}
