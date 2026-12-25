// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { buildBibles } from '../../offline/buildBibles.js';
import { downloadBible, inspectBible, removeBible, watchBible } from '../utils/offlineBibles.js';
import { readChapter } from '../utils/readChapter.js';
import { api } from '../api/client.js';

const dir = mkdtempSync(join(tmpdir(), 'scriptkata-bsb-'));
const path = file => join(dir, 'bibles', 'BSB', file);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const download = (controller = new AbortController(), progress = () => {}) =>
  downloadBible('BSB', controller.signal, progress);
let manifest, files, getPassage;

beforeAll(() => buildBibles(dir));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { locks: { request: (...args) => args.at(-1)() } });
  getPassage = vi.spyOn(api, 'getPassage').mockRejectedValue(new Error('online'));
  manifest = JSON.parse(readFileSync(path('manifest.json')));
  files = new Map();
  vi.stubGlobal('fetch', vi.fn(async url => {
    const key = url.split('/').pop();
    const bytes = key === 'manifest.json' ? JSON.stringify(manifest) : files.get(key) ?? readFileSync(path(key));
    return new Response(bytes, { headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('verifies the full published canon, preserving source numbering, titles, notes and line breaks', async () => {
  const counts = { books: 0, chapters: 0, verses: 0, notes: 0 };
  for (const { digest } of Object.values(manifest.books)) {
    const bytes = readFileSync(path(digest + '.json'));
    expect(hash(bytes)).toBe(digest);
    const { chapters } = JSON.parse(bytes);
    counts.books++;
    counts.chapters += chapters.length;
    for (const verses of chapters) {
      counts.verses += verses.length;
      for (const v of verses) counts.notes += v.parts.filter(([type]) => type === 'note').length;
    }
  }
  expect(counts).toEqual({ books: 66, chapters: 1189, verses: 31086, notes: 4854 });
  await download();
  expect((await inspectBible('BSB')).size).toBeGreaterThan(6000000);
  const gen = await readChapter('BSB', 'Gen', 1);
  expect((await readChapter('BSB', 'John', 3))[15].content).toContain('<span class="words-of-christ"><em>');
  expect(gen[0].titles).toContain('The Creation');
  expect(gen[2].content).toContain('2 Corinthians 4:6');
  expect(gen[3].content).toContain('<em>was</em>');
  expect((await readChapter('BSB', 'Ps', 119)).at(-1).verseNr).toBe(176);
  expect((await readChapter('BSB', 'Hab', 3)).at(-1).content).toContain('With stringed instruments.');
  expect((await readChapter('BSB', 'Zech', 12))[0].verseNr).toBe(1);
  expect(getPassage).not.toHaveBeenCalled();
});

it('resumes only verified records after cancellation and rejects a corrupt chunk', async () => {
  const task = new AbortController();
  await expect(download(task, n => { if (n === 3) task.abort(); })).rejects.toThrow();
  expect(await inspectBible('BSB')).toEqual({ partial: true });
  await expect(readChapter('BSB', 'Gen', 1, undefined, undefined, true)).rejects.toThrow('Download unavailable');
  expect(getPassage).not.toHaveBeenCalled();
  const key = manifest.books.Num.digest + '.json';
  files.set(key, Buffer.alloc(manifest.books.Num.size));
  await expect(download()).rejects.toThrow('Incomplete');
  files.clear();
  fetch.mockClear();
  await download();
  expect(fetch).toHaveBeenCalledTimes(64);
});

it('survives a failed upgrade, escapes markup, notifies readers, and falls back after removal', async () => {
  const changed = vi.fn();
  const stop = watchBible('BSB', changed);
  await download();
  const book = JSON.parse(readFileSync(path(manifest.books.Gen.digest + '.json')));
  book.chapters[0][0].parts = [['', '<b>unsafe</b>']];
  const data = JSON.stringify(book);
  manifest.books.Gen = { digest: hash(data), size: Buffer.byteLength(data), hashes: book.chapters.map(c => hash(JSON.stringify(c))) };
  manifest.revision = hash(JSON.stringify(manifest.books));
  files.set(hash(data) + '.json', data);
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('Full', 'QuotaExceededError');
  });
  await expect(download()).rejects.toMatchObject({ name: 'QuotaExceededError' });
  put.mockRestore();
  expect((await readChapter('BSB', 'Gen', 1))[0].content).toContain('In the beginning');
  await download();
  expect((await readChapter('BSB', 'Gen', 1))[0].content).toBe('&lt;b>unsafe&lt;/b>');
  await removeBible('BSB');
  expect(changed).toHaveBeenCalledTimes(3);
  stop();
  expect(await inspectBible('BSB')).toBeNull();
  await expect(readChapter('BSB', 'Gen', 1)).rejects.toThrow('online');
});

it('detects misplaced chapters even in the correct order, then repairs only the affected book', async () => {
  await download();
  // Simulate a missing final key and an extra record with the correct bytes.
  const prefix = ['BSB', manifest.books.Gen.digest];
  await new Promise((resolve, reject) => {
    const open = indexedDB.open('scriptkata-bibles');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('books', 'readwrite');
      const store = tx.objectStore('books');
      const last = store.get([...prefix, 50]);
      last.onsuccess = () => {
        store.delete([...prefix, 50]);
        store.put(last.result, [...prefix, 51]);
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
  expect(await inspectBible('BSB')).toEqual({ partial: true });
  fetch.mockClear();
  await download();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await inspectBible('BSB')).size).toBeGreaterThan(0);
});

it('bounds the manifest and book response before parsing and rejects duplicate book identities', async () => {
  fetch.mockResolvedValueOnce(new Response(' '.repeat(262145), { headers: { 'Content-Type': 'application/json' } }));
  await expect(download()).rejects.toThrow('Oversized');
  const gen = manifest.books.Gen;
  files.set(gen.digest + '.json', Buffer.alloc(gen.size + 1));
  await expect(download()).rejects.toThrow('Oversized');
  manifest.books.Exod.digest = gen.digest;
  manifest.revision = hash(JSON.stringify(manifest.books));
  await expect(download()).rejects.toThrow('Incomplete');
  expect(await inspectBible('BSB')).toBeNull();
});

it('rejects incomplete manifests and unapproved modules, and preserves HTTP and storage-denied reading', async () => {
  expect(() => downloadBible('OTHER')).toThrow();
  expect(fetch).not.toHaveBeenCalled();
  delete manifest.books.Rev;
  await expect(download()).rejects.toThrow();
  expect(await inspectBible('BSB')).toBeNull();
  vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('denied'); });
  await expect(readChapter('BSB', 'John', 3)).rejects.toThrow('online');
  vi.stubGlobal('isSecureContext', false);
  await expect(readChapter('BSB', 'John', 3)).rejects.toThrow('online');
  expect(indexedDB.open).toHaveBeenCalledTimes(1);
});
