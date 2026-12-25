// Web implementation: a hidden <input type=file accept="image/*" capture="environment">. Mobile browsers open the
// rear camera; desktop browsers open a file picker (the "library").
import { type CameraModule, DEFAULT_OPTIONS, type Photo } from './types';

const hasTouchCamera = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

function pickImage(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.hidden = true;
    const done = (file: File | null) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => done(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => done(null), { once: true });
    document.body.append(input);
    input.click();
  });
}

export const Camera: CameraModule = {
  async isAvailable() {
    if (typeof navigator === 'undefined' || !hasTouchCamera()) return false; // `capture` is ignored on desktop
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
    return devices.some((d) => d.kind === 'videoinput');
  },

  async takePhoto(options) {
    const { fallbackToLibrary } = { ...DEFAULT_OPTIONS, ...options };
    const camera = hasTouchCamera();
    if (!camera && !fallbackToLibrary) throw new Error('Camera.takePhoto: no camera available');
    const file = await pickImage();
    if (!file) return null;
    const uri = URL.createObjectURL(file);
    const img = new Image();
    img.src = uri;
    await img.decode();
    return { uri, width: img.naturalWidth, height: img.naturalHeight, source: camera ? 'camera' : 'library' } satisfies Photo;
  },
};
