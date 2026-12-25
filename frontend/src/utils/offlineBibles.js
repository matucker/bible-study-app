import { BIBLE_BOOKS } from './bibleBooks.js';

// Only reviewed, public editions. Never derive download rights from the SWORD catalog.
export const editions = [{ code: 'BSB', name: 'Berean Standard Bible' }];
export const eligible = code => editions.some(item => item.code === code);
const range = (...prefix) => IDBKeyRange.bound(prefix, [...prefix, []]);
const root = code => [code, 'active'];

function transaction(write, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('scriptkata-bibles', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('books');
    open.onerror = () => reject(open.error);
    open.onblocked = () => {
      // A blocked open can still succeed later. Never run a rejected write.
      open.onsuccess = () => open.result.close();
      reject(new Error('Storage busy'));
    };
    open.onsuccess = () => {
      const db = open.result;
      let tx;
      try {
        tx = db.transaction('books', write ? 'readwrite' : 'readonly');
        tx.onabort = () => reject(tx.error);
        const result = action(tx.objectStore('books'));
        tx.oncomplete = () => resolve(result?.result);
      } catch (error) {
        tx?.abort();
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

const get = key => transaction(false, store => store.get(key));
const keys = code => transaction(false, store => store.getAllKeys(range(code)));
const check = ok => { if (!ok) throw new Error('Incomplete Bible'); };
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

// Stored text is untrusted. Construct only the reader's known inline elements.
function renderPart([style, text, number]) {
  const value = escape(text);
  switch (style) {
    case '': return value;
    case 'break': return '<br>';
    case 'add': return '<em>' + value + '</em>';
    case 'wj-add': return '<span class="words-of-christ"><em>' + value + '</em></span>';
    case 'wj': return '<span class="words-of-christ">' + value + '</span>';
    case 'note':
      check(Number.isSafeInteger(number));
      return '<sup class="footnote-marker" data-note="' + value + '">' + number + '</sup>';
    default: throw new Error('Unknown formatting');
  }
}

const digestPattern = /^[a-f0-9]{64}$/;
async function validate(manifest, code) {
  check(eligible(code) && manifest.module === code && manifest.format === 1 &&
    typeof manifest.attribution === 'string' && digestPattern.test(manifest.revision));
  check(Object.keys(manifest.books).length === BIBLE_BOOKS.length);
  await verify(encode(manifest.books), manifest.revision);
  const seen = new Set();
  for (const { osis, chapters } of BIBLE_BOOKS) {
    const { size, digest, hashes } = manifest.books[osis];
    check(Array.isArray(hashes) && hashes.length === chapters && hashes.every(h => digestPattern.test(h)));
    check(!seen.has(digest));
    seen.add(digest);
    check(Number.isSafeInteger(size) && size > 0 && size < 2000000 && digestPattern.test(digest));
  }
  return manifest;
}

const encode = value => new TextEncoder().encode(JSON.stringify(value));
async function verify(bytes, expected) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  check(Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') === expected);
}

async function decode(bytes, digest) {
  await verify(bytes, digest);
  const verses = JSON.parse(new TextDecoder().decode(bytes));
  let last = 0;
  check(verses.length);
  return verses.map(({ verseNr, titles, parts }) => {
    check(Number.isSafeInteger(verseNr) && verseNr > last && titles.every(t => typeof t === 'string'));
    last = verseNr;
    const content = parts.map(renderPart).join('');
    check(content.trim());
    return { verseNr, titles, content, absoluteVerseNr: verseNr };
  });
}

async function verifyBook(chapters, entry) {
  check(chapters.length === entry.hashes.length);
  await Promise.all(chapters.map((bytes, i) => decode(bytes, entry.hashes[i])));
}

async function storedBook(code, entry) {
  // Values alone do not prove the records have the right chapter numbers.
  const prefix = range(code, entry.digest);
  let chapterKeys;
  const chapters = await transaction(false, store => {
    chapterKeys = store.getAllKeys(prefix);
    return store.getAll(prefix);
  });
  check(chapterKeys.result.every((key, i) => key.length === 3 && key[2] === i + 1));
  await verifyBook(chapters, entry);
}

export async function localChapter(code, osis, chapter) {
  const active = await get(root(code));
  if (!active) return;
  await validate(active, code);
  const entry = active.books[osis];
  const bytes = await get([code, entry.digest, chapter]);
  const verses = await decode(bytes, entry.hashes[chapter - 1]);
  return verses.map(v => ({ ...v, bibleBookShortTitle: osis, chapter }));
}

export async function inspectBible(code) {
  const active = await get(root(code));
  if (!active) return (await keys(code)).length ? { partial: true } : null;
  try {
    await validate(active, code);
    let size = 0;
    for (const book of BIBLE_BOOKS) {
      const entry = active.books[book.osis];
      await storedBook(code, entry);
      size += entry.size;
    }
    return { ...active, size };
  } catch {
    return { partial: true };
  }
}

async function fetchData(path, signal, limit) {
  const response = await fetch(path, { signal, cache: 'no-store', redirect: 'error', credentials: 'omit' });
  check(response.ok && response.headers.get('content-type')?.split(';')[0] === 'application/json');
  const reader = response.body.getReader();
  const buffer = new Uint8Array(limit);
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return buffer.subarray(0, size);
    if (size + value.length > limit) {
      await reader.cancel();
      throw new Error('Oversized Bible data');
    }
    buffer.set(value, size);
    size += value.length;
  }
}

// Serialize writers across tabs. Staged books are invisible until the manifest swap.
export function removeBible(code) {
  return navigator.locks.request('bible-' + code, async () => {
    await transaction(true, store => store.delete(range(code)));
    notify(code);
  });
}

export function downloadBible(code, signal, progress) {
  check(eligible(code));
  return navigator.locks.request('bible-' + code, { signal }, async () => {
    const base = '/bibles/' + code + '/';
    const metadata = await fetchData(base + 'manifest.json', signal, 256 * 1024);
    const manifest = await validate(JSON.parse(new TextDecoder().decode(metadata)), code);
    const active = await get(root(code));
    const { usage, quota } = await navigator.storage?.estimate?.().catch(() => null) || {};
    if (quota && usage >= quota) throw new DOMException('Storage full', 'QuotaExceededError');
    const keep = new Set(BIBLE_BOOKS.map(b => manifest.books[b.osis].digest));
    const stored = await keys(code);
    const old = new Set(Object.values(active?.books || {}).map(b => b?.digest).filter(d => digestPattern.test(d)));
    await transaction(true, store => {
      for (const key of stored) if (key[1] !== 'active' && !keep.has(key[1]) && !old.has(key[1])) store.delete(key);
    });
    let done = 0;
    let repaired = false;
    for (const book of BIBLE_BOOKS) {
      signal.throwIfAborted();
      const entry = manifest.books[book.osis];
      const valid = await storedBook(code, entry).then(() => true, () => false);
      if (!valid) {
        repaired = true;
        const bytes = await fetchData(base + entry.digest + '.json', signal, entry.size);
        check(bytes.byteLength === entry.size);
        await verify(bytes, entry.digest);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        check(data.book === book.osis);
        const chapters = data.chapters.map(encode);
        await verifyBook(chapters, entry);
        signal.throwIfAborted();
        await transaction(true, store => {
          store.delete(range(code, entry.digest));
          chapters.forEach((chapter, i) => store.put(chapter, [code, entry.digest, i + 1]));
        });
      }
      progress(++done, BIBLE_BOOKS.length);
    }
    signal.throwIfAborted();
    await transaction(true, store => {
      for (const digest of old) if (!keep.has(digest)) store.delete(range(code, digest));
      store.put({ ...manifest, updated: Date.now() }, root(code));
    });
    if (repaired || active?.revision !== manifest.revision) notify(code);
  });
}

// Discard pending reads and the scroll window after an edition changes.
const changes = new EventTarget();
let channel;
function broadcast() {
  try {
    channel ??= new BroadcastChannel('scriptkata-bibles');
    channel.onmessage = event => changes.dispatchEvent(new Event(event.data));
    return channel;
  } catch { /* Same-tab updates still work. */ }
}

function notify(code) {
  changes.dispatchEvent(new Event(code));
  broadcast()?.postMessage(code);
}

export function watchBible(code, refresh) {
  if (!eligible(code)) return;
  broadcast();
  changes.addEventListener(code, refresh);
  return () => changes.removeEventListener(code, refresh);
}
