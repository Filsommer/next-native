import { domGap } from '../../../runtime/dom-errors.js';

export async function continuation(gate, failure) {
  await gate;
  await 1;
  throw failure || domGap('provider after await');
}
