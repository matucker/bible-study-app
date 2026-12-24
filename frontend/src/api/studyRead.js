import { trace, traceToken } from '../utils/readerDiagnostics.js';

// Share only in-flight reads. Leave room for chapter requests, direct note
// opens and writes even when many linked panes refresh together.
const reads = new Map();
const waiting = new Set();
let running = 0;

function drain() {
  while (running < 2 && waiting.size) waiting.values().next().value.start(false);
}

export function studyRead(request, path, kind, signal, urgent, version) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const key = JSON.stringify([version, traceToken, path]);
  let entry = reads.get(key);
  if (!entry) {
    const controller = new AbortController();
    const recording = trace;
    const queued = performance.now();
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    entry = {
      controller, promise, reject, consumers: 0,
      async start(high) {
        waiting.delete(entry);
        if (!high) running++;
        const start = performance.now();
        const seq = recording && recording === trace ? trace('study-start', {
          kind, high, queueMs: Math.round(start - queued),
        }) : undefined;
        entry.seq = seq;
        let errorStatus;
        try {
          const result = await request(path, {
            signal: controller.signal, priority: high ? 'high' : 'low',
            ...(seq && { headers: { 'X-Reader-Trace': traceToken + ':' + seq } }),
          });
          resolve(result);
        } catch (err) {
          errorStatus = Number(err.status) || null;
          reject(err);
        } finally {
          if (seq && trace === recording) trace('study-end', {
            seq, kind, errorStatus, aborted: controller.signal.aborted, duration: Math.round(performance.now() - start),
          });
          if (reads.get(key) === entry) reads.delete(key);
          if (!high) running--;
          drain();
        }
      },
    };
    reads.set(key, entry);
    waiting.add(entry);
  } else if (urgent) {
    trace?.('study-open', { kind, seq: entry.seq, queued: waiting.has(entry) });
  }
  entry.consumers++;
  if (urgent && waiting.has(entry)) entry.start(true);
  else drain();
  if (!signal) return entry.promise;
  function release() {
    if (--entry.consumers || reads.get(key) !== entry) return;
    reads.delete(key);
    if (waiting.delete(entry)) entry.reject(signal.reason);
    else entry.controller.abort();
  }
  signal.addEventListener('abort', release, { once: true });
  return entry.promise.finally(() => signal.removeEventListener('abort', release));
}
