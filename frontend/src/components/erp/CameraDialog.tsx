import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, Circle, RotateCcw, Square } from 'lucide-react';

import { Button, Callout, Modal, Select, useConfirm } from '@/components/ui';
import {
  cameraErrorMessage,
  captureFileName,
  clock,
  openCamera,
  containsPicture,
  recorderMimeType,
  recorderOptions,
  stopStream,
} from '@/lib/media/camera';

interface Props {
  kind: 'video' | 'image';
  title: string;
  /** Recording stops by itself just before the file would be too large to upload. */
  maxBytes?: number | undefined;
  onCapture: (file: File) => void;
  onClose: () => void;
}

const FIRST_PICTURE_MS = 10_000;

type Phase = 'starting' | 'live' | 'preparing' | 'recording' | 'review' | 'error';

interface Taken {
  file: File;
  url: string;
}

/** Why this browser cannot use the camera here, or null. */
function unsupported(kind: 'video' | 'image'): string | null {
  if (!window.isSecureContext || !('mediaDevices' in navigator)) {
    return 'The camera only works on the secure (https) RMS address.';
  }
  if (kind === 'video' && !recorderMimeType()) {
    return 'This browser cannot record MP4 video. Open RMS in an up-to-date Chrome or Edge, or use Gallery / Files.';
  }
  return null;
}

/**
 * DEC-103: record a video / take a photo with the computer's camera: live picture → record →
 * review → use it or retake. Mount it only while open. The camera is switched off as soon as the
 * file is taken and whenever the dialog goes away. A finished recording is never dropped silently:
 * closing while recording stops into the review, closing the review asks first.
 */
export function CameraDialog({ kind, title, maxBytes, onCapture, onClose }: Props) {
  const isVideo = kind === 'video';
  const [blocked] = useState(() => unsupported(kind));
  const [phase, setPhase] = useState<Phase>(blocked ? 'error' : 'starting');
  const [error, setError] = useState<string | null>(blocked);
  const [notice, setNotice] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  // `attempt` re-opens the camera (retry / retake), also for the same device.
  const [request, setRequest] = useState<{ deviceId: string | null; attempt: number }>({
    deviceId: null,
    attempt: 0,
  });
  const [activeId, setActiveId] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [unusable, setUnusable] = useState(false);
  const liveRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const confirm = useConfirm();

  const fail = useCallback((message: string) => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setError(message);
    setPhase('error');
  }, []);

  const finish = useCallback((file: File) => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setTaken({ file, url: URL.createObjectURL(file) });
    setPhase('review');
  }, []);

  useEffect(() => {
    if (blocked) return undefined;
    let cancelled = false;
    let noPicture: number | undefined;
    const start = async () => {
      try {
        const cam = await openCamera(kind, request.deviceId);
        if (cancelled) {
          stopStream(cam.stream);
          return;
        }
        streamRef.current = cam.stream;
        const track = cam.stream.getVideoTracks()[0];
        // The camera was unplugged or its permission withdrawn.
        track?.addEventListener('ended', () => {
          if (streamRef.current !== cam.stream) return;
          if (recorderRef.current?.state === 'recording') {
            setNotice('The camera was disconnected. The video was recorded up to that point.');
            recorderRef.current.stop();
          } else {
            fail('The camera was disconnected. Connect it and try again.');
          }
        });
        if (liveRef.current) liveRef.current.srcObject = cam.stream;
        setSilent(cam.silent);
        setActiveId(track?.getSettings().deviceId ?? '');
        // `live` only with the first picture (onLoadedData): never record a black start.
        noPicture = window.setTimeout(() => {
          if (streamRef.current === cam.stream && !liveRef.current?.videoWidth) {
            fail('The camera sends no picture. Check its cover or cable and try again.');
          }
        }, FIRST_PICTURE_MS);
        const devices = await navigator.mediaDevices.enumerateDevices();
        // Still this stream: not closed or switched meanwhile.
        if (streamRef.current === cam.stream)
          setCameras(devices.filter((d) => d.kind === 'videoinput'));
      } catch (err) {
        if (cancelled) return;
        console.warn('Camera could not be opened', err);
        fail(cameraErrorMessage(err));
      }
    };
    void start();
    return () => {
      cancelled = true;
      window.clearTimeout(noPicture);
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      stopStream(streamRef.current);
      streamRef.current = null;
    };
  }, [blocked, kind, request, fail]);

  useEffect(() => {
    if (!taken) return undefined;
    return () => {
      URL.revokeObjectURL(taken.url);
    };
  }, [taken]);

  // While recording: a clock, a screen that stays awake, and a question before the tab closes.
  useEffect(() => {
    if (phase !== 'recording') return undefined;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsed((Date.now() - startedAt) / 1000);
    }, 250);
    let over = false;
    let lock: WakeLockSentinel | null = null;
    if ('wakeLock' in navigator) {
      navigator.wakeLock.request('screen').then(
        (l) => {
          if (over) void l.release();
          else lock = l;
        },
        (err: unknown) => {
          console.warn('The screen could not be kept awake while recording', err);
        },
      );
    }
    return () => {
      over = true;
      window.clearInterval(timer);
      if (lock) void lock.release();
    };
  }, [phase]);

  const unsaved = phase === 'recording' || phase === 'review';
  useEffect(() => {
    if (!unsaved) return undefined;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      window.removeEventListener('beforeunload', ask);
    };
  }, [unsaved]);

  /**
   * The H.264 encoder of a computer can need seconds before its first picture (seen: 2.5 s in a
   * freshly started Chrome); until then only sound is stored. So the user is told to wait, and
   * "REC" appears only when picture data has really arrived. If none comes, start over once.
   */
  const record = (retry = false) => {
    const stream = streamRef.current;
    const mimeType = recorderMimeType();
    if (!stream || !mimeType) return;
    const chunks: Blob[] = [];
    let bytes = 0;
    let hasPicture = false;
    let waiting: number | undefined;
    try {
      const recorder = new MediaRecorder(stream, recorderOptions(mimeType));
      const isCurrent = () => recorderRef.current === recorder;
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
        bytes += e.data.size;
        if (!hasPicture) {
          void containsPicture(chunks).then((found) => {
            if (!found || hasPicture || !isCurrent() || recorder.state !== 'recording') return;
            hasPicture = true;
            window.clearTimeout(waiting);
            setPhase('recording');
          });
        }
        if (maxBytes && bytes >= maxBytes * 0.97 && recorder.state === 'recording') {
          setNotice('The largest allowed file size was reached, so the recording stopped.');
          recorder.stop();
        }
      };
      recorder.onerror = (e) => {
        console.error('Recording failed', e);
        setNotice('The recording was interrupted. Check the video before you use it.');
      };
      recorder.onstop = () => {
        window.clearTimeout(waiting);
        // The dialog was closed, the camera changed or the recording started over.
        if (!isCurrent()) return;
        recorderRef.current = null;
        if (!hasPicture) {
          fail('Nothing was recorded. Try again.');
          return;
        }
        // Plain `video/mp4`: the upload rules compare the type without its codecs.
        finish(
          new File(chunks, captureFileName('video', new Date()), {
            type: 'video/mp4',
            lastModified: Date.now(),
          }),
        );
      };
      recorderRef.current = recorder;
      setNotice(null);
      setElapsed(0);
      setPhase('preparing');
      recorder.start(500);
      waiting = window.setTimeout(() => {
        if (!isCurrent()) return;
        console.warn('The recorder delivered no picture', { retry, bytes });
        recorderRef.current = null;
        recorder.stop();
        if (retry)
          fail('This computer could not record the picture. Close other programs and try again.');
        else record(true);
      }, FIRST_PICTURE_MS);
    } catch (err) {
      console.error('Recording could not start', err);
      recorderRef.current = null;
      fail('The recording could not start. Try again, or use Gallery / Files.');
    }
  };

  const stop = () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  const takePhoto = () => {
    const video = liveRef.current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          fail('The photo could not be taken. Try again.');
          return;
        }
        finish(
          new File([blob], captureFileName('image', new Date()), {
            type: 'image/jpeg',
            lastModified: Date.now(),
          }),
        );
      },
      'image/jpeg',
      0.92,
    );
  };

  const reopen = (deviceId: string | null) => {
    setTaken(null);
    setUnusable(false);
    setNotice(null);
    setError(null);
    setPhase('starting');
    setRequest((r) => ({ deviceId, attempt: r.attempt + 1 }));
  };

  const close = () => {
    if (phase === 'recording') {
      stop();
      return;
    }
    if (phase !== 'review') {
      onClose();
      return;
    }
    void confirm({
      title: isVideo ? 'Discard this video?' : 'Discard this photo?',
      description: 'It has not been attached yet.',
      confirmLabel: 'Discard',
      danger: true,
    }).then((ok) => {
      if (ok) onClose();
    });
  };

  const footer =
    phase === 'review' && taken ? (
      <>
        <Button
          type="button"
          variant="outline"
          leftIcon={<RotateCcw size={16} aria-hidden="true" />}
          onClick={() => {
            reopen(activeId || null);
          }}
        >
          Retake
        </Button>
        <Button
          type="button"
          variant="primary"
          data-testid="camera-use"
          disabled={unusable}
          leftIcon={<Check size={16} aria-hidden="true" />}
          onClick={() => {
            onCapture(taken.file);
          }}
        >
          {isVideo ? 'Use this video' : 'Use this photo'}
        </Button>
      </>
    ) : phase === 'error' ? (
      <>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
        {blocked ? null : (
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              reopen(null);
            }}
          >
            Try again
          </Button>
        )}
      </>
    ) : phase === 'recording' ? (
      <Button
        type="button"
        variant="danger"
        data-testid="camera-stop"
        leftIcon={<Square size={16} aria-hidden="true" />}
        onClick={stop}
      >
        Stop recording
      </Button>
    ) : (
      <Button
        type="button"
        variant="primary"
        data-testid="camera-shoot"
        isLoading={phase !== 'live'}
        leftIcon={
          isVideo ? (
            <Circle size={16} fill="currentColor" aria-hidden="true" />
          ) : (
            <Camera size={16} aria-hidden="true" />
          )
        }
        onClick={() => {
          if (isVideo) record();
          else takePhoto();
        }}
      >
        {phase === 'starting'
          ? 'Opening camera…'
          : phase === 'preparing'
            ? 'Wait for REC…'
            : isVideo
              ? 'Start recording'
              : 'Take photo'}
      </Button>
    );

  return (
    <Modal isOpen onClose={close} title={title} size="lg" closeOnBackdrop={false} footer={footer}>
      <div className="space-y-3" data-testid="camera-dialog" data-phase={phase}>
        {phase === 'error' ? (
          <Callout tone="warning" role="alert" title="Camera not available">
            {error}
          </Callout>
        ) : null}

        {phase === 'starting' ||
        phase === 'live' ||
        phase === 'preparing' ||
        phase === 'recording' ? (
          <div className="relative overflow-hidden rounded-card bg-ink-950">
            <video
              ref={liveRef}
              autoPlay
              muted
              playsInline
              aria-label="Live camera picture"
              onLoadedData={() => {
                setPhase((p) => (p === 'starting' ? 'live' : p));
              }}
              className="block aspect-video max-h-[55dvh] w-full object-contain"
            />
            {phase === 'recording' ? (
              <span
                className="absolute left-3 top-3 inline-flex items-center gap-2 rounded-full bg-danger px-3 py-1 text-sm font-semibold tabular-nums text-white"
                role="timer"
                data-testid="camera-clock"
              >
                <Circle
                  size={10}
                  fill="currentColor"
                  className="animate-pulse motion-reduce:animate-none"
                  aria-hidden="true"
                />
                REC {clock(elapsed)}
              </span>
            ) : null}
          </div>
        ) : null}

        {phase === 'review' && taken ? (
          isVideo ? (
            <video
              src={taken.url}
              controls
              playsInline
              data-testid="camera-review"
              aria-label="Recorded video"
              onLoadedMetadata={(e) => {
                // Sound without a picture is no evidence: it must be recorded again.
                if (e.currentTarget.videoWidth === 0) setUnusable(true);
              }}
              onError={() => {
                setUnusable(true);
              }}
              className="block aspect-video max-h-[55dvh] w-full rounded-card bg-ink-950 object-contain"
            />
          ) : (
            <img
              src={taken.url}
              data-testid="camera-review"
              alt="Captured document or item"
              className="block max-h-[55dvh] w-full rounded-card bg-ink-950 object-contain"
            />
          )
        ) : null}

        {unusable ? (
          <Callout tone="danger" role="alert">
            This video has no picture and cannot be used. Please retake it.
          </Callout>
        ) : null}
        {notice ? (
          <Callout tone="warning" role="status">
            {notice}
          </Callout>
        ) : null}
        {isVideo && silent && phase !== 'error' ? (
          <p className="m-0 text-sm text-foreground-muted">
            No microphone available: the video has no sound.
          </p>
        ) : null}

        {cameras.length > 1 && phase === 'live' ? (
          <div>
            <label className="form-control__label" htmlFor="camera-device">
              Camera
            </label>
            <Select
              id="camera-device"
              value={activeId}
              options={cameras.map((c, i) => ({
                value: c.deviceId,
                label: c.label || `Camera ${String(i + 1)}`,
              }))}
              onChange={(e) => {
                reopen(e.target.value);
              }}
            />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
