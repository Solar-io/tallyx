'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from '@/components/ui/dialog';
import { useUIStore } from '@/stores/uiStore';
import { RightPanel } from './RightPanel';

/**
 * Task details when Settings > Layout keeps the panel hidden: a card over the list, there only
 * while a task is being edited. The list underneath never moves.
 */
export function TaskDetailsCard() {
  const open = useUIStore((s) => s.detailPanelOpen && s.editContext !== null);
  const closeDetailPanel = useUIStore((s) => s.closeDetailPanel);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) closeDetailPanel(); }}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault(); // focus the card, not its first button
            (e.currentTarget as HTMLElement).focus();
          }}
          className="fixed inset-y-3 right-3 z-50 w-[min(400px,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-border bg-card shadow-xl outline-none duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-right-4 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-reduce:animate-none"
        >
          <DialogTitle className="sr-only">Task details</DialogTitle>
          <RightPanel />
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}
