function unrefTimer(timer) {
  if (typeof timer?.unref === 'function') timer.unref();
  return timer;
}

export function createTimeoutSignal(timeoutMs, label = 'request') {
  const ms = Math.max(0, Number(timeoutMs || 0));
  if (ms <= 0) return { signal: undefined, clear: () => {} };
  const controller = new AbortController();
  const timer = unrefTimer(setTimeout(() => {
    controller.abort(new Error(`${label} timed out after ${ms}ms`));
  }, ms));
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

export function mergeSignals(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const controller = new AbortController();
  const abort = (signal) => {
    if (!controller.signal.aborted) controller.abort(signal.reason);
  };
  for (const signal of [primary, secondary]) {
    if (signal.aborted) {
      abort(signal);
    } else {
      signal.addEventListener('abort', () => abort(signal), { once: true });
    }
  }
  return controller.signal;
}
