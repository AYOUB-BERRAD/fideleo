import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserCameraSession } from './operations-console';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function fakeStream() {
  const stop = vi.fn();
  return {
    stream: { getTracks: () => [{ stop }] } as unknown as MediaStream,
    stop,
  };
}

function fakeVideo(play: () => Promise<void> = async () => {}) {
  return {
    srcObject: null,
    play: vi.fn(play),
  } as unknown as HTMLVideoElement;
}

function installBrowserFakes(input: {
  getUserMedia: () => Promise<MediaStream>;
  detect?: () => Promise<Array<{ rawValue?: string }>>;
}) {
  const detect = vi.fn(input.detect ?? (async () => []));
  const Detector = vi.fn(function (this: { detect: typeof detect }) {
    this.detect = detect;
  });
  let scheduled: FrameRequestCallback | null = null;
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(input.getUserMedia) } });
  vi.stubGlobal('BarcodeDetector', Detector);
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      scheduled = callback;
      return 1;
    }),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  return {
    detect,
    Detector,
    runScheduledFrame: () => scheduled?.(0),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('browser camera session cancellation', () => {
  it('stops a stream acquired after cancellation without attaching or scanning it', async () => {
    const acquisition = deferred<MediaStream>();
    const acquired = fakeStream();
    const browser = installBrowserFakes({ getUserMedia: () => acquisition.promise });
    const video = fakeVideo();
    const onCode = vi.fn();
    const session = createBrowserCameraSession();

    const starting = session.start(video, onCode);
    session.stop();
    acquisition.resolve(acquired.stream);
    await starting;

    expect(acquired.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(video.play).not.toHaveBeenCalled();
    expect(browser.Detector).not.toHaveBeenCalled();
    expect(onCode).not.toHaveBeenCalled();
  });

  it('stops and detaches a stream when cancellation happens during video.play', async () => {
    const playing = deferred<void>();
    const acquired = fakeStream();
    const browser = installBrowserFakes({ getUserMedia: async () => acquired.stream });
    const video = fakeVideo(() => playing.promise);
    const session = createBrowserCameraSession();

    const starting = session.start(video, vi.fn());
    await vi.waitFor(() => expect(video.play).toHaveBeenCalledOnce());
    session.stop();
    playing.resolve();
    await starting;

    expect(acquired.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(browser.Detector).not.toHaveBeenCalled();
  });

  it('ignores a QR result that resolves after the active session is stopped', async () => {
    const detection = deferred<Array<{ rawValue?: string }>>();
    const acquired = fakeStream();
    const browser = installBrowserFakes({
      getUserMedia: async () => acquired.stream,
      detect: () => detection.promise,
    });
    const video = fakeVideo();
    const onCode = vi.fn();
    const session = createBrowserCameraSession();

    await session.start(video, onCode);
    browser.runScheduledFrame();
    await vi.waitFor(() => expect(browser.detect).toHaveBeenCalledOnce());
    session.stop();
    detection.resolve([{ rawValue: 'stale-qr-token' }]);
    await detection.promise;
    await Promise.resolve();

    expect(acquired.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(onCode).not.toHaveBeenCalled();
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
  });
});
