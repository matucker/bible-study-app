import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BIBLE_BOOKS } from '../utils/bibleBooks.js';
import ReaderPane from './ReaderPane.jsx';
import RefNav from './RefNav.jsx';
import { BibleReadingLayoutContext } from '../contexts/BibleReadingLayoutContext.js';

const positionKey = code => 'offline-position:' + code;
function position(code) {
  try {
    const ref = localStorage.getItem(positionKey(code));
    const match = ref?.match(/^(\w+) (\d+):\d+$/);
    if (match && BIBLE_BOOKS.some(b => b.osis === match[1] && +match[2] > 0 && +match[2] <= b.chapters)) return ref;
  } catch { /* Storage may be unavailable. */ }
  return 'Gen 1:1';
}

// No workspace mount, account lookup or linked panes while the session is unknown.
export default function OfflineReader({ available, retry, checking, close }) {
  const dialog = useRef(null);
  const [code, setCode] = useState(available[0].module);
  const [reference, setReference] = useState(() => position(code));
  const [lines, setLines] = useState(() => {
    try { return localStorage.getItem('offline-lines') === 'true'; } catch { return false; }
  });
  // Flush only a pending write when switching editions, reconnecting or closing.
  const pending = useRef(null);
  useEffect(() => {
    function flush() { pending.current?.(); }
    function hide() { if (document.hidden) flush(); }
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', flush);
    return () => {
      flush();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', flush);
    };
  }, [code]);
  useEffect(() => {
    function save() {
      clearTimeout(timer);
      pending.current = null;
      try {
        localStorage.setItem(positionKey(code), reference);
        localStorage.setItem('offline-lines', String(lines));
      } catch { /* Reading can continue. */ }
    }
    const timer = setTimeout(save, 250);
    pending.current = save;
    return () => clearTimeout(timer);
  }, [reference, code, lines]);
  const edition = available.find(item => item.module === code);
  useLayoutEffect(() => {
    dialog.current.showModal();
    const node = dialog.current;
    return () => node.close();
  }, []);

  return createPortal(
    <dialog ref={dialog} aria-label="Offline reading" onCancel={e => { e.preventDefault(); close?.(); }}
      onKeyDown={e => e.stopPropagation()} className="m-0 h-dvh max-h-none w-full max-w-none bg-ink text-parchment">
      <div className="flex h-full flex-col">
        <header className="flex flex-wrap items-center gap-2 border-b border-rule px-3 py-2 text-sm">
          <span className="font-heading text-brass">Offline reading</span>
          {available.length === 1 ? code :
            <select aria-label="Translation" className="bg-panel" value={code} onChange={e => {
              setCode(e.target.value);
              setReference(position(e.target.value));
            }}>{available.map(item => <option key={item.module}>{item.module}</option>)}</select>}
          <RefNav reference={reference} onNavigate={setReference} />
          <button className="ml-auto underline" onClick={() => setLines(!lines)}>{lines ? 'Paragraphs' : 'Verse by verse'}</button>
          {close && <button className="p-2 underline" onClick={close}>Close</button>}
          {retry && <button disabled={checking} onClick={retry} className="p-2 underline">{checking ? 'Connecting…' : 'Retry online'}</button>}
        </header>
        <main className="min-h-0 flex-1">
          <BibleReadingLayoutContext.Provider value={lines ? 'verse-by-verse' : 'paragraph'}>
            <ReaderPane key={code} module={code} focusMode localOnly reference={reference} onNavigate={setReference} />
          </BibleReadingLayoutContext.Provider>
        </main>
        <footer className="p-2 text-center text-xs text-muted">{edition.attribution}</footer>
      </div>
    </dialog>, document.body);
}
