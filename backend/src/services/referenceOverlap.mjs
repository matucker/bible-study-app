// Shared range matching for read-only personal commentary lookup.
// Inject the installed reference parser; do not maintain a second Bible canon.
export function parseIntervals(reference, toOsis) {
  if (typeof reference !== 'string' || !reference.trim()) return [];
  const osis = toOsis(reference);
  if (!osis) return [];
  const point = value => {
    const match = /^([1-3]?[A-Za-z]+)\.(\d+)\.(\d+)$/.exec(value);
    return match ? { book: match[1], chapter: Number(match[2]), verse: Number(match[3]),
      index: Number(match[2]) * 1000 + Number(match[3]) } : null;
  };
  return osis.split(',').flatMap(item => {
    const pieces = item.split('-');
    const start = point(pieces[0]), end = point(pieces[1] || pieces[0]);
    // Same-book intervals, matching the installed Scriptorium convention.
    return pieces.length <= 2 && start && end && start.book === end.book &&
      start.index <= end.index ? [{start,end}] : [];
  });
}
export function overlaps(a,b) {
  return a.some(x => b.some(y => x.start.book === y.start.book &&
    x.start.index <= y.end.index && y.start.index <= x.end.index));
}

export function publishedNoteSource(note) {
  if (!note.tags?.includes('tucker-notes-published')) return null;
  return note.tags.find((tag) => /^tucker-note-[a-f0-9]{32}$/.test(tag)) || null;
}

export function uniquePublishedNotes(notes, getNote = (note) => note) {
  const seen = new Set();
  return notes.filter((row) => {
    const source = publishedNoteSource(getNote(row));
    if (!source) return true;
    if (seen.has(source)) return false;
    seen.add(source);
    return true;
  });
}
export function matchingNotes(rows, reference, toOsis) {
  const focus = parseIntervals(reference, toOsis);
  if (!focus.length) return [];
  return rows.filter(row => overlaps(parseIntervals(row.reference,toOsis),focus))
    .sort((a,b) => Number(b.reference === reference)-Number(a.reference === reference) ||
      String(a.title||'').localeCompare(String(b.title||'')) ||
      String(a.id).localeCompare(String(b.id)));
}
export function chapterMarkers(rows, prefix, toOsis) {
  // Preserve the exact book spelling requested by the reading pane.
  if(typeof prefix !== 'string' || !prefix.endsWith(':'))return [];
  const chapter = parseIntervals(prefix.slice(0,-1),toOsis);
  if(chapter.length !== 1)return [];
  const {start,end} = chapter[0];
  if(start.chapter !== end.chapter || end.verse > 999)return [];
  const intervals = rows.flatMap(row=>parseIntervals(row.reference,toOsis));
  const result=[];
  for(let verse=start.verse;verse<=end.verse;verse++){
    const p={book:start.book,index:start.chapter*1000+verse};
    if(overlaps([{start:p,end:p}],intervals))result.push(prefix+verse);
  }
  return result;
}
