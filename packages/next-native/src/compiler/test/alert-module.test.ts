// @next-native/core/alert's islands side (modules/alert/index.native.ts) over a stub of the runtime's dialog bridge: the spec
// it sends (kind `buttons`, JSON {title, message, buttons}) and how an answer maps to the resolved index and onPress.
// The native alerts themselves: AlertTests (iOS) (Android, web).
import assert from 'node:assert/strict';
import test from 'node:test';
import { alert } from '../../../modules/alert/index.native.ts';

const g = globalThis as unknown as { __nnWeb?: { dialog?: (kind: string, message: string, value: string) => unknown } };

test('alert sends a buttons spec and resolves to the answered index', async () => {
  const calls: unknown[][] = [];
  let answer: unknown = '1';
  g.__nnWeb = { dialog: (...a) => { calls.push(a); return answer; } };
  const pressed: string[] = [];
  const buttons = [{ label: 'Not now', style: 'cancel' as const, onPress: () => pressed.push('no') }, { label: 'Add stop', onPress: () => pressed.push('yes') }];
  assert.equal(await alert({ title: 'Add Lombok?', message: 'Not a stop yet.', buttons }), 1);
  assert.equal(calls[0][0], 'buttons');
  assert.deepEqual(JSON.parse(calls[0][1] as string), {
    title: 'Add Lombok?', message: 'Not a stop yet.', buttons: [{ label: 'Not now', style: 'cancel' }, { label: 'Add stop', style: 'default' }],
  });
  assert.deepEqual(pressed, ['yes']);
  answer = null; // closed without a button (no activity, the launch thread): the cancel button's index
  assert.equal(await alert({ title: 'x', buttons }), 0);
  assert.deepEqual(pressed, ['yes', 'no']);
  assert.equal(await alert({ title: 'Saved' }), -1); // no buttons and no answer: -1
  answer = '0';
  assert.equal(await alert({ title: 'Saved' }), 0); // the runtime's default OK
  assert.deepEqual(JSON.parse(calls.at(-1)![1] as string).buttons, []);
  delete g.__nnWeb;
  assert.equal(await alert({ title: 'no runtime', buttons }), 0);
});
