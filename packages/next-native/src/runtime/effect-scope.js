// The synchronous owner of a guarded callback. A listener belongs to the effect
// that registered it, independently of which effect dispatched the event.
// No DOM dependencies: both the event and mutation dispatchers use this scope.
export let current = null;

export function run(ctx, fn, self, args) {
  const prev = current;
  current = ctx;
  try { return Reflect.apply(fn, self, args); } finally { current = prev; }
}

export function registered(fn) {
  return current ? current.listener(fn) : fn;
}
