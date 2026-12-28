import { useCallback, useRef, useState } from 'react';
import { BarcodeScanner } from 'react-barcode-scanner';
import 'react-barcode-scanner/polyfill';
import { AlertTriangle, CameraOff, RefreshCw, ShieldAlert } from 'lucide-react';

export interface BarcodeCameraProps {
  onDetected: (code: string) => void;
  active?: boolean;
  className?: string;
}

const SUPPORTED_FORMATS = ['upc_a', 'upc_e', 'ean_13', 'ean_8'];
const DUPLICATE_DEBOUNCE_MS = 2500;

function checkCameraSupport(): { supported: boolean; reason: 'insecure' | 'unavailable' | null } {
  if (typeof window === 'undefined') {
    return { supported: false, reason: 'unavailable' };
  }
  if (!window.isSecureContext) {
    return { supported: false, reason: 'insecure' };
  }
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return { supported: false, reason: 'unavailable' };
  }
  return { supported: true, reason: null };
}

function normalizeCameraError(err: unknown): string {
  if (err instanceof Error) {
    const name = err.name.toLowerCase();
    if (name.includes('notallowed') || name.includes('permission')) {
      return 'Camera access was denied. Allow camera permission in your browser settings and try again.';
    }
    if (name.includes('notfound')) {
      return 'No camera device was detected on this device.';
    }
    if (name.includes('notreadable')) {
      return 'The camera is already in use by another application.';
    }
    return err.message || 'Unable to start the camera.';
  }
  return 'Unable to start the camera.';
}

export function BarcodeCamera({ onDetected, active = true, className = '' }: BarcodeCameraProps) {
  const support = checkCameraSupport();
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const lastCodeRef = useRef<string>('');
  const lastDetectedAtRef = useRef<number>(0);

  const handleCapture = useCallback(
    (barcodes: Array<{ rawValue: string }>) => {
      const first = barcodes[0]?.rawValue?.trim();
      if (!first) return;

      const now = Date.now();
      if (first === lastCodeRef.current && now - lastDetectedAtRef.current < DUPLICATE_DEBOUNCE_MS) {
        return;
      }

      lastCodeRef.current = first;
      lastDetectedAtRef.current = now;
      onDetected(first);
    },
    [onDetected],
  );

  const handleError = useCallback((err: unknown) => {
    setCameraError(normalizeCameraError(err));
  }, []);

  const handleRetry = () => {
    setCameraError(null);
    lastCodeRef.current = '';
    lastDetectedAtRef.current = 0;
    setRetryKey((prev) => prev + 1);
  };

  if (!support.supported) {
    return (
      <div
        role="alert"
        className={`rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200 ${className}`}
      >
        <div className="flex items-start gap-3">
          {support.reason === 'insecure' ? (
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <CameraOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          )}
          <div className="space-y-1">
            <p className="font-medium">
              {support.reason === 'insecure'
                ? 'HTTPS is required for live camera scanning'
                : 'Camera scanning is not available in this browser'}
            </p>
            <p className="text-xs leading-relaxed text-amber-800/90 dark:text-amber-200/80">
              {support.reason === 'insecure'
                ? 'Browsers block camera access on plain HTTP origins (such as a LAN IP). Serve Ration over HTTPS through Nginx Proxy Manager TLS to enable live barcode scanning. You can still type a UPC/EAN barcode below or upload a nutrition label photo.'
                : 'This browser does not expose navigator.mediaDevices.getUserMedia. Use manual UPC/EAN entry below or upload a nutrition label photo instead.'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!active) {
    return null;
  }

  if (cameraError) {
    return (
      <div
        role="alert"
        className={`rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200 ${className}`}
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="font-medium">Camera Error</p>
            <p className="text-xs text-red-800 dark:text-red-200/80">{cameraError}</p>
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-800 transition-colors hover:bg-red-100 dark:border-red-800 dark:bg-zinc-900 dark:text-red-200 dark:hover:bg-red-950/60"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Camera</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative overflow-hidden rounded-lg border border-zinc-200 bg-zinc-950 dark:border-zinc-800 ${className}`}
    >
      <div className="aspect-[4/3] w-full">
        <BarcodeScanner
          key={retryKey}
          options={{ formats: SUPPORTED_FORMATS }}
          trackConstraints={{ facingMode: 'environment' }}
          onCapture={handleCapture}
          onError={handleError}
        />
      </div>
      {/* Framing reticle overlay */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="relative h-32 w-64 max-w-[80%] rounded-md border-2 border-emerald-400/80 shadow-[0_0_0_9999px_rgba(9,9,11,0.35)]">
          <div className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 bg-emerald-400/80" />
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-2 text-center">
        <span className="rounded-full bg-zinc-950/75 px-3 py-1 text-[11px] font-medium text-zinc-200">
          Align UPC or EAN barcode inside the frame
        </span>
      </div>
    </div>
  );
}
