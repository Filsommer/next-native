// Web implementation: a modal <dialog> (title, message, the buttons in a row, right-aligned), closed by a button or by
// Escape. Escape answers the cancel button; without one the page blocks it, but browsers allow that only once per user
// activation (Chrome: a second Escape, or the first when the alert opened without a tap, closes the dialog anyway), so
// the promise settles on 'close' (cancel's index, -1 without one). Plain inline styles that follow the page's light / dark scheme (margin: auto
// again: CSS resets such as Tailwind's preflight zero the UA's centering).
import type { AlertButton, AlertOptions } from './types';

export function alert({ title, message = '', buttons = [] }: AlertOptions): Promise<number> {
  if (typeof document === 'undefined') return Promise.resolve(-1);
  const list: AlertButton[] = buttons.length ? buttons : [{ label: 'OK' }];
  const cancel = list.findIndex((b) => b.style === 'cancel');
  return new Promise((resolve) => {
    const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text: string, css: string) => {
      const el = parent.appendChild(document.createElement(tag));
      el.textContent = text;
      el.style.cssText = css;
      return el;
    };
    const d = document.createElement('dialog');
    d.style.cssText = 'margin:auto;width:min(320px,calc(100vw - 48px));border:0;background:Canvas;color:CanvasText;border-radius:14px;padding:20px;color-scheme:light dark;font:15px/1.4 system-ui,sans-serif';
    add(d, 'h2', `${title ?? ''}`, 'margin:0;font-size:17px;font-weight:600');
    if (message) add(d, 'p', `${message}`, 'margin:6px 0 0;opacity:.8');
    const row = add(d, 'div', '', 'display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:18px');
    let settled = false;
    const done = (i: number) => {
      if (settled) return;
      settled = true;
      if (d.open) d.close();
      d.remove();
      buttons[i]?.onPress?.();
      resolve(i);
    };
    list.forEach((b, i) => {
      const style = b.style;
      const button = add(row, 'button', `${b.label}`, `border:0;background:none;padding:8px 12px;font:inherit;font-weight:${style === 'cancel' ? 400 : 600};color:${style === 'destructive' ? '#d92d20' : 'inherit'};cursor:pointer`);
      button.type = 'button';
      button.addEventListener('click', () => done(i));
    });
    d.addEventListener('cancel', (e) => {
      if (cancel < 0) e.preventDefault();
    });
    d.addEventListener('close', () => done(cancel));
    document.body.appendChild(d);
    d.showModal();
  });
}
