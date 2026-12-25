// Web implementation: navigator.vibrate where the browser has it (Chrome on Android; not Safari), else nothing.
import type { ImpactStyle } from './types';

const vibrate = (pattern: number | number[]) => {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
};
const impacts: Record<ImpactStyle, number> = { soft: 8, light: 10, rigid: 15, medium: 20, heavy: 40 };

export const impact = (style: ImpactStyle = 'light') => vibrate(impacts[style] ?? 10);
export const selection = () => vibrate(5);
export const success = () => vibrate([10, 60, 10]);
export const warning = () => vibrate([20, 80, 20]);
export const error = () => vibrate([30, 60, 30, 60, 30]);
