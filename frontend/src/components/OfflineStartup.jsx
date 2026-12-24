import { useEffect, useRef, useState } from 'react';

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

export default function OfflineStartup() {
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
    <details className="mt-2 border-t border-rule px-5 py-3 text-sm">
      <summary className="cursor-pointer">Offline startup</summary>
      <p className="my-2 text-xs">Opens the layout in this browser at this address. Bible text and study resources still need a connection.</p>
      <p role="status" className="mb-2 text-xs text-brass">{busy ? 'Updating startup files…' : status}</p>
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
