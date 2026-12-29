/**
 * DEC-103: Attach → Camera or Gallery / Files. Phones use their own camera app; computers record in
 * the dialog. The camera and the recorder are test doubles (jsdom has neither).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MediaAttachButton } from '@/components/erp';
import { DialogProvider } from '@/components/ui';
import { cameraErrorMessage, captureFileName, clock, hasNativeCamera } from '@/lib/media/camera';

const nav = (userAgent: string, maxTouchPoints = 0) =>
  ({ userAgent, maxTouchPoints }) as unknown as Navigator;

class FakeTrack extends EventTarget {
  stop = vi.fn();
  getSettings = () => ({ deviceId: 'cam-1' });
}

class FakeRecorder {
  static isTypeSupported = (t: string) => t.startsWith('video/mp4');
  static last: FakeRecorder | null = null;
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeRecorder.last = this;
  }
  /** What the encoder delivers right after the start: with or without a picture track. */
  static firstChunk = 'ftyp moov vide';
  start() {
    this.state = 'recording';
    setTimeout(() => this.ondataavailable?.({ data: new Blob([FakeRecorder.firstChunk]) }), 0);
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['mp4-data']) });
    this.onstop?.();
  }
}

let track: FakeTrack;
const getUserMedia = vi.fn();

function mount(maxBytes?: number) {
  const onFiles = vi.fn<(files: File[]) => void>();
  render(
    <DialogProvider>
      <MediaAttachButton
        kind="video"
        label="Attach video"
        accept="video/mp4"
        maxBytes={maxBytes}
        onFiles={onFiles}
        cameraTestId="native"
        fileTestId="gallery"
      />
    </DialogProvider>,
  );
  return onFiles;
}
const openCameraDialog = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Attach video' }));
  fireEvent.click(screen.getByTestId('attach-camera'));
  const dialog = await screen.findByTestId('camera-dialog');
  await waitFor(() => {
    expect(getUserMedia).toHaveBeenCalled();
  });
  return dialog;
};
/** The first camera picture arrives (jsdom plays nothing by itself). */
const firstPicture = () => {
  fireEvent.loadedData(screen.getByLabelText('Live camera picture'));
};

beforeEach(() => {
  track = new FakeTrack();
  FakeRecorder.firstChunk = 'ftyp moov vide';
  getUserMedia.mockReset();
  getUserMedia.mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices: () => Promise.resolve([]) },
  });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('camera helpers', () => {
  it('uses the native camera on phones and tablets only', () => {
    expect(hasNativeCamera(nav('Mozilla/5.0 (Linux; Android 15; Pixel 7) Chrome/140'))).toBe(true);
    expect(hasNativeCamera(nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)'))).toBe(true);
    expect(hasNativeCamera(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 5))).toBe(true); // iPad
    expect(hasNativeCamera(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 0))).toBe(false);
    expect(hasNativeCamera(nav('Mozilla/5.0 (Windows NT 10.0; Win64)', 10))).toBe(false);
  });
  it('names files with an extension the server accepts', () => {
    const at = new Date(2026, 11, 29, 9, 5, 7);
    expect(captureFileName('video', at)).toBe('video-20261229-090507.mp4');
    expect(captureFileName('image', at)).toBe('photo-20261229-090507.jpg');
    expect(clock(75.9)).toBe('01:15');
  });
  it('explains a blocked and a busy camera', () => {
    expect(cameraErrorMessage(new DOMException('x', 'NotAllowedError'))).toMatch(/blocked/);
    expect(cameraErrorMessage(new DOMException('x', 'NotReadableError'))).toMatch(
      /another program/,
    );
  });
});

describe('MediaAttachButton', () => {
  it('offers Camera and Gallery / Files; the gallery opens the file input', () => {
    const onFiles = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Attach video' }));
    expect(screen.getByTestId('attach-camera')).toBeVisible();
    const click = vi.spyOn(screen.getByTestId('gallery'), 'click');
    fireEvent.click(screen.getByTestId('attach-gallery'));
    expect(click).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    const f = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    fireEvent.change(screen.getByTestId('gallery'), { target: { files: [f] } });
    expect(onFiles).toHaveBeenCalledWith([f]);
  });

  it('opens the camera app of a phone (capture input), not the dialog', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15)');
    mount();
    const native = screen.getByTestId('native');
    expect(native).toHaveAttribute('capture', 'environment');
    const click = vi.spyOn(native, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Attach video' }));
    fireEvent.click(screen.getByTestId('attach-camera'));
    expect(click).toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('records, reviews and hands over an MP4, and switches the camera off', async () => {
    const onFiles = mount();
    await openCameraDialog();
    firstPicture();
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    // Not before picture data has arrived.
    expect(screen.queryByTestId('camera-clock')).toBeNull();
    expect(await screen.findByTestId('camera-clock')).toHaveTextContent('REC 00:00');
    fireEvent.click(await screen.findByTestId('camera-stop'));
    expect(await screen.findByTestId('camera-review')).toBeInTheDocument();
    expect(track.stop).toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('camera-use'));
    const f = onFiles.mock.calls[0]?.[0][0];
    expect(f?.type).toBe('video/mp4');
    expect(f?.name).toMatch(/\.mp4$/);
    expect(f?.size).toBeGreaterThan(0);
    expect(screen.queryByTestId('camera-dialog')).toBeNull();
  });

  it('cannot record before the first picture, nor attach a video without a picture', async () => {
    const onFiles = mount();
    await openCameraDialog();
    expect(screen.getByTestId('camera-shoot')).toBeDisabled();
    firstPicture();
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    fireEvent.click(await screen.findByTestId('camera-stop'));
    // jsdom reports videoWidth 0: exactly the file without a picture.
    fireEvent.loadedMetadata(await screen.findByTestId('camera-review'));
    expect(screen.getByRole('alert')).toHaveTextContent(/no picture/);
    expect(screen.getByTestId('camera-use')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    expect(await screen.findByLabelText('Live camera picture')).toBeInTheDocument();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('starts over once when only sound arrives, then says so', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    FakeRecorder.firstChunk = 'ftyp moov soun';
    const onFiles = mount();
    await openCameraDialog();
    firstPicture();
    const shoot = await screen.findByRole('button', { name: 'Start recording' });
    vi.useFakeTimers();
    try {
      fireEvent.click(shoot);
      const first = FakeRecorder.last;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(FakeRecorder.last).not.toBe(first);
      expect(screen.getByText('Wait for REC…')).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getByRole('alert')).toHaveTextContent(/could not record the picture/);
    } finally {
      vi.useRealTimers();
    }
    expect(track.stop).toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('never loses a recording on close: stops into the review, then asks', async () => {
    const onFiles = mount();
    await openCameraDialog();
    firstPicture();
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    await screen.findByTestId('camera-clock');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByTestId('camera-review')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(screen.queryByTestId('camera-dialog')).toBeNull();
    });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('stops by itself at the size limit', async () => {
    mount(100);
    await openCameraDialog();
    firstPicture();
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    await screen.findByTestId('camera-clock');
    act(() => {
      FakeRecorder.last?.ondataavailable?.({ data: new Blob(['x'.repeat(98)]) });
    });
    expect(await screen.findByTestId('camera-review')).toBeInTheDocument();
    expect(screen.getByText(/largest allowed file size/)).toBeInTheDocument();
  });

  it('records without sound when there is no microphone', async () => {
    const stream = await (getUserMedia() as Promise<unknown>);
    getUserMedia.mockReset();
    getUserMedia
      .mockRejectedValueOnce(new DOMException('no mic', 'NotFoundError'))
      .mockResolvedValue(stream);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mount();
    await openCameraDialog();
    expect(await screen.findByText(/has no sound/)).toBeInTheDocument();
    firstPicture();
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeEnabled();
  });

  it('explains a blocked camera and retries', async () => {
    const stream = await (getUserMedia() as Promise<unknown>);
    getUserMedia.mockReset();
    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mount();
    await openCameraDialog();
    expect(await screen.findByRole('alert')).toHaveTextContent(/camera is blocked/);
    getUserMedia.mockResolvedValue(stream);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByLabelText('Live camera picture');
    firstPicture();
    expect(await screen.findByRole('button', { name: 'Start recording' })).toBeEnabled();
  });

  it('switches the camera off when the screen is left', async () => {
    mount();
    await openCameraDialog();
    firstPicture();
    await screen.findByRole('button', { name: 'Start recording' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(track.stop).toHaveBeenCalled();
  });
});
