import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, ImageUp, Loader2, RefreshCw, X } from 'lucide-react';

export interface LabelCameraModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCapture: (blob: Blob) => void;
  onUploadFallback?: () => void;
  title?: string;
}

const MAX_CAPTURE_DIMENSION = 1600;
const CAPTURE_JPEG_QUALITY = 0.85;

function scaleDimensions(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= 0 || longest <= maxDimension) {
    return { width, height };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    } catch {
      resolve(null);
    }
  });
}

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore track stop errors during teardown.
    }
  }
}

function describeCameraError(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name ?? '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Camera permission was denied. Allow camera access in your browser settings or upload an image instead.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No camera was found on this device. Upload an image instead.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'The camera is busy or could not be started. Close other apps using the camera and retry, or upload an image instead.';
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Could not access the camera. Retry or upload an image instead.';
}

export function LabelCameraModal({
  isOpen,
  onClose,
  onCapture,
  onUploadFallback,
  title = 'Scan Nutrition Label',
}: LabelCameraModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [status, setStatus] = useState<'starting' | 'ready' | 'error'>('starting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const releaseStream = useCallback(() => {
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleClose = useCallback(() => {
    releaseStream();
    onClose();
  }, [onClose, releaseStream]);

  const handleUploadFallback = useCallback(() => {
    releaseStream();
    if (onUploadFallback) {
      onUploadFallback();
    } else {
      onClose();
    }
  }, [onClose, onUploadFallback, releaseStream]);

  useEffect(() => {
    if (!isOpen) {
      releaseStream();
      setCapturing(false);
      setErrorMessage(null);
      setStatus('starting');
      return;
    }

    let cancelled = false;
    setStatus('starting');
    setErrorMessage(null);
    setCapturing(false);

    if (typeof window === 'undefined' || !window.isSecureContext) {
      setStatus('error');
      setErrorMessage(
        'Live camera access requires HTTPS (a secure context). Open Ration over HTTPS or upload an image instead.',
      );
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setStatus('error');
      setErrorMessage(
        'Your browser does not support live camera capture. Upload an image instead.',
      );
      return;
    }

    const startCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1600 },
            height: { ideal: 1200 },
          },
          audio: false,
        });

        if (cancelled) {
          stopMediaStream(stream);
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          releaseStream();
          setStatus('error');
          setErrorMessage('Camera preview failed to initialize. Please retry.');
          return;
        }

        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // Some mobile browsers resolve play asynchronously once metadata arrives.
        }

        if (cancelled) {
          releaseStream();
          return;
        }

        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        releaseStream();
        setStatus('error');
        setErrorMessage(describeCameraError(err));
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      releaseStream();
    };
  }, [isOpen, retryNonce, releaseStream]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose]);

  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || capturing || status !== 'ready') {
      return;
    }

    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    if (videoWidth <= 0 || videoHeight <= 0) {
      setErrorMessage('Camera frame is not ready yet. Wait a moment and try again.');
      return;
    }

    setCapturing(true);
    setErrorMessage(null);
    let canvas: HTMLCanvasElement | null = null;

    try {
      const target = scaleDimensions(videoWidth, videoHeight, MAX_CAPTURE_DIMENSION);
      canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not initialize image capture canvas.');
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(video, 0, 0, target.width, target.height);

      const blob = await canvasToJpegBlob(canvas, CAPTURE_JPEG_QUALITY);
      if (!blob) {
        throw new Error('Failed to capture photo from camera. Please try again.');
      }

      releaseStream();
      onCapture(blob);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to capture photo.');
      setCapturing(false);
    } finally {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  };

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/95 text-zinc-100"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Camera className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
        </div>
        <button
          type="button"
          onClick={handleClose}
          className="flex h-8 w-8 items-center justify-center rounded-md border border-zinc-700 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white"
          aria-label="Close camera"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={[
            'h-full w-full object-cover',
            status === 'error' ? 'hidden' : 'block',
          ].join(' ')}
        />

        {/* Framing guide */}
        {status === 'ready' && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
            <div className="relative h-full max-h-[68vh] w-full max-w-md rounded-lg border-2 border-emerald-400/75 shadow-[0_0_0_9999px_rgba(9,9,11,0.45)]">
              <div className="absolute -left-0.5 -top-0.5 h-6 w-6 rounded-tl-lg border-l-4 border-t-4 border-emerald-400" />
              <div className="absolute -right-0.5 -top-0.5 h-6 w-6 rounded-tr-lg border-r-4 border-t-4 border-emerald-400" />
              <div className="absolute -bottom-0.5 -left-0.5 h-6 w-6 rounded-bl-lg border-b-4 border-l-4 border-emerald-400" />
              <div className="absolute -bottom-0.5 -right-0.5 h-6 w-6 rounded-br-lg border-b-4 border-r-4 border-emerald-400" />
            </div>
            <p className="mt-4 rounded-md bg-zinc-950/80 px-3 py-1 text-center text-xs font-medium text-zinc-200">
              Align the Nutrition Facts panel inside the frame
            </p>
          </div>
        )}

        {/* Starting state */}
        {status === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-950/80 text-sm text-zinc-300">
            <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
            <span>Starting camera…</span>
          </div>
        )}

        {/* Error state */}
        {status === 'error' && (
          <div className="mx-4 max-w-sm rounded-lg border border-red-900/70 bg-zinc-900 p-5 text-center">
            <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-red-800/60 bg-red-950/60 text-red-300">
              <AlertCircle className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-zinc-100">Camera unavailable</p>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {errorMessage ?? 'Unable to open camera.'}
            </p>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-center">
              <button
                type="button"
                onClick={() => setRetryNonce((prev) => prev + 1)}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 transition-colors hover:bg-zinc-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Retry Camera</span>
              </button>
              {onUploadFallback && (
                <button
                  type="button"
                  onClick={handleUploadFallback}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-700"
                >
                  <ImageUp className="h-3.5 w-3.5" />
                  <span>Upload Image Instead</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Transient capture error */}
      {status === 'ready' && errorMessage && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-t border-red-900/60 bg-red-950/70 px-4 py-2 text-xs text-red-200"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Footer Actions */}
      <div className="safe-pb flex shrink-0 items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-950 px-4 py-3">
        <button
          type="button"
          onClick={handleClose}
          className="rounded-md border border-zinc-700 px-3.5 py-2 text-sm font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white"
        >
          Cancel
        </button>

        <div className="flex items-center gap-2">
          {onUploadFallback && (
            <button
              type="button"
              onClick={handleUploadFallback}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
            >
              <ImageUp className="h-4 w-4" />
              <span className="hidden sm:inline">Upload Image</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCapture()}
            disabled={status !== 'ready' || capturing}
            className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {capturing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            <span>{capturing ? 'Capturing…' : 'Capture Photo'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
