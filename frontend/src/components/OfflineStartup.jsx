import { useEffect, useRef, useState } from 'react';
import { downloadBible, editions, inspectBible, removeBible, watchBible } from '../utils/offlineBibles.js';
import OfflineReader from './OfflineReader.jsx';

const script = '/offline-worker.js';

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  for (const item of [reg?.installing, reg?.waiting, reg?.active]) {
    if (item && item.scriptURL !== location.origin + script) throw new Error();
  }
  return reg;
}

async function check(reg, repair = false) {
  if (reg.installing) {
    const worker = reg.installing;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 30000);
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installing') return;
        clearTimeout(timer);
        if (worker.state === 'redundant') reject();
        else resolve();
      });
    });
  }
  const worker = reg.waiting || reg.active;
  if (!worker) return 'Preparation failed';
  const ready = await new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), repair ? 30000 : 5000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.postMessage(repair ? 'repair' : 'check', [channel.port2]);
  });
  if (!ready) return 'Incomplete · repair online';
  return reg.waiting ? 'Update ready · save edits and close all tabs to apply' : 'Ready';
}

function BibleDownloads({ expanded, status, setStatus, onPrepare, busy, setBusy }) {
  const [code, setCode] = useState(editions[0].code);
  const [saved, setSaved] = useState();
  const [message, setMessage] = useState('');
  const [reading, setReading] = useState(false);
  const controller = useRef(null);
  const revision = useRef(0);

  useEffect(() => {
    if (!expanded) return;
    async function inspect() {
      if (controller.current) return;
      const current = ++revision.current;
      try {
        const item = await inspectBible(code);
        if (revision.current === current) {
          setMessage('');
          if (!item?.size) setReading(false);
          setSaved(item);
        }
      } catch {
        if (revision.current === current) setMessage('Bible storage unavailable.');
      }
    }
    inspect();
    const stop = watchBible(code, inspect);
    window.addEventListener('focus', inspect);
    return () => {
      revision.current++;
      stop();
      window.removeEventListener('focus', inspect);
    };
  }, [code, expanded]);

  useEffect(() => () => controller.current?.abort(), []);

  async function changeBible(remove) {
    revision.current++;
    setBusy(true);
    setMessage('Preparing…');
    const task = new AbortController();
    controller.current = task;
    try {
      if (remove) {
        await removeBible(code);
        setSaved(null);
      } else {
        navigator.storage?.persist?.().catch(() => {});
        await onPrepare();
        await downloadBible(code, task.signal, (done, total) => setMessage('Books verified · ' + done + ' of ' + total));
        const item = await inspectBible(code);
        setSaved(item);
        if (!item?.size) throw new Error();
        const reg = await registration();
        setStatus(reg ? await check(reg) : 'Off');
      }
      setMessage('');
    } catch (error) {
      setSaved(await inspectBible(code).catch(() => undefined));
      setMessage(error?.name === 'QuotaExceededError' ? 'Storage full. Free space and retry.' :
        remove ? 'Could not remove this Bible.' : 'Download paused. Retry online to resume.');
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }

  return <div className="mb-3 space-y-2 text-xs">
    <select aria-label="Bible to download" className="w-full rounded border border-rule bg-panel p-1"
      value={code} disabled={busy} onChange={e => {
        setSaved(undefined);
        setMessage('');
        setCode(e.target.value);
      }}>
      {editions.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
    </select>
    <p>Saved for everyone using this browser at this address. Offline reading keeps a separate position.</p>
    <p role="status">{message || (saved?.partial ? 'Incomplete · resume or repair' :
      saved?.size ? (status === 'Ready' ? 'Ready for offline reading' : 'Downloaded · check startup below') : '')}</p>
    {saved?.size && <p>{saved.attribution}<br />{(saved.size / 1048576).toFixed(1)} MiB · {new Date(saved.updated).toLocaleDateString()}</p>}
    <div className="flex flex-wrap gap-3 text-sm text-brass">
      {saved?.size && <button className="underline" disabled={busy} onClick={() => setReading(true)}>Read</button>}
      <button className="underline" disabled={busy || saved === undefined} onClick={() => changeBible(false)}>
        {saved?.size ? 'Update Bible' : saved ? 'Resume or repair' : 'Download Bible'}
      </button>
      {saved && <button className="underline" disabled={busy} onClick={() => changeBible(true)}>Remove</button>}
      {busy && controller.current && <button className="underline" onClick={() => controller.current.abort()}>Cancel</button>}
    </div>
    {reading && <OfflineReader available={[saved]} close={() => setReading(false)} />}
  </div>;
}

export default function OfflineStartup() {
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState('Checking…');
  const [busy, setBusy] = useState(false);

  const revision = useRef(0);

  useEffect(() => {
    let watched;
    async function inspect() {
      const current = ++revision.current;
      try {
        if (!window.isSecureContext || !navigator.serviceWorker || !window.caches || !import.meta.env.PROD) {
          throw new Error();
        }
        const reg = await registration();
        if (!reg) await caches.keys();
        if (current !== revision.current) return;
        watched?.removeEventListener('updatefound', inspect);
        watched = reg;
        watched?.addEventListener('updatefound', inspect);
        const next = reg ? await check(reg).catch(() => 'Update failed · retry online') : 'Off';
        if (current === revision.current) setStatus(next);
      } catch {
        if (current === revision.current) setStatus('Unavailable');
      }
    }
    inspect();
    window.addEventListener('focus', inspect);
    return () => {
      revision.current++;
      watched?.removeEventListener('updatefound', inspect);
      window.removeEventListener('focus', inspect);
    };
  }, []);

  async function prepare() {
    await registration(); // Refuse to replace an unrelated worker.
    const reg = await navigator.serviceWorker.register(script, { updateViaCache: 'none' });
    let result = await check(reg);
    if (result.startsWith('Incomplete')) result = await check(reg, true);
    setStatus(result);
    if (result !== 'Ready' && !result.startsWith('Update ready')) throw new Error();
  }

  async function change(disable) {
    revision.current++;
    setBusy(true);
    try {
      const reg = await registration();
      if (disable) {
        await reg?.unregister();
        for (const key of await caches.keys()) {
          if (/^scriptkata-startup-[a-f0-9]{64}$/.test(key)) await caches.delete(key);
        }
        setStatus('Off');
      } else {
        const next = reg || await navigator.serviceWorker.register(script, { updateViaCache: 'none' });
        setStatus(await check(next, Boolean(reg)));
      }
    } catch {
      setStatus('Change failed · retry online');
    } finally {
      revision.current++;
      setBusy(false);
    }
  }

  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)} className="mt-2 border-t border-rule px-5 py-3 text-sm">
      <summary className="cursor-pointer">Offline Reading</summary>
      <p className="my-2 text-xs">Download a Bible to prepare offline startup automatically. Study resources require a connection.</p>
      {status !== 'Unavailable' && status !== 'Checking…' &&
        (navigator.locks && window.crypto?.subtle
          ? <BibleDownloads expanded={expanded} status={status} setStatus={setStatus} onPrepare={prepare} busy={busy} setBusy={setBusy} />
          : <p className="text-xs">Bible downloads need a supported browser.</p>)}
      <p className="text-xs">Offline startup</p>
      <p role="status" className="mb-2 text-xs text-brass">{status}</p>
      {status === 'Ready' && <p className="mb-2 text-xs">Save edits before reloading. Browsers may clear stored files.</p>}
      {status === 'Unavailable'
        ? <p className="text-xs">Requires HTTPS, a supported browser and storage access.</p>
        : status !== 'Checking…' && <div className="flex flex-wrap gap-3">
            <button disabled={busy} className="underline" onClick={() => change(false)}>
              {status === 'Off' ? 'Enable' : 'Repair'}
            </button>
            {status === 'Ready' && <button className="underline" disabled={busy} onClick={() => location.reload()}>Reload now</button>}
            {status !== 'Off' && <button disabled={busy} className="underline" onClick={() => change(true)}>Disable</button>}
          </div>}
    </details>
  );
}
