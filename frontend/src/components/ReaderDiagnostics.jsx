import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { startTrace, trace, traceToken } from '../utils/readerDiagnostics.js';

export default function ReaderDiagnostics({ onClose }) {
  const stop = useRef();
  const collecting = useRef();
  const [saving, setSaving] = useState(false);
  const [download, setDownload] = useState(null);
  const [marks, setMarks] = useState(0);

  useEffect(() => {
    stop.current = startTrace();
    const timeout = setTimeout(finish, 300000);
    return () => {
      clearTimeout(timeout);
      stop.current?.();
      collecting.current?.abort();
      collecting.current = null;
    };
  }, []);

  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  async function finish() {
    if (!stop.current) return;
    const token = traceToken;
    const report = stop.current();
    stop.current = null;
    if (report.events.some(event => event.seq)) {
      setSaving(true);
      const controller = new AbortController();
      collecting.current = controller;
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        report.server = await api.readerTimings(token, controller.signal);
      } catch {
        report.server = { unavailable: true };
      } finally {
        clearTimeout(timeout);
      }
      if (collecting.current !== controller) return;
      collecting.current = null;
    }
    const blob = new Blob([JSON.stringify(report)], { type: 'application/json' });
    setDownload({
      url: URL.createObjectURL(blob),
      name: 'reader-' + report.started.replace(/[:.]/g, '-') + '.json',
    });
  }

  return (
    <aside aria-label="Reader diagnostics"
      className="fixed right-2 z-50 flex items-center gap-3 rounded-md border border-rule bg-panel px-3 text-sm text-parchment shadow-lg"
      style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 3rem)' }}>
      {download ? <>
        <a className="py-3 text-brass underline" href={download.url} download={download.name}>Save report</a>
        <button className="py-3" onClick={onClose}>Discard</button>
      </> : saving ? <span role="status" className="py-3">Collecting server timings…</span> : <>
        <span role="status" className="text-brass">Recording</span>
        <button className="py-3" onClick={() => {
          trace?.('mark', { number: marks + 1 });
          window.dispatchEvent(new Event('reader-mark'));
          setMarks(marks + 1);
        }}>Mark {marks + 1}</button>
        <button className="py-3" onClick={finish}>Stop</button>
      </>}
    </aside>
  );
}
