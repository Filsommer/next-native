// `@next-native/core/refresh` in the islands bundle (package condition "next-native"): the div of index.ts with the handler.
// A pull dispatches `onRefresh` to the div (ios NNScreenController.pulled, android NNScreen.pulled); when the handler's
// promise settles, `__nn.formOp("refreshed", id)` ends the spinner. Without onRefresh native refreshes the route itself.
import { createElement, useRef, type CSSProperties } from 'react';
import type { PullToRefreshProps } from './types';

interface NN { formOp(op: string, id: number, arg: string): string }

export function PullToRefresh({ onRefresh, tint, style, ...props }: PullToRefreshProps) {
  const ref = useRef<{ nnId?: number } | null>(null);
  const handler = onRefresh && (() => {
    const end = () => {
      const id = ref.current?.nnId;
      if (id) (globalThis as unknown as { __nn: NN }).__nn.formOp('refreshed', id, '');
    };
    const run = Promise.resolve().then(onRefresh);
    run.then(end, end);
    return run; // (dev: a rejection reaches the overlay, dev/rejections.js)
  });
  return createElement('div', { ...props, ref, 'data-nn-refresh': '', style: { ...style, ...(tint && { '--native-refresh-tint': tint }) } as CSSProperties, onRefresh: handler });
}
export type { PullToRefreshProps } from './types';
