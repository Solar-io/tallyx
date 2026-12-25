/**
 * Event Bus for UIStore
 *
 * Manages subscriptions and event dispatch for explicit state change notifications.
 * Designed to be used as a singleton alongside the Zustand store.
 */

import type {
  UIStoreEventType,
  UIStoreEventPayloads,
  UIStoreEventHandler,
  Unsubscribe,
} from '@/types';

type Listeners = {
  [E in UIStoreEventType]?: Set<UIStoreEventHandler<E>>;
};

interface EventHistoryEntry<T extends UIStoreEventType = UIStoreEventType> {
  event: T;
  payload: UIStoreEventPayloads[T];
  timestamp: number;
}

class UIStoreEventBus {
  private listeners: Listeners = {};
  private history: EventHistoryEntry[] = [];
  private maxHistorySize = 50;
  private loggingEnabled = process.env.NODE_ENV === 'development';

  /**
   * Subscribe to a specific event
   */
  subscribe<T extends UIStoreEventType>(
    event: T,
    handler: UIStoreEventHandler<T>
  ): Unsubscribe {
    if (!this.listeners[event]) {
      // Type assertion needed due to TypeScript discriminated union limitations
      this.listeners[event] = new Set() as Listeners[T];
    }

    // Type assertion needed due to TypeScript Set limitations
    (this.listeners[event] as Set<UIStoreEventHandler<T>>).add(handler);

    // Return unsubscribe function
    return () => {
      const eventListeners = this.listeners[event];
      if (eventListeners) {
        (eventListeners as Set<UIStoreEventHandler<T>>).delete(handler);
        if (eventListeners.size === 0) {
          delete this.listeners[event];
        }
      }
    };
  }

  /**
   * Emit an event to all subscribers
   */
  emit<T extends UIStoreEventType>(
    event: T,
    payload: UIStoreEventPayloads[T]
  ): void {
    // Log in development
    if (this.loggingEnabled) {
      console.log(`[EVENT] ${event}`, payload);
    }

    // Record in history
    this.history.push({
      event,
      payload,
      timestamp: Date.now(),
    });

    // Trim history if needed
    if (this.history.length > this.maxHistorySize) {
      this.history = this.history.slice(-this.maxHistorySize);
    }

    // Dispatch to listeners
    const eventListeners = this.listeners[event];
    if (eventListeners) {
      eventListeners.forEach((handler) => {
        try {
          (handler as UIStoreEventHandler<T>)(payload);
        } catch (error) {
          console.error(`[EVENT] Error in handler for ${event}:`, error);
        }
      });
    }
  }

  /**
   * Get event history for debugging
   */
  getHistory(): EventHistoryEntry[] {
    return [...this.history];
  }

  /**
   * Clear event history
   */
  clearHistory(): void {
    this.history = [];
  }

  /**
   * Enable/disable logging
   */
  setLogging(enabled: boolean): void {
    this.loggingEnabled = enabled;
  }

  /**
   * Get subscriber count for an event
   */
  getSubscriberCount(event: UIStoreEventType): number {
    return this.listeners[event]?.size ?? 0;
  }
}

// Singleton instance
export const uiEventBus = new UIStoreEventBus();
