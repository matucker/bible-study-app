import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, getNoteVersion, subscribeToNoteChanges } from '../api/client.js';

export default function useScriptureNotes(verses, isLoggedIn) {
  const [noteIndicators, setNoteIndicators] = useState({});
  const noteVersion = useSyncExternalStore(subscribeToNoteChanges, getNoteVersion);
  const visibleChapters = useMemo(() => [...new Set(
    verses.map((verse) => `${verse.bibleBookShortTitle} ${verse.chapter}`)
  )].join('|'), [verses]);

  const requests = useRef(new Map());
  useEffect(() => {
    requests.current.clear();
  }, [isLoggedIn, noteVersion]);

  useEffect(() => {
    if (!isLoggedIn || !visibleChapters) {
      requests.current.clear();
      setNoteIndicators({});
      return;
    }
    let active = true;
    const chapters = visibleChapters.split('|');
    const current = requests.current;
    for (const key of current.keys()) {
      if (!chapters.includes(key)) current.delete(key);
    }
    Promise.allSettled(chapters.map((chapter) => {
      if (!current.has(chapter)) current.set(chapter, api.getScriptureNotes(chapter));
      return current.get(chapter);
    })).then((results) => {
      if (!active) return;
      setNoteIndicators((previous) => Object.fromEntries(results.map((result, index) => {
        const chapter = chapters[index];
        if (result.status === 'rejected') current.delete(chapter);
        return [chapter, result.status === 'fulfilled' ? result.value : previous[chapter]];
      })));
    });
    return () => { active = false; };
  }, [isLoggedIn, visibleChapters, noteVersion]);

  const countNotes = (verse) => isLoggedIn
    ? noteIndicators[`${verse.bibleBookShortTitle} ${verse.chapter}`]?.[verse.verseNr] ?? 0
    : 0;
  return { countNotes, noteVersion };
}
