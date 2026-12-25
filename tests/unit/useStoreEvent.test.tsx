/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useStoreEvent } from '@/hooks/useStoreEvent';
import { uiEventBus } from '@/lib/eventBus';

describe('useStoreEvent', () => {
  beforeEach(() => {
    uiEventBus.clearHistory();
    uiEventBus.setLogging(false);
  });

  it('should subscribe to event on mount', () => {
    const handler = vi.fn();

    renderHook(() => useStoreEvent('editContextChanged', handler));

    expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(1);
  });

  it('should unsubscribe on unmount', () => {
    const handler = vi.fn();

    const { unmount } = renderHook(() => useStoreEvent('editContextChanged', handler));

    expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(1);

    unmount();

    expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(0);
  });

  it('should call handler when event is emitted', () => {
    const handler = vi.fn();

    renderHook(() => useStoreEvent('editContextChanged', handler));

    act(() => {
      uiEventBus.emit('editContextChanged', {
        oldContext: null,
        newContext: { type: 'parent', taskId: '123' },
      });
    });

    expect(handler).toHaveBeenCalledWith({
      oldContext: null,
      newContext: { type: 'parent', taskId: '123' },
    });
  });

  it('should use latest handler without re-subscribing', () => {
    let callCount = 0;
    const handler1 = vi.fn(() => { callCount += 1; });
    const handler2 = vi.fn(() => { callCount += 10; });

    const { rerender } = renderHook(
      ({ handler }) => useStoreEvent('editContextChanged', handler),
      { initialProps: { handler: handler1 } }
    );

    // Emit with first handler
    act(() => {
      uiEventBus.emit('editContextChanged', {
        oldContext: null,
        newContext: null,
      });
    });
    expect(callCount).toBe(1);

    // Update handler (shouldn't re-subscribe)
    rerender({ handler: handler2 });

    // Emit with second handler - should call handler2
    act(() => {
      uiEventBus.emit('editContextChanged', {
        oldContext: null,
        newContext: null,
      });
    });
    expect(callCount).toBe(11); // 1 + 10

    // Still only one subscriber
    expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(1);
  });
});
