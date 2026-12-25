import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import OfflineReader from '../components/OfflineReader.jsx';
import OfflineStartup from '../components/OfflineStartup.jsx';
import { downloadBible, inspectBible, removeBible } from '../utils/offlineBibles.js';

vi.mock('../utils/offlineBibles.js', () => ({
  editions: [{ code: 'BSB', name: 'Berean Standard Bible' }],
  inspectBible: vi.fn(), downloadBible: vi.fn(), removeBible: vi.fn(), watchBible: () => () => {},
}));
vi.mock('../components/ReaderPane.jsx', () => ({
  default: ({ onNavigate }) => <button onClick={() => onNavigate('Jude 1:7')}>Jump</button>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it('flushes a position when the offline view closes before the debounce expires', () => {
  const show = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  try {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    const page = render(<OfflineReader available={[{ module: 'BSB' }]} />);
    fireEvent.click(screen.getByText('Jump'));
    page.unmount();
    expect(localStorage.getItem('offline-position:BSB')).toBe('Jude 1:7');
  } finally {
    HTMLDialogElement.prototype.showModal = show;
    HTMLDialogElement.prototype.close = close;
    localStorage.clear();
  }
});

it('keeps ordinary HTTP online without registering a worker or offering downloads', async () => {
  vi.stubGlobal('isSecureContext', false);
  render(<OfflineStartup />);
  await screen.findByText('Unavailable');
  expect(screen.queryByText('Download Bible')).toBeNull();
  expect(inspectBible).not.toHaveBeenCalled();
});

it('prepares startup on demand and reports readiness only after verifying both stores', async () => {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('caches', { keys: async () => [] });
  vi.stubGlobal('crypto', { subtle: {} });
  let registration;
  const active = {
    scriptURL: location.origin + '/offline-worker.js',
    postMessage: vi.fn((_, [port]) => port.postMessage(true)),
  };
  const register = vi.fn(async () => (registration = { active }));
  vi.stubGlobal('navigator', { locks: {}, serviceWorker: { getRegistration: async () => registration, register } });
  inspectBible.mockResolvedValueOnce(null).mockResolvedValue({ size: 6000000, updated: Date.now() });
  render(<OfflineStartup />);
  await screen.findByText('Off');
  expect(register).not.toHaveBeenCalled();
  expect(inspectBible).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Offline Reading'));
  await waitFor(() => expect(screen.getByText('Download Bible')).toBeEnabled());
  fireEvent.click(await screen.findByText('Download Bible'));
  await screen.findByText('Ready for offline reading');
  expect(register.mock.invocationCallOrder[0]).toBeLessThan(downloadBible.mock.invocationCallOrder[0]);
  expect(active.postMessage).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('Remove'));
  await screen.findByText('Download Bible');
  expect(removeBible).toHaveBeenCalledWith('BSB');
  expect(screen.getByText('Ready')).toBeInTheDocument();
});
