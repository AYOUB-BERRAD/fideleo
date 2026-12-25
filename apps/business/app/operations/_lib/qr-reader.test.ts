import QRCode from 'qrcode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQrReader } from './qr-reader';

const code = `FDC1-${'A'.repeat(26)}`;
const side = 660;

/** Dessine le QR en noir sur blanc, comme l'image RVBA rendue par un canvas. */
function qrPixels(value: string, width: number, height: number): Uint8ClampedArray {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const cell = Math.floor(Math.min(width, height) / (modules.size + 8));
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let row = 0; row < modules.size * cell; row++)
    for (let column = 0; column < modules.size * cell; column++)
      if (modules.get(Math.floor(row / cell), Math.floor(column / cell)))
        data.fill(
          0,
          ((row + 4 * cell) * width + column + 4 * cell) * 4,
          ((row + 4 * cell) * width + column + 4 * cell) * 4 + 3,
        );
  return data;
}

function installCanvas(value: string | null) {
  const drawImage = vi.fn();
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage,
        getImageData: (_x: number, _y: number, width: number, height: number) => ({
          width,
          height,
          data: value
            ? qrPixels(value, width, height)
            : new Uint8ClampedArray(width * height * 4).fill(255),
        }),
      }),
    }),
  });
  return drawImage;
}

const video = (width = side * 2, height = side) =>
  ({ videoWidth: width, videoHeight: height }) as HTMLVideoElement;

afterEach(() => vi.unstubAllGlobals());

describe('camera QR reader (FID-99)', () => {
  it('uses the native detector when the browser really reads QR codes', async () => {
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        static getSupportedFormats(): Promise<string[]> {
          return Promise.resolve(['qr_code']);
        }
        detect = async () => [{ rawValue: code }];
      },
    );
    await expect((await createQrReader())(video())).resolves.toBe(code);
  });

  it.each([
    ['without BarcodeDetector (iPhone, Firefox, Windows)', undefined],
    [
      'when BarcodeDetector reads no QR format',
      class {
        static getSupportedFormats(): Promise<string[]> {
          return Promise.resolve([]);
        }
      },
    ],
  ])('reads the QR in JavaScript %s', async (_label, detector) => {
    vi.stubGlobal('BarcodeDetector', detector);
    const drawImage = installCanvas(code);
    await expect((await createQrReader())(video())).resolves.toBe(code);
    expect(drawImage.mock.calls[0]?.slice(3)).toEqual([640, 320]);
  });

  it('waits for the first image and ignores a frame without a QR', async () => {
    vi.stubGlobal('BarcodeDetector', undefined);
    installCanvas(null);
    const read = await createQrReader();
    await expect(read(video(0, 0))).resolves.toBeNull();
    await expect(read(video())).resolves.toBeNull();
  });
});
