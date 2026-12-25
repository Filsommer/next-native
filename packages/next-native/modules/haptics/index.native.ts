// Islands implementation: the runtime's `__nnWeb.haptic(kind)` (ios DOM/NNHaptics.swift, android app/NNHaptics.kt).
import type { ImpactStyle } from './types';

const play = (kind: string) => (globalThis as unknown as { __nnWeb?: { haptic?(kind: string): void } }).__nnWeb?.haptic?.(kind);

export const impact = (style: ImpactStyle = 'light') => play(style);
export const selection = () => play('selection');
export const success = () => play('success');
export const warning = () => play('warning');
export const error = () => play('error');
