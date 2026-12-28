import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { AlertCircle, Camera, ImageUp, Loader2, Trash2 } from 'lucide-react';
import { ApiError } from '../api/client';
import { resizeImageForUpload } from '../utils/imageResize';
import { FoodThumbnail } from './FoodThumbnail';

export interface ImageUploadControlProps {
  imageUrl?: string | null;
  alt: string;
  kind?: 'food' | 'recipe';
  disabled?: boolean;
  disabledReason?: string;
  onUpload?: (blob: Blob) => Promise<void>;
  onRemove?: () => Promise<void>;
  onFileSelect?: (file: File | null) => void;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function ImageUploadControl({
  imageUrl,
  alt,
  kind = 'food',
  disabled = false,
  disabledReason,
  onUpload,
  onRemove,
  onFileSelect,
}: ImageUploadControlProps) {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  const clearLocalPreview = () => {
    setLocalPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || disabled) return;

    setError(null);

    if (onUpload) {
      setBusy(true);
      try {
        const resized = await resizeImageForUpload(file, 800, 0.82);
        await onUpload(resized);
        clearLocalPreview();
      } catch (err) {
        setError(getErrorMessage(err, 'Failed to upload image.'));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (onFileSelect) {
      const nextUrl = URL.createObjectURL(file);
      setLocalPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      onFileSelect(file);
    }
  };

  const handleRemove = async () => {
    if (disabled || busy) return;
    setError(null);

    if (onRemove) {
      setBusy(true);
      try {
        await onRemove();
        clearLocalPreview();
      } catch (err) {
        setError(getErrorMessage(err, 'Failed to remove image.'));
      } finally {
        setBusy(false);
      }
      return;
    }

    clearLocalPreview();
    onFileSelect?.(null);
  };

  const activePreviewUrl = localPreviewUrl ?? imageUrl ?? null;
  const controlsDisabled = disabled || busy;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative shrink-0">
          {localPreviewUrl ? (
            <div className="h-16 w-16 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800">
              <img
                src={localPreviewUrl}
                alt={alt}
                className="h-full w-full object-cover"
              />
            </div>
          ) : (
            <FoodThumbnail imageUrl={imageUrl} alt={alt} size="lg" kind={kind} />
          )}
          {busy && (
            <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-zinc-950/50">
              <Loader2 className="h-5 w-5 animate-spin text-white" />
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              disabled={controlsDisabled}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Camera className="h-3.5 w-3.5" />
              <span>Take Photo</span>
            </button>

            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              disabled={controlsDisabled}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <ImageUp className="h-3.5 w-3.5" />
              <span>Upload Image</span>
            </button>

            {activePreviewUrl && (onRemove || onFileSelect) && (
              <button
                type="button"
                onClick={() => void handleRemove()}
                disabled={controlsDisabled}
                aria-label="Remove photo"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>

          {disabled && disabledReason && (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{disabledReason}</p>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />
    </div>
  );
}
