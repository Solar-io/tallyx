'use client';

import { logEvent } from '@/lib/log/appLog';
import { useEffect, useRef, useState } from 'react';
import { Camera, Loader2, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { isLoopbackHost, JoinCodeError, normalizeLanInput, RelayUrlError, validateLanUrl } from '@/lib/devsync/pairing';
import { beginJoin, JoinIncompleteError, type JoinOptions } from '@/lib/devsync/join';
import { finishJoin } from '@/lib/devsync/resumeJoin';
import { currentPageCrypto, syncContextProblem } from '@/lib/devsync/syncContext';
import { KEEP_OPEN } from '@/lib/devsync/joinStatus';
import { listDevices, removeListedDevice, type ListedDevice } from '@/lib/devsync/devices';
import { countOwnTasks } from '@/lib/localdb/device/samples';
import { DeviceList } from './DeviceList';
import { probeHost, refusedByHost } from './LocalNetworkOption';
import { getActiveLibraryId, setActiveLibrary } from '@/lib/localdb/device/meta';
import { withBasePath } from '@/lib/config/target';
import { checkJoinCode, effectiveRelayUrl, withLibraryDb } from './libraryActions';

/**
 * "I already use Tallyx" (B2_DESIGN section 3, "Join"). Enter, paste or scan the code; a code
 * that names a relay other than this app's own, or a local network host, shows that address and waits
 * for an explicit Continue, with bringing tasks unticked, every time; then the download runs, waiting for the other device to send the library, and the app
 * reloads into it. The library in use now is kept as it is (copy, never move), and its tasks come
 * along when the box stays ticked.
 */

type Step =
  | { s: 'enter' }
  | { s: 'confirm'; relayUrl?: string; lanUrl?: string; foreign: boolean }
  | { s: 'downloading'; tasks: number | null; waiting?: boolean }
  | { s: 'incomplete'; libraryId: string; reason: string; devices?: ListedDevice[] };

function codeErrorText(e: JoinCodeError): string {
  switch (e.reason) {
    case 'alphabet': return 'That code has a character a code cannot contain. Codes use only letters and digits.';
    case 'length': return 'That code is too short or too long. Check that all of it was copied.';
    case 'checksum': return 'That code does not check out. Look for a typo, or copy it again.';
    case 'format': return 'That is not a Tallyx pairing code.';
    case 'no-relay': return 'This code does not say where to sync, and this copy of Tallyx has no sync service set up.';
    case 'bad-relay': return `The address in this code cannot be used: ${e.message}.`;
    case 'bad-lan': return `That host address cannot be used: ${e.message}.`;
    default: return e.message;
  }
}

/** As the sync itself will ask: an answer this page is not allowed to read is no use to it. */
async function hostAnswersPage(url: string): Promise<boolean> {
  try {
    const space = url.startsWith('http:') && !isLoopbackHost(new URL(url).hostname) ? { targetAddressSpace: 'local' } : {};
    return (await fetch(`${url}/v1/info`, { cache: 'no-store', ...space } as RequestInit)).ok;
  } catch {
    return false;
  }
}

/** True where there is a camera to ask for. Browsers without BarcodeDetector (Safari) use the bundled reader. */
function canScan(): boolean {
  return typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export function JoinLibrary({
  ownRelayUrl,
  hostField = false,
  currentLibraryName,
  currentLibraryId,
  onJoined = () => window.location.assign(withBasePath('/')),
}: {
  ownRelayUrl: string | undefined;
  /** A web copy set up to sync with a host: offer to type the host's address. */
  hostField?: boolean;
  currentLibraryName?: string;
  currentLibraryId?: string;
  /** After the joined library became the active one. Default: reload into it. */
  onJoined?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [step, setStep] = useState<Step>({ s: 'enter' });
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanSupported, setScanSupported] = useState(false);
  // The code names no relay and this device has none: the download runs over the local network only.
  const [viaLan, setViaLan] = useState(false);

  // How many tasks of the person's own are here now, offered to come along.
  const [mine, setMine] = useState(0);
  const [bring, setBring] = useState(true);
  // The same choice for a code naming another relay or a local network host: off until the person says so.
  const [bringForeign, setBringForeign] = useState(false);

  useEffect(() => { setScanSupported(canScan()); }, []);
  useEffect(() => {
    if (!open || !currentLibraryId) return;
    let live = true;
    void withLibraryDb(currentLibraryId, (db) => countOwnTasks(db)).then((n) => { if (live) setMine(n); }).catch(() => {});
    return () => { live = false; };
  }, [open, currentLibraryId]);

  const reset = () => {
    setOpen(false);
    setCode('');
    setAddress('');
    setStep({ s: 'enter' });
    setError(null);
    setScanning(false);
  };

  // Whether to bring tasks is not here: `beginJoin` takes it once and stores it with the pending join.
  const typedHost = (): string | undefined =>
    hostField && address.trim() ? validateLanUrl(normalizeLanInput(address)) : undefined;

  const options = (confirmChange = false): JoinOptions => ({
    ownRelayUrl,
    confirmChange,
    onProgress: ({ tasks }) => setStep((cur) => (cur.s === 'downloading' ? { ...cur, tasks } : cur)),
    onWaiting: () => setStep((cur) => (cur.s === 'downloading' ? { ...cur, waiting: true } : cur)),
  });

  const download = async (libraryId: string) => {
    setStep({ s: 'downloading', tasks: null });
    try {
      await finishJoin(libraryId, options());
      onJoined();
    } catch (e) {
      logEvent('join-failed', { error: e });
      const reason = e instanceof JoinIncompleteError ? e.reason : e instanceof Error ? e.message : 'unknown error';
      setStep({ s: 'incomplete', libraryId, reason });
      // One device too many: show the list, so a place can be freed from here.
      if (e instanceof JoinIncompleteError && e.code === 'device_limit') {
        const devices = await withLibraryDb(libraryId, async (db) => listDevices(db, (await effectiveRelayUrl(db, ownRelayUrl))!)).catch(() => undefined);
        if (devices) setStep({ s: 'incomplete', libraryId, reason, devices });
      }
    }
  };

  const removeFor = async (libraryId: string, device: string) => {
    await withLibraryDb(libraryId, async (db) => removeListedDevice(db, (await effectiveRelayUrl(db, ownRelayUrl))!, device));
    await download(libraryId);
  };

  // `confirmed`: the person saw the full address of a different relay or host and clicked Continue.
  const join = async (confirmed = false, bringMine = bring) => {
    setError(null);
    setStep({ s: 'downloading', tasks: null });
    try {
      const begun = await beginJoin(code, { ...options(confirmed), hostUrl: typedHost(), bring: bringMine && mine > 0 });
      if (begun.kind === 'existing') {
        // This library is already on this device: switch to it instead of copying it again.
        if ((await getActiveLibraryId()) === begun.libraryId) {
          // Already in use here, so nothing reloads: say what changed.
          reset();
          if (begun.lanUrl) toast.success('Host added', { description: `${begun.lanUrl} is set for this library on this device.` });
          return;
        }
        await setActiveLibrary(begun.libraryId);
        onJoined();
        return;
      }
      await download(begun.libraryId);
    } catch (e) {
      setStep({ s: 'enter' });
      setError(e instanceof JoinCodeError ? codeErrorText(e) : e instanceof Error ? e.message : 'Joining failed');
    }
  };

  const submit = async () => {
    setError(null);
    if (!code.trim()) { setError('Enter the code shown on your other device.'); return; }
    const page = syncContextProblem(currentPageCrypto());
    if (page) { setError(page); return; }
    setChecking(true);
    try {
      const host = typedHost();
      const checked = await checkJoinCode(code, ownRelayUrl, host);
      // Before anything is written: from this click, which is when a browser may ask for permission.
      if (host) {
        try {
          await probeHost(host);
        } catch {
          setError(host.startsWith('https:') ? refusedByHost() : 'The host did not answer. Check the address and that it is on this network.');
          return;
        }
      }
      // No sync service and no address typed: the code's own host is all there is, so ask it now,
      // rather than offer a join this page cannot finish.
      if (!host && hostField && !checked.relayUrl && !ownRelayUrl && checked.lanUrl && !(await hostAnswersPage(checked.lanUrl))) {
        setError(`This web page cannot reach ${checked.lanUrl.replace(/^https?:\/\//, '')}, the address in the code. Enter the https address of the computer that hosts your library under Host address.`);
        return;
      }
      setViaLan(checked.relayUrl === undefined);
      setBringForeign(false);
      if (checked.confirm) setStep({ s: 'confirm', ...checked.confirm, foreign: checked.foreign });
      else await join();
    } catch (e) {
      setError(e instanceof JoinCodeError ? codeErrorText(e)
        : e instanceof RelayUrlError ? `That host address cannot be used: ${e.message}.`
        : e instanceof Error ? e.message : 'That code cannot be used');
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="rounded-md border border-border/60 px-4 py-3" data-testid="join-library" aria-labelledby="join-library-title">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 id="join-library-title" className="text-sm font-medium text-foreground">I already use Tallyx</h3>
          <p className="text-muted-foreground mt-0.5" style={{ fontSize: '13px' }}>
            Scan or paste the code from Add another device on the device that has your tasks. No email needed.
          </p>
        </div>
        {!open && (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Enter a code</Button>
        )}
      </div>

      {open && (
        <div className="mt-4 space-y-3 border-t border-border/60 pt-4">
          {step.s === 'enter' && (
            <form
              // The code is the library key: never let a submit put it in the URL.
              method="post"
              action="#"
              onSubmit={(e) => { e.preventDefault(); void submit(); }}
              className="space-y-3"
              autoComplete="off"
            >
              <div className="space-y-1.5">
                <label htmlFor="join-code" className="text-sm font-medium text-foreground">Code</label>
                <textarea
                  id="join-code"
                  autoFocus
                  name="join-code"
                  value={code}
                  onChange={(e) => { setCode(e.target.value); setError(null); }}
                  rows={3}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  placeholder="XXXX-XXXX-XXXX-…"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'join-code-error' : 'join-code-help'}
                  className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  style={{ fontFamily: 'var(--font-mono)', fontSize: '14px', letterSpacing: '0.04em' }}
                />
                {error ? (
                  <p id="join-code-error" className="text-sm text-destructive" role="alert">{error}</p>
                ) : (
                  <p id="join-code-help" className="text-muted-foreground" style={{ fontSize: '12px' }}>
                    Dashes, spaces and lower case are fine.
                  </p>
                )}
              </div>

              {hostField && (
                <div className="space-y-1.5">
                  <label htmlFor="join-host" className="block text-sm font-medium text-foreground">Host address (only if this page cannot use the code alone)</label>
                  <input
                    id="join-host"
                    value={address}
                    onChange={(e) => { setAddress(e.target.value); setError(null); }}
                    placeholder="https://tasks-host.example.com:8443"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  />
                  <p className="text-muted-foreground" style={{ fontSize: '12px' }}>
                    The https address of the computer that hosts your library. That computer must allow this page.
                  </p>
                </div>
              )}

              {scanning && <QrScanner onCode={(c) => { setCode(c); setScanning(false); }} onClose={() => setScanning(false)} />}

              <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
                {currentLibraryName ? `“${currentLibraryName}” stays on this device as a separate library.` : 'The library on this device stays here as a separate library.'}{' '}
                You can switch back to it here at any time.
              </p>

              {mine > 0 && (
                <label className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={bring} onChange={(e) => setBring(e.target.checked)} data-testid="join-bring" />
                  Bring the {mine} {mine === 1 ? 'task' : 'tasks'} on this device too
                </label>
              )}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={checking}>
                  {checking && <Loader2 className="animate-spin" />}Join
                </Button>
                {scanSupported && !scanning && (
                  <Button type="button" size="sm" variant="outline" onClick={() => setScanning(true)}>
                    <Camera />Scan QR code
                  </Button>
                )}
                <Button type="button" size="sm" variant="ghost" onClick={reset}>Cancel</Button>
              </div>
            </form>
          )}

          {step.s === 'confirm' && (
            <div className="space-y-3" data-testid="join-confirm-relay" role="alertdialog" aria-labelledby="join-confirm-title" aria-describedby="join-confirm-desc">
              <div className="rounded-md border border-amber-700/30 bg-amber-50 px-3 py-2.5 dark:border-amber-400/30 dark:bg-amber-950/30">
                <p id="join-confirm-title" className="flex items-start gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>
                    {step.relayUrl && <>This code syncs through <span data-testid="join-confirm-host" className="font-semibold break-all">{step.relayUrl}</span>.</>}
                    {step.relayUrl && step.lanUrl && ' '}
                    {step.lanUrl && <>This syncs through the host <span data-testid="join-confirm-lan" className="font-semibold">{step.lanUrl.replace(/^http:\/\//, '')}</span>.</>}
                  </span>
                </p>
                <p id="join-confirm-desc" className="mt-1 pl-6 text-amber-900/90 dark:text-amber-200/90" style={{ fontSize: '13px' }}>
                  {step.relayUrl && <>That is not the sync service this copy of Tallyx is set up with. Only continue if you set this up. Your tasks will sync through it from now on. </>}
                  {step.lanUrl && !step.relayUrl && !ownRelayUrl && <>This library will sync only through that host. </>}
                  {step.lanUrl && <>The host keeps a copy of your tasks and syncs with this device. {step.lanUrl.startsWith('http:') && 'The local connection is plain http and is not encrypted; '}Task contents are sealed before they leave this device.</>}
                </p>
              </div>
              {step.foreign && mine > 0 && (
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-sm text-foreground">
                    <input type="checkbox" checked={bringForeign} onChange={(e) => setBringForeign(e.target.checked)} data-testid="join-confirm-bring" />
                    Bring the {mine} {mine === 1 ? 'task' : 'tasks'} on this device too
                  </label>
                  <p className="text-muted-foreground" style={{ fontSize: '12px' }}>Whoever made this code can read what you bring.</p>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void join(true, step.foreign ? bringForeign : bring)}>Continue</Button>
                <Button size="sm" variant="ghost" onClick={() => setStep({ s: 'enter' })}>Cancel</Button>
              </div>
            </div>
          )}

          {step.s === 'downloading' && (
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-sm text-foreground" role="status" data-testid="join-progress">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
                {step.waiting
                  ? `${KEEP_OPEN}. It is sending your tasks here.`
                  : step.tasks === null ? (viaLan ? 'Connecting over the local network…' : 'Connecting…') : `Downloading your library (${step.tasks} ${step.tasks === 1 ? 'task' : 'tasks'})`}
              </p>
              {step.waiting && (
                <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
                  You can leave this page. It carries on, also after Tallyx is closed and opened again.
                </p>
              )}
            </div>
          )}

          {step.s === 'incomplete' && (
            <div className="space-y-3" role="alert">
              <p className="text-sm text-foreground">
                The download stopped before it finished ({step.reason}). The library you were using is still in use,
                and the download picks up where it left off next time you open Tallyx.
              </p>
              {step.devices && <DeviceList devices={step.devices} onRemove={(d) => removeFor(step.libraryId, d)} />}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void download(step.libraryId)}>Try again</Button>
                <Button size="sm" variant="ghost" onClick={reset}>Close</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

interface DetectedBarcode { rawValue: string }
interface BarcodeDetectorLike { detect(source: CanvasImageSource): Promise<DetectedBarcode[]> }
type BarcodeDetectorCtor = new (o: { formats: string[] }) => BarcodeDetectorLike;

/** Reads one QR code from a video frame: the browser's own detector, else the bundled jsQR. */
async function frameReader(): Promise<(el: HTMLVideoElement) => Promise<string | undefined>> {
  const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (Detector) {
    const detector = new Detector({ formats: ['qr_code'] });
    return async (el) => (await detector.detect(el)).find((b) => b.rawValue.trim())?.rawValue;
  }
  const jsQR = (await import('@/vendor/devsync/jsqr.js')).default;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (el) => {
    const width = el.videoWidth;
    const height = el.videoHeight;
    if (!width || !height) return undefined;
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(el, 0, 0, width, height);
    return jsQR(ctx.getImageData(0, 0, width, height).data, width, height)?.data;
  };
}

/** Camera preview that reads one QR code, then stops the camera. */
function QrScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const found = useRef(onCode);
  found.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let done = false;
    const stop = () => {
      done = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (done) { stop(); return; }
        const el = video.current!;
        el.srcObject = stream;
        await el.play();
        const read = await frameReader();
        if (done) return;
        timer = setInterval(() => {
          if (done || el.readyState < 2) return;
          void read(el).then((text) => {
            if (text?.trim() && !done) { stop(); found.current(text.trim()); }
          }).catch(() => {});
        }, 250);
      } catch {
        setError('The camera is not available. Type or paste the code instead.');
      }
    })();
    return stop;
  }, []);

  return (
    <div className="space-y-2">
      {error ? (
        <p className="text-sm text-destructive" role="alert">{error}</p>
      ) : (
        <video ref={video} muted playsInline aria-label="Camera preview for scanning the QR code" className="w-full max-w-xs rounded-md border border-border/60 bg-black" />
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>Stop scanning</Button>
    </div>
  );
}
