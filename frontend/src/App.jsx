import { useLayoutEffect, useRef } from 'react';
import BootstrapScreen from './components/BootstrapScreen.jsx';
import AppShell from './components/AppShell.jsx';
import { BibleReadingLayoutContext } from './contexts/BibleReadingLayoutContext.js';
import { useAuth } from './hooks/useAuth.js';

function ConnectionScreen({ auth }) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    if (dialog.current.showModal) dialog.current.showModal();
    else dialog.current.open = true;
  }, []);
  useLayoutEffect(() => {
    if (!auth.checking) dialog.current.querySelector('button').focus();
  }, [auth.checking]);

  return (
    <dialog ref={dialog} aria-labelledby="connection" onCancel={e => e.preventDefault()}
      onKeyDown={e => e.stopPropagation()}
      className="m-0 h-dvh max-h-none w-full max-w-none bg-ink text-parchment backdrop:bg-ink">
      <div className="flex min-h-full flex-col lg:flex-row">
        <header className="flex items-center gap-2 border-b border-rule px-5 py-4 lg:w-56 lg:items-start lg:border-b-0 lg:border-r">
          <img src="/logo.svg" alt="" className="h-8 w-8" />
          <span className="font-heading text-lg tracking-wide">ScriptKata</span>
        </header>
        <main className="m-auto max-w-md p-6 text-center">
          <h1 id="connection" role="status" className="font-display text-xl">
            {auth.checking ? 'Connecting…' : auth.error}
          </h1>
          <p className="my-4 text-sm">Bible text and study resources require a connection to the server.</p>
          <button disabled={auth.checking} onClick={auth.refresh}
            className="rounded border border-brass px-4 py-2 text-brass disabled:opacity-50">Retry</button>
          {auth.denied && <button className="ml-4 underline" disabled={auth.checking}
            onClick={() => auth.logout().catch(auth.refresh)}>Log out</button>}
        </main>
      </div>
    </dialog>
  );
}

export default function App() {
  const auth = useAuth();

  return (
    <>
      {!auth.loading && (auth.setupRequired
        ? <BootstrapScreen onComplete={auth.bootstrap} />
        : <BibleReadingLayoutContext.Provider value={auth.user?.bibleReadingLayout ?? 'paragraph'}>
            <AppShell key={auth.user?.id ?? 'guest'} auth={auth} />
          </BibleReadingLayoutContext.Provider>)}
      {(auth.loading || auth.error) && <ConnectionScreen auth={auth} />}
    </>
  );
}
