import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ReaderDiagnostics from '../components/ReaderDiagnostics.jsx';
import ReaderPane from '../components/ReaderPane.jsx';
import { api } from '../api/client.js';
import { startTrace, trace } from '../utils/readerDiagnostics.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('records a marked stall and retry without exporting response text, URLs or errors', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.spyOn(api, 'listCodexEntries').mockResolvedValue([]);
  let attempts = 0;
  vi.spyOn(api, 'getPassage').mockImplementation(async (_, ref) => {
    if (ref === 'Luke 13' && !attempts++) throw Object.assign(Error('private detail'), { status: 503 });
    return { verses: [{ bibleBookShortTitle: 'Luke', chapter: ref.split(' ')[1], verseNr: 1, content: 'private verse' }] };
  });
  const script = document.createElement('script');
  script.type = 'module';
  script.src = '/assets/index-abc.js?private';
  document.head.appendChild(script);
  expect(trace).toBeUndefined();
  const stop = startTrace();
  script.remove();
  const { container } = render(<ReaderPane module="BSB" reference="Luke 14:1" focusMode />);
  await act(async () => {});
  fireEvent.touchStart(container.firstElementChild);
  window.dispatchEvent(new Event('reader-mark'));
  await act(async () => vi.advanceTimersByTimeAsync(600));
  const report = stop();
  expect(trace).toBeUndefined();
  expect(report.build).toBe('index-abc.js');
  expect(JSON.stringify(report)).not.toMatch(/private|https?:/);
  const recorded = (event, fields) => expect(report.events).toContainEqual(expect.objectContaining({ event, ...fields }));
  recorded('failure', { key: 'Luke|13', status: 503 });
  recorded('backoff', { delay: 500 });
  recorded('snapshot', { touching: true, retries: ['Luke|13'] });
  recorded('request', { key: 'Luke|13', attempt: 2 });
  recorded('commit', { added: 'Luke|13' });
  recorded('render', { verses: 5 });
});

it('keeps chapter timing without retaining URL parameters or other requests', () => {
  let receive;
  const disconnect = vi.fn();
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = ['resource'];
    constructor(callback) { receive = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const stop = startTrace();
  const base = location.origin + '/api/bible/BSB/passage?ref=';
  receive({ getEntries: () => [
    { name: base + 'Luke%2022&private=secret', startTime: 100, responseStart: 360, duration: 385 },
    { name: base + 'private' },
    { name: location.origin + '/api/notes?ref=Luke%2022' },
  ] });
  const report = stop();
  expect(report.events.filter(e => e.event === 'network')).toEqual([
    expect.objectContaining({ key: 'Luke|22', firstByte: 260, duration: 385 }),
  ]);
  expect(JSON.stringify(report)).not.toMatch(/private|secret|https?:/);
  expect(disconnect).toHaveBeenCalled();
});

it('limits memory and keeps events in chronological order after wrapping', () => {
  const stop = startTrace();
  for (let i = 0; i < 6100; i++) trace('mark', { i });
  const { events, dropped } = stop();
  expect(events).toHaveLength(6000);
  expect(dropped).toBe(102);
  expect(events[0].i).toBe(101);
  expect(events.at(-1).event).toBe('stop');
});

it('stops automatically, offers a local file and releases it on discard', () => {
  vi.useFakeTimers();
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL });
  const close = vi.fn();
  const { unmount } = render(<ReaderDiagnostics onClose={close} />);
  fireEvent.click(screen.getByText('Mark 1'));
  expect(screen.getByText('Mark 2')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(300000));
  expect(trace).toBeUndefined();
  expect(screen.getByText('Save report')).toHaveAttribute('href', 'blob:test');
  fireEvent.click(screen.getByText('Discard'));
  expect(close).toHaveBeenCalled();
  unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:test');
});
