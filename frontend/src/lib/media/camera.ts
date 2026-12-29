/**
 * Browser camera helpers (DEC-103). Two ways to capture, both ending in an ordinary `File`:
 *  - phones / tablets: the device's own camera app, through `<input capture>` (best quality,
 *    zoom, torch, nothing held in the page's memory);
 *  - computers: they ignore `capture` and open a file window instead, so the page records from
 *    the webcam itself (getUserMedia + MediaRecorder, see CameraDialog).
 */

/** Phones and tablets honour `<input capture>`; desktop browsers do not. */
export function hasNativeCamera(nav: Navigator = navigator): boolean {
  if (/Android|iPhone|iPad|iPod/i.test(nav.userAgent)) return true;
  // iPadOS presents itself as a Mac, but a Mac has no touch screen.
  return /Macintosh/i.test(nav.userAgent) && nav.maxTouchPoints > 1;
}

/** Only MP4 is recorded: the server accepts .mp4 / .mov (DD r11), never WebM. H.264 first,
 * because it plays on every phone and computer. */
const RECORDER_TYPES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
  'video/mp4;codecs=avc1.640028,opus',
  'video/mp4;codecs=avc1.42E01F,opus',
  'video/mp4',
];

export function recorderMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

/** 720p at this rate is about 20 MB per minute: clear, and quick to upload. */
const VIDEO_BITS_PER_SECOND = 2_500_000;

/** A key picture every second, so the encoded data arrives steadily (not in the DOM types yet). */
export function recorderOptions(
  mimeType: string,
): MediaRecorderOptions & { videoKeyFrameIntervalDuration: number } {
  return {
    mimeType,
    videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    videoKeyFrameIntervalDuration: 1000,
  };
}

/** Does the start of this MP4 announce a picture track (handler `vide`), or only sound? */
export async function containsPicture(chunks: Blob[]): Promise<boolean> {
  const head = await new Blob(chunks).slice(0, 64 * 1024).arrayBuffer();
  return new TextDecoder('latin1').decode(head).includes('vide');
}

export interface OpenedCamera {
  stream: MediaStream;
  /** The microphone is missing or blocked: the video has no sound. */
  silent: boolean;
}

export async function openCamera(
  kind: 'video' | 'image',
  deviceId: string | null,
): Promise<OpenedCamera> {
  const size = kind === 'video' ? { width: 1280, height: 720 } : { width: 3840, height: 2160 };
  const video: MediaTrackConstraints = {
    ...(deviceId
      ? { deviceId: { exact: deviceId } }
      : { facingMode: { ideal: 'environment' as const } }),
    width: { ideal: size.width },
    height: { ideal: size.height },
  };
  if (kind === 'image') {
    return { stream: await navigator.mediaDevices.getUserMedia({ video }), silent: false };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
    return { stream, silent: false };
  } catch (err) {
    // A computer without a (permitted) microphone must still be able to record. If the camera
    // itself is the problem, this second request fails too and that error is reported.
    console.warn('Camera with sound is not available, trying without sound', err);
    return { stream: await navigator.mediaDevices.getUserMedia({ video }), silent: true };
  }
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => {
    t.stop();
  });
}

/** What the user can do about a camera that did not open. */
export function cameraErrorMessage(err: unknown): string {
  const name = err instanceof Error || err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'The camera is blocked. Click the camera or lock icon next to the web address, allow the camera and microphone, then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found. Connect a camera and try again, or use Gallery / Files.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is being used by another program. Close it (e.g. Zoom, Teams, WhatsApp) and try again.';
    default:
      return 'The camera could not be opened. Try again, or use Gallery / Files.';
  }
}

/** `video-20261229-143005.mp4` */
export function captureFileName(kind: 'video' | 'image', at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${String(at.getFullYear())}${p(at.getMonth() + 1)}${p(at.getDate())}`;
  const time = `${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return kind === 'video' ? `video-${day}-${time}.mp4` : `photo-${day}-${time}.jpg`;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
