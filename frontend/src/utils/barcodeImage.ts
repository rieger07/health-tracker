import 'react-barcode-scanner/polyfill';

const SUPPORTED_FORMATS = ['upc_a', 'upc_e', 'ean_13', 'ean_8'] as const;

interface DetectedBarcodeLike {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmap | HTMLImageElement): Promise<DetectedBarcodeLike[]>;
}

type BarcodeDetectorCtor = new (options?: { formats?: readonly string[] }) => BarcodeDetectorLike;

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  const ctor = (globalThis as unknown as { BarcodeDetector?: BarcodeDetectorCtor })
    .BarcodeDetector;
  return typeof ctor === 'function' ? ctor : null;
}

function loadHtmlImage(file: File): Promise<{ image: HTMLImageElement; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      reject(new Error('Image decoding is not available in this browser.'));
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
    };

    image.onload = () => resolve({ image, cleanup });
    image.onerror = () => {
      cleanup();
      reject(new Error('Could not decode the selected image file.'));
    };
    image.src = objectUrl;
  });
}

/**
 * Decodes the first supported UPC/EAN barcode from an uploaded image File.
 * Returns null if no barcode is detected. Throws if BarcodeDetector is unavailable.
 */
export async function decodeBarcodeFromImageFile(file: File): Promise<string | null> {
  const Detector = getBarcodeDetectorCtor();
  if (!Detector) {
    throw new Error(
      'Barcode image detection is not available in this browser. Enter the barcode digits manually instead.',
    );
  }

  let detector: BarcodeDetectorLike;
  try {
    detector = new Detector({ formats: [...SUPPORTED_FORMATS] });
  } catch {
    detector = new Detector();
  }

  let source: ImageBitmap | HTMLImageElement | null = null;
  let cleanup: (() => void) | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      source = bitmap;
      cleanup = () => {
        bitmap.close();
      };
    } else {
      const loaded = await loadHtmlImage(file);
      source = loaded.image;
      cleanup = loaded.cleanup;
    }

    const results = await detector.detect(source);
    for (const item of results) {
      const raw = item.rawValue?.trim();
      if (raw) {
        return raw;
      }
    }
    return null;
  } finally {
    cleanup?.();
  }
}
