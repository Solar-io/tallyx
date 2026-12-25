'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { syncedAgo } from '@/components/sync/relayStatus';
import type { ListedDevice } from '@/lib/devsync/devices';

export const deviceLabel = (d: ListedDevice): string => d.name ?? `A device (${d.device.slice(0, 4)})`;

/** The devices of a library, by the names they gave themselves. Removing one frees its place. */
export function DeviceList({ devices, onRemove }: { devices: ListedDevice[]; onRemove: (device: string) => Promise<void> }) {
  const [asking, setAsking] = useState<ListedDevice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (d: ListedDevice) => {
    setBusy(d.device);
    try {
      await onRemove(d.device);
    } catch (e) {
      toast.error('The device could not be removed', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-1.5" data-testid="device-list">
      <h4 className="text-sm font-medium text-foreground">Devices</h4>
      <ul className="divide-y divide-border/60 rounded-md border border-border/60">
        {devices.map((d) => (
          <li key={d.device} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2" data-testid="device-row">
            <div className="min-w-0">
              <div className="truncate text-sm text-foreground">{deviceLabel(d)}{d.self && ' (this device)'}</div>
              <div className="text-muted-foreground" style={{ fontSize: '12px' }}>
                {d.self ? 'In use now' : `Last seen ${syncedAgo(d.seenAt * 1000, Date.now())}${d.pending > 0 ? ' · has changes still to pick up' : ''}`}
              </div>
            </div>
            {!d.self && (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setAsking(d)}>
                {busy === d.device && <Loader2 className="animate-spin" />}Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      <AlertDialog open={asking !== null} onOpenChange={(o) => { if (!o) setAsking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {asking ? deviceLabel(asking) : 'this device'}?</AlertDialogTitle>
            <AlertDialogDescription>
              It stops being waited for and its place is free. Its own tasks stay on it. It can join again if it still
              has the code. If it is lost, use Remove a lost device instead, which changes the key.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (asking) void remove(asking); }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
