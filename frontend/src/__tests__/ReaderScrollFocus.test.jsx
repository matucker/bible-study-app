import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client.js';
import ReaderPane from '../components/ReaderPane.jsx';

const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

afterEach(() => {
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else delete HTMLElement.prototype.scrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(['shared line', 'slightly offset shared line', 'separate lines'])('tracks touch scroll on %s', async (layout) => {
  const separateLines = layout === 'separate lines';
  vi.useFakeTimers();
  let frameDelay = 16;
  vi.stubGlobal('requestAnimationFrame', (callback) => setTimeout(callback, frameDelay));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  let intersect;
  const sentinels = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback) { intersect = callback; }
    observe(element) { sentinels.push(element); }
    disconnect() {}
  });
  const scrollIntoView = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
  const verses = (chapter, texts) => texts.map((content, index) => ({
    bibleBookShortTitle: 'Luke', chapter, verseNr: index + 1, absoluteVerseNr: chapter * 100 + index, content,
  }));
  vi.spyOn(api, 'getPassage').mockImplementation(async (_, ref) => ({
    verses: ref === 'Luke 23'
      ? verses(23, ['First long verse', 'Short verse', 'Third long verse'])
      : ref === 'Luke 24' ? verses(24, ['Next chapter verse']) : [],
  }));
  vi.spyOn(api, 'listHighlights').mockResolvedValue([]);
  vi.spyOn(api, 'listCodexEntries').mockResolvedValue([]);
  const emit = vi.fn();

  function Reader() {
    const [reference, setReference] = useState('Luke 23:1');
    function scrollTo(ref) {
      emit(ref);
      setReference(ref);
    }
    return <>
      <output aria-label="Active Scripture">{reference}</output>
      <button onClick={() => setReference('Luke 23:2')}>Go to verse two</button>
      <ReaderPane module="ESV" reference={reference} focusMode onScrollNavigate={scrollTo} />
    </>;
  }

  const { container: wrapper } = render(<Reader />);
  await act(async () => {});
  await act(async () => intersect([{ target: sentinels.at(-1), isIntersecting: true }]));
  const verse = (chapter, number) => wrapper.querySelector(`[data-versekey="Luke-${chapter}-${number}"]`);
  const scroller = verse(23, 1).closest('.overflow-y-auto');
  Object.defineProperty(scroller, 'clientHeight', { value: 200 });
  const starts = separateLines ? [100, 170, 194, 266] : [100, layout === 'shared line' ? 100 : 102, 124, 220];
  [verse(23, 1), verse(23, 2), verse(23, 3), verse(24, 1)].forEach((element, index) => {
    if (separateLines) element.style.display = 'block';
    const firstLine = () => ({ top: starts[index] - scroller.scrollTop, height: 24 });
    vi.spyOn(element, 'getClientRects').mockImplementation(() => index === 1 ? [firstLine()] : [firstLine(), { top: firstLine().top + 24, height: 24 }]);
    vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => ({
      ...firstLine(), height: index === 1 ? 24 : 72,
    }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(700));

  async function scrollTo(position, time = 16) {
    scroller.scrollTop = position;
    fireEvent.scroll(scroller);
    await act(async () => vi.advanceTimersByTimeAsync(time));
  }

  function expectFocus(chapter, number) {
    expect(screen.getByLabelText('Active Scripture')).toHaveTextContent(`Luke ${chapter}:${number}`);
    expect(verse(chapter, number)).toHaveClass('bg-brass/10');
    expect(wrapper.querySelectorAll('[data-versekey].bg-brass\\/10')).toHaveLength(1);
  }

  fireEvent.touchStart(scroller);
  await scrollTo(separateLines ? 105 : 44);
  expectFocus(23, 2);
  await scrollTo(starts[2] - 70);
  expectFocus(23, 3);
  fireEvent.touchEnd(scroller);
  await scrollTo(starts[3] - 70, 120);
  expectFocus(24, 1);
  await scrollTo(starts[2] - 69);
  expectFocus(23, 3);
  await scrollTo(separateLines ? 105 : 44);
  expectFocus(23, 2);
  await scrollTo(34, 120);
  expectFocus(23, 1);

  // Scroll settling can update focus even before a delayed animation frame.
  frameDelay = 150;
  // A fast scroll can jump directly to the destination.
  emit.mockClear();
  await scrollTo(starts[3] - 70, 120);
  expect(emit.mock.calls).toEqual([['Luke 24:1']]);
  fireEvent.click(screen.getByText('Go to verse two'));
  expectFocus(23, 2);
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(scroller.scrollTop).toBe(starts[1] - 70 + 1);
});

it('restores indicators and opens the correct notes after a chapter leaves the window', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.spyOn(api, 'listHighlights').mockResolvedValue([]);
  vi.spyOn(api, 'listCodexEntries').mockResolvedValue([]);
  const counts = { 'Luke 24': { 1: 1, 2: 1, 3: 1, 53: 1 }, 'John 1': { 1: 1 } };
  const notes = vi.spyOn(api, 'getScriptureNotes').mockImplementation(async (ref, options) =>
    options?.details ? [{ id: ref, body: 'Fixture ' + ref }] : counts[ref] || {});
  vi.spyOn(api, 'getPassage').mockImplementation(async (_, ref) => {
    const [bibleBookShortTitle, chapter] = ref.split(' ');
    return { verses: Object.keys(counts[ref] || { 1: 0 }).map(verseNr => ({
      bibleBookShortTitle, chapter, verseNr, content: ref + ':' + verseNr,
    })) };
  });
  const pane = reference => <ReaderPane module="NASB1995" reference={reference} focusMode isLoggedIn />;
  const { container, rerender } = render(pane('Luke 24:1'));
  await act(async () => {});
  expect(notes).toHaveBeenCalledTimes(5);
  for (const ref of ['John 1:1', 'John 2:1', 'John 3:1', 'John 2:1', 'John 1:1', 'Luke 24:1']) {
    rerender(pane(ref));
    await act(async () => {});
    if (ref === 'John 3:1') expect(container.querySelector('[data-versekey="Luke-24-1"]')).toBeNull();
  }
  for (const [chapter, verses] of Object.entries(counts)) {
    for (const n of Object.keys(verses)) {
      const key = chapter.replace(' ', '-') + '-' + n;
      const verse = container.querySelector('[data-versekey="' + key + '"]');
      fireEvent.click(verse.querySelector('[aria-label="View 1 note"]'));
      expect(await screen.findByRole('dialog', { name: 'Notes on ' + chapter + ':' + n })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    }
  }
});

it('discards delayed chapters after changing translation and navigating elsewhere', async () => {
  vi.spyOn(api, 'listCodexEntries').mockResolvedValue([]);
  let finish;
  vi.spyOn(api, 'getPassage').mockImplementation(async (module, ref) => {
    if (module === 'NASB1995' && ref === 'Luke 23') await new Promise(resolve => { finish = resolve; });
    const [bibleBookShortTitle, chapter] = ref.split(' ');
    return { verses: [{ bibleBookShortTitle, chapter, verseNr: 1, content: module + ref }] };
  });
  const pane = (module, reference) => <ReaderPane module={module} reference={reference} focusMode />;
  const { rerender } = render(pane('NASB1995', 'Luke 24:1'));
  await screen.findByText('NASB1995John 1');
  rerender(pane('ESV2011', 'Luke 24:1'));
  await screen.findByText('ESV2011Luke 23');
  rerender(pane('ESV2011', 'Gen 1:1'));
  await screen.findByText('ESV2011Gen 2');
  await act(async () => finish());
  expect(screen.queryByText(/Luke/)).toBeNull();
});

function mockChapters(beforeLoad, verseNumbers = {}) {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.spyOn(api, 'listCodexEntries').mockResolvedValue([]);
  vi.spyOn(api, 'getPassage').mockImplementation(async (_, ref) => {
    await beforeLoad(ref);
    const [bibleBookShortTitle, chapter] = ref.split(' ');
    return { verses: [{ bibleBookShortTitle, chapter, verseNr: verseNumbers[ref] || 1, content: ref }] };
  });
}

it.each(['settle', 'next swipe', 'ignored write'])('preserves a touch prepend through %s', async (scenario) => {
  let release;
  mockChapters(ref => ref === 'Luke 20' ? new Promise(resolve => { release = resolve; }) : null);
  // Give the opening navigation a measured viewport before any neighbors arrive.
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500);
  const { container } = render(<ReaderPane module="NASB1995" reference="Luke 21:1" focusMode onScrollNavigate={vi.fn()} />);
  await act(async () => {});
  const root = container.firstElementChild;
  const top = root.firstElementChild;
  const verse = root.querySelector('[data-versekey="Luke-21-1"]');
  Object.defineProperty(root, 'scrollHeight', { value: 3000 });
  root.scrollTop = 200;
  verse.getBoundingClientRect = () => ({
    top: 300 + (root.querySelector('[data-versekey="Luke-20-1"]') ? 800 : 0)
      + (parseFloat(top.style.marginTop) || 0) - root.scrollTop,
  });
  fireEvent.touchStart(root);
  fireEvent.touchEnd(root);
  await act(async () => release());
  expect(root.scrollTop).toBe(200);
  expect(verse.getBoundingClientRect().top).toBe(100);
  await act(async () => vi.advanceTimersByTimeAsync(80));
  root.scrollTop = 175;
  fireEvent.scroll(root);
  await act(async () => vi.advanceTimersByTimeAsync(80));
  expect(root.scrollTop).toBe(175);
  expect(verse.getBoundingClientRect().top).toBe(125);
  if (scenario === 'next swipe') {
    // No quiet interval. Luke 20 must be reachable on this next gesture.
    fireEvent.touchStart(root);
  } else if (scenario === 'ignored write') {
    let y = 175;
    let ignore = true;
    Object.defineProperty(root, 'scrollTop', {
      get: () => y,
      set: value => { if (!ignore) y = value; },
    });
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(verse.getBoundingClientRect().top).toBe(125);
    ignore = false;
    await act(async () => vi.advanceTimersByTimeAsync(250));
  } else {
    await act(async () => vi.advanceTimersByTimeAsync(100));
  }
  expect(root.scrollTop).toBe(975);
  expect(verse.getBoundingClientRect().top).toBe(125);
  expect(top.style.marginTop).toBe('');
});

it.each([
  ['Luke 7', 12, 'Luke 6', 3500, 3],
  ['Luke 1', 80, 'Mark 16', 1627, 1],
  ['Mark 16', 20, 'Mark 15', 2683, 1],
])('holds %s:%i when WebKit rolls back a chapter adjustment', async (chapter, number, previous, height, losses) => {
  let release;
  mockChapters(ref => ref === previous ? new Promise(resolve => { release = resolve; }) : null,
    { [chapter]: number });
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500);
  const navigate = vi.fn();
  const { container } = render(<ReaderPane module="NASB1995" reference={chapter + ':' + number}
    focusMode onScrollNavigate={navigate} />);
  await act(async () => {});
  const root = container.firstElementChild;
  const verse = root.querySelector(`[data-versekey="${chapter.replace(' ', '-')}-${number}"]`);
  const neighbor = () => root.querySelector(`[data-versekey="${previous.replace(' ', '-')}-1"]`);
  let y = 200;
  let resets = 0;
  Object.defineProperties(root, {
    scrollHeight: { value: 10000 },
    scrollTop: {
      get: () => y,
      set(value) {
        const old = y;
        y = value;
        if (resets < losses) requestAnimationFrame(() => {
          resets++;
          y = old;
          // The compositor may revert before delivering a scroll event.
          if (resets % 2 === 0) fireEvent.scroll(root);
        });
      },
    },
  });
  const origin = () => 374 + (parseFloat(root.firstElementChild.style.marginTop) || 0) - y;
  verse.getBoundingClientRect = () => ({ height: 24, top: origin() + (neighbor() ? height : 0) });
  verse.getClientRects = () => [verse.getBoundingClientRect()];
  fireEvent.touchStart(root);
  await act(async () => release());
  neighbor().getClientRects = () => [{ height: 24, top: origin() }];
  fireEvent.touchEnd(root);
  for (let frame = 0; frame < 64; frame++) {
    await act(async () => vi.advanceTimersByTimeAsync(16));
    expect(verse.getBoundingClientRect().top).toBe(174);
  }
  expect(resets).toBe(losses);
  expect(y).toBe(200 + height);
  expect(navigate).not.toHaveBeenCalled();
  y = 200;
  fireEvent.scroll(root);
  await act(async () => vi.advanceTimersByTimeAsync(32));
  expect(navigate).toHaveBeenCalledWith(previous + ':1');
});

it('recovers at the bottom of John 1 after prefetch retries expire without an online event', async () => {
  let attempts = 0;
  mockChapters(ref => {
    if (ref === 'John 2' && ++attempts <= 3) throw Error('temporary failure');
  });
  const { container } = render(<ReaderPane module="NASB1995" reference="John 1:1" focusMode onScrollNavigate={vi.fn()} />);
  await act(async () => {});
  const root = container.firstElementChild;
  Object.defineProperties(root, { clientHeight: { value: 500 }, scrollHeight: { value: 2000 } });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(attempts).toBe(3);
  expect(root.querySelector('[data-versekey="John-2-1"]')).toBeNull();
  root.scrollTop = 1499.75;
  fireEvent.scroll(root);
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(attempts).toBe(4);
  expect(root.querySelector('[data-versekey="John-2-1"]')).toBeInTheDocument();
});
