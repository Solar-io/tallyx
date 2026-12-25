import { describe, it, expect, vi, beforeEach } from 'vitest';
import { uiEventBus } from '@/lib/eventBus';

describe('UIStoreEventBus', () => {
  beforeEach(() => {
    uiEventBus.clearHistory();
    uiEventBus.setLogging(false); // Disable console logs during tests
  });

  describe('subscribe', () => {
    it('should add a listener and return unsubscribe function', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('editContextChanged', handler);

      expect(typeof unsubscribe).toBe('function');
      expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(1);

      unsubscribe();
      expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(0);
    });

    it('should allow multiple subscriptions to same event', () => {
      const handler1 = vi.fn();
      const handler2 = vi.fn();

      const unsub1 = uiEventBus.subscribe('editContextChanged', handler1);
      const unsub2 = uiEventBus.subscribe('editContextChanged', handler2);

      expect(uiEventBus.getSubscriberCount('editContextChanged')).toBe(2);

      unsub1();
      unsub2();
    });
  });

  describe('emit', () => {
    it('should call all subscribers with payload', () => {
      const handler1 = vi.fn();
      const handler2 = vi.fn();

      uiEventBus.subscribe('editContextChanged', handler1);
      uiEventBus.subscribe('editContextChanged', handler2);

      const payload = {
        oldContext: null,
        newContext: { type: 'parent' as const, taskId: '123' },
      };

      uiEventBus.emit('editContextChanged', payload);

      expect(handler1).toHaveBeenCalledWith(payload);
      expect(handler2).toHaveBeenCalledWith(payload);
    });

    it('should not call unsubscribed handlers', () => {
      const handler = vi.fn();
      const unsubscribe = uiEventBus.subscribe('editContextChanged', handler);

      unsubscribe();

      uiEventBus.emit('editContextChanged', {
        oldContext: null,
        newContext: null,
      });

      expect(handler).not.toHaveBeenCalled();
    });

    it('should catch and log errors in handlers without stopping others', () => {
      const errorHandler = vi.fn(() => { throw new Error('Test error'); });
      const normalHandler = vi.fn();
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      uiEventBus.subscribe('editContextChanged', errorHandler);
      uiEventBus.subscribe('editContextChanged', normalHandler);

      uiEventBus.emit('editContextChanged', {
        oldContext: null,
        newContext: null,
      });

      expect(normalHandler).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();

      consoleSpy.mockRestore();
    });
  });

  describe('history', () => {
    it('should record events in history', () => {
      uiEventBus.emit('viewChanged', {
        oldView: 'all',
        newView: 'today',
      });

      const history = uiEventBus.getHistory();

      expect(history.length).toBe(1);
      expect(history[0].event).toBe('viewChanged');
      expect(history[0].payload).toEqual({
        oldView: 'all',
        newView: 'today',
      });
    });

    it('should limit history size', () => {
      // Emit 60 events (more than max 50)
      for (let i = 0; i < 60; i++) {
        uiEventBus.emit('viewChanged', {
          oldView: 'all',
          newView: 'today',
        });
      }

      const history = uiEventBus.getHistory();
      expect(history.length).toBe(50);
    });

    it('should clear history', () => {
      uiEventBus.emit('viewChanged', {
        oldView: 'all',
        newView: 'today',
      });

      uiEventBus.clearHistory();

      expect(uiEventBus.getHistory().length).toBe(0);
    });
  });

  describe('logging', () => {
    it('should enable/disable logging', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      uiEventBus.setLogging(true);
      uiEventBus.emit('viewChanged', {
        oldView: 'all',
        newView: 'today',
      });

      expect(consoleSpy).toHaveBeenCalled();

      consoleSpy.mockClear();

      uiEventBus.setLogging(false);
      uiEventBus.emit('viewChanged', {
        oldView: 'all',
        newView: 'today',
      });

      expect(consoleSpy).not.toHaveBeenCalled();

      consoleSpy.mockRestore();
    });
  });
});
