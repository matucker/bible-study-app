import { eligible, localChapter } from './offlineBibles.js';
import { api } from '../api/client.js';

// Keep markup (including footnote-only content) and original numbering intact.
export function hasVerseContent(verse) {
  return Boolean(verse.content?.trim());
}

export async function readChapter(moduleCode, bookOsis, chapter, signal, seq, localOnly = false) {
  if (eligible(moduleCode) && globalThis.isSecureContext) {
    const local = await localChapter(moduleCode, bookOsis, chapter).catch(() => null);
    if (signal?.aborted) throw signal.reason;
    if (local) return local;
  }
  if (localOnly) throw new Error('Download unavailable. Reconnect and repair this Bible.');
  const result = await api.getPassage(moduleCode, `${bookOsis} ${chapter}`, signal, seq);
  // SWORD can include the next book in a single-chapter book response.
  const verses = result.verses?.filter(v => v.bibleBookShortTitle === bookOsis && Number(v.chapter) === chapter);
  if (!verses?.length) throw new Error('Chapter unavailable');
  return verses;
}
