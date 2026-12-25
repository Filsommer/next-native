// Islands implementation: forwards to the Swift `Camera` module (UIImagePickerController / PHPicker) through the
// islands runtime's native module bridge (src/runtime/modules.js).
import { type CameraModule, DEFAULT_OPTIONS, type Photo } from './types';

interface NativeModules {
  call(module: string, method: string, ...args: unknown[]): Promise<unknown>;
}
const modules = () => (globalThis as unknown as { __nnModules: NativeModules }).__nnModules;

export const Camera: CameraModule = {
  isAvailable: () => modules().call('Camera', 'isAvailable') as Promise<boolean>,
  takePhoto: (options) => modules().call('Camera', 'takePhoto', { ...DEFAULT_OPTIONS, ...options }) as Promise<Photo | null>,
};
