const DEFAULT_MAX_DIMENSION = 1600;
const DEFAULT_QUALITY = 0.85;
const LARGE_IMAGE_BYTES = 1_000_000;

function isCanvasSupported(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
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

function loadHtmlImage(file: File): Promise<{ image: HTMLImageElement; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      reject(new Error('Image decoding is unavailable'));
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
    };

    img.onload = () => resolve({ image: img, cleanup });
    img.onerror = () => {
      cleanup();
      reject(new Error('Failed to decode image'));
    };
    img.src = objectUrl;
  });
}

function computeTargetDimensions(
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

/**
 * Resizes an image File to fit within maxDimension while preserving aspect ratio
 * and re-encoding as JPEG. Never upscales. Falls back to the original file if
 * canvas or image decoding is unavailable.
 */
export async function resizeImageForUpload(
  file: File,
  maxDimension: number = DEFAULT_MAX_DIMENSION,
  quality: number = DEFAULT_QUALITY,
): Promise<Blob> {
  if (!isCanvasSupported()) {
    return file;
  }

  let source: CanvasImageSource | null = null;
  let srcWidth = 0;
  let srcHeight = 0;
  let cleanup: (() => void) | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      let bitmap: ImageBitmap;
      if (file.size >= LARGE_IMAGE_BYTES) {
        try {
          bitmap = await createImageBitmap(file, {
            resizeWidth: maxDimension,
            resizeQuality: 'medium',
          });
        } catch {
          bitmap = await createImageBitmap(file);
        }
      } else {
        bitmap = await createImageBitmap(file);
      }
      source = bitmap;
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
      cleanup = () => {
        bitmap.close();
      };
    } else {
      const loaded = await loadHtmlImage(file);
      source = loaded.image;
      srcWidth = loaded.image.naturalWidth || loaded.image.width;
      srcHeight = loaded.image.naturalHeight || loaded.image.height;
      cleanup = loaded.cleanup;
    }

    if (!source || srcWidth <= 0 || srcHeight <= 0) {
      return file;
    }

    const target = computeTargetDimensions(srcWidth, srcHeight, maxDimension);
    canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.drawImage(source, 0, 0, target.width, target.height);

    const blob = await canvasToJpegBlob(canvas, quality);
    return blob ?? file;
  } catch {
    return file;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    cleanup?.();
  }
}
