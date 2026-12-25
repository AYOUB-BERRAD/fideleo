/**
 * Lecture d'un QR dans l'image de la caméra (FID-99).
 *
 * `BarcodeDetector` n'existe que dans Chrome sur Android et macOS : ni l'iPhone, ni l'iPad, ni
 * Firefox, ni Chrome sur Windows ne l'ont. Le lecteur JavaScript prend alors le relais ; il est
 * chargé seulement dans ce cas.
 */
export type QrReader = (video: HTMLVideoElement) => Promise<string | null>;

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?(): Promise<string[]>;
}

/** Côté maximal de l'image analysée : assez fin pour un QR, assez petit pour un vieux téléphone. */
const MAXIMUM_SIDE = 640;
/** Pause entre deux analyses JavaScript, pour ne pas bloquer l'écran de la caisse. */
const SCAN_INTERVAL_MS = 120;

export async function createQrReader(): Promise<QrReader> {
  return (await nativeReader()) ?? (await scriptReader());
}

async function nativeReader(): Promise<QrReader | null> {
  const constructor = (
    globalThis as typeof globalThis & { BarcodeDetector?: BarcodeDetectorConstructor }
  ).BarcodeDetector;
  if (!constructor) return null;
  try {
    // Certains Chrome déclarent l'API sans savoir lire aucun format.
    const formats = await constructor.getSupportedFormats?.();
    if (formats && !formats.includes('qr_code')) return null;
    const detector = new constructor({ formats: ['qr_code'] });
    return async (video) => (await detector.detect(video))[0]?.rawValue || null;
  } catch {
    return null;
  }
}

async function scriptReader(): Promise<QrReader> {
  const { default: decode } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('CAMERA_UNSUPPORTED');
  return async (video) => {
    await new Promise((resolve) => setTimeout(resolve, SCAN_INTERVAL_MS));
    const { videoWidth, videoHeight } = video;
    if (!videoWidth || !videoHeight) return null;
    const scale = Math.min(1, MAXIMUM_SIDE / Math.max(videoWidth, videoHeight));
    canvas.width = Math.round(videoWidth * scale);
    canvas.height = Math.round(videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return (
      decode(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data ||
      null
    );
  };
}
