/** Form factor, independent of the current window size. Older native hosts may be unknown. */
export type DeviceKind = 'phone' | 'tablet' | 'foldable' | 'desktop' | 'web' | 'unknown';
export type DevicePosture = 'open' | 'partially-open' | 'closed';

export interface Device {
  readonly kind: DeviceKind;
  /** Only on positively identified models. */
  readonly model?: 'iphone-duo';
  /** Only when the system reports a hinge state. */
  readonly posture?: DevicePosture;
}
