import { useEffect, useState } from 'react';
import { IS_STATIC_TARGET } from '@/lib/config/target';
import { isDeviceMode } from '@/lib/localdb/device/mode';

/**
 * Can controls that call this app's API work? Never in the static build (it has no API routes),
 * and not in device mode. Read after mount: device mode depends on what this browser holds.
 */
export function useHasServer(): boolean {
  const [hasServer, setHasServer] = useState(!IS_STATIC_TARGET);
  useEffect(() => {
    setHasServer(!IS_STATIC_TARGET && !isDeviceMode());
  }, []);
  return hasServer;
}
