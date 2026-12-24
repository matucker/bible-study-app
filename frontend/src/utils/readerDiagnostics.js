// Session-only. Call sites supply measurements and reader identifiers only.
// Never include response bodies, raw errors, URLs, DOM text or account data.
export let trace;
export let traceToken;

export function startTrace() {
  traceToken = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const start = performance.now();
  const events = [];
  let count = 0;
  const capacity = 6000;
  const report = {
    started: new Date().toISOString(),
    build: document.querySelector('script[type="module"][src*="/assets/index-"]')?.src.match(/\/assets\/(index-[\w-]+\.js)/)?.[1],
    standalone: !!(navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches),
    firefox: /FxiOS|Firefox/.test(navigator.userAgent),
  };
  let requests = 0;
  trace = (event, fields) => {
    const seq = (event === 'request' && !fields.cached) || event === 'study-start' ? ++requests : undefined;
    events[count++ % capacity] = { ms: Math.round(performance.now() - start), event, seq, ...fields };
    return seq;
  };
  function environment() {
    trace('environment', { width: innerWidth, height: innerHeight, hidden: document.hidden, online: navigator.onLine });
  }
  environment();
  const listeners = ['resize', 'online', 'offline', 'visibilitychange'];
  for (const name of listeners) window.addEventListener(name, environment);

  let previous = start;
  let frame;
  function tick() {
    const now = performance.now();
    if (now - previous > 40) trace('frame-gap', { duration: Math.round(now - previous) });
    previous = now;
    frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);

  // Split passage latency into time to first byte and download where supported.
  let observer;
  if (window.PerformanceObserver?.supportedEntryTypes?.includes('resource')) {
    observer = new PerformanceObserver(list => {
      if (!trace) return;
      for (const entry of list.getEntries()) {
        if (!entry.name.startsWith(location.origin + '/api/bible/')) continue;
        const url = new URL(entry.name);
        if (url.origin !== location.origin || !/^\/api\/bible\/[^/]+\/passage$/.test(url.pathname)) continue;
        const chapter = url.searchParams.get('ref')?.match(/^([a-zA-Z0-9]{2,12}) (\d+)$/);
        if (!chapter) continue;
        trace('network', {
          key: chapter[1] + '|' + chapter[2],
          start: Math.round(entry.startTime - start), duration: Math.round(entry.duration),
          firstByte: entry.responseStart ? Math.round(entry.responseStart - entry.startTime) : null,
        });
      }
    });
    observer.observe({ entryTypes: ['resource'] });
  }
  return () => {
    trace('stop');
    trace = undefined;
    traceToken = undefined;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    for (const name of listeners) window.removeEventListener(name, environment);
    const offset = count % capacity;
    return { ...report, dropped: count - events.length, events: events.slice(offset).concat(events.slice(0, offset)) };
  };
}
