import { api } from '../api/client.js';

export async function readChapter(moduleCode, bookOsis, chapter, signal) {
  const result = await api.getPassage(moduleCode, `${bookOsis} ${chapter}`, signal);
  // SWORD can include the next book in a single-chapter book response.
  const verses = result.verses?.filter(v => v.bibleBookShortTitle === bookOsis && Number(v.chapter) === chapter);
  if (!verses?.length) throw new Error('Chapter unavailable');
  return verses;
}
