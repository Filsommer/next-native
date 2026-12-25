// Islands implementation: the runtime's blocking dialog bridge, kind `buttons` (ios JS/Web/iOS/NNWebDialog.swift,
// android js/NNWebDialog.kt): the pressed button's index as a string, or null.
import type { AlertOptions } from './types';

type Dialog = (kind: string, message: string, defaultValue: string) => unknown;

export async function alert({ title, message = '', buttons = [] }: AlertOptions): Promise<number> {
  const dialog = (globalThis as unknown as { __nnWeb?: { dialog?: Dialog } }).__nnWeb?.dialog;
  const spec = { title: `${title ?? ''}`, message: `${message}`, buttons: buttons.map((b) => ({ label: `${b.label}`, style: b.style ?? 'default' })) };
  const answer = dialog?.('buttons', JSON.stringify(spec), '');
  const i = answer == null ? buttons.findIndex((b) => b.style === 'cancel') : Number(answer);
  buttons[i]?.onPress?.();
  return i;
}
