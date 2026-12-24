import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { api } from '../api/client.js';

vi.mock('../components/AppShell.jsx', () => ({
  default: ({ auth }) => <div>
    <input aria-label="reader" defaultValue={auth.user?.id || 'guest'} />
    <button onClick={auth.logout}>Logout</button>
    <button onClick={() => auth.login({})}>Login</button>
  </div>,
}));
vi.mock('../components/BootstrapScreen.jsx', () => ({ default: () => <div>Setup</div> }));

beforeEach(() => {
  vi.spyOn(api, 'bootstrapStatus').mockResolvedValue({ setupRequired: false });
  vi.spyOn(api, 'me').mockResolvedValue({ user: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('requires a positive setup response and skips the session check for setup', async () => {
  api.bootstrapStatus.mockResolvedValue({ setupRequired: true });
  render(<App />);
  await screen.findByText('Setup');
  expect(api.me).not.toHaveBeenCalled();
});

it.each([
  [401, 'Session could not be verified'],
  [403, 'Access denied'],
  [503, 'Server unavailable'],
  [undefined, 'Unable to connect'],
])('blocks both workspaces after status %s until verified retry', async (status, message) => {
  const writes = vi.spyOn(Storage.prototype, 'setItem');
  api.bootstrapStatus.mockRejectedValueOnce({ status });
  render(<App />);
  await screen.findByText(message);
  expect(api.me).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(writes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Retry'));
  expect(await screen.findByRole('textbox')).toHaveValue('guest');
});

it('never treats malformed setup or session data as signed out', async () => {
  api.bootstrapStatus.mockResolvedValueOnce({});
  api.me.mockResolvedValueOnce({});
  render(<App />);
  await screen.findByText('Unable to connect');
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText('Unable to connect');
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('bounds a stalled session request', async () => {
  vi.useFakeTimers();
  api.me.mockImplementation(signal => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason))));
  render(<App />);
  await act(() => vi.advanceTimersByTimeAsync(5001));
  expect(screen.getByText('Connection timed out')).toBeVisible();
});

it('keeps edits for the same account and replaces them on confirmed expiry', async () => {
  api.me.mockResolvedValue({ user: { id: 'a' } });
  render(<App />);
  const reader = await screen.findByRole('textbox');
  fireEvent.change(reader, { target: { value: 'draft' } });
  api.me.mockRejectedValueOnce(new TypeError());
  fireEvent(window, new Event('offline'));
  await screen.findByText('Unable to connect');
  await expect(api.listNotes()).rejects.toThrow('Waiting for connection');
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(screen.getByRole('textbox')).toHaveValue('draft');
  api.me.mockResolvedValue({ user: null });
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(screen.getByRole('textbox')).toHaveValue('guest');
});

it('discards a late session response after logout and login', async () => {
  api.me.mockResolvedValue({ user: { id: 'a' } });
  vi.spyOn(api, 'logout').mockResolvedValue({});
  vi.spyOn(api, 'login').mockResolvedValue({ user: { id: 'b' } });
  render(<App />);
  await screen.findByRole('textbox');
  let finish;
  api.me.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => window.dispatchEvent(new Event('online')));
  await act(async () => fireEvent.click(screen.getByText('Logout')));
  expect(screen.getByRole('textbox')).toHaveValue('guest');
  await act(async () => fireEvent.click(screen.getByText('Login')));
  await act(async () => finish({ user: { id: 'a' } }));
  expect(screen.getByRole('textbox')).toHaveValue('b');
});

it('rechecks a signed-in session when a protected read returns 401', async () => {
  api.me.mockResolvedValueOnce({ user: { id: 'a' } });
  render(<App />);
  expect(await screen.findByRole('textbox')).toHaveValue('a');
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 401, json: async () => ({}) });
  await act(async () => { await expect(api.listNotes()).rejects.toMatchObject({ status: 401 }); });
  expect(screen.getByRole('textbox')).toHaveValue('guest');
});

it('keeps the workspace closed after a session denial and verifies logout before opening a guest session', async () => {
  api.me.mockRejectedValueOnce({ status: 403 });
  vi.spyOn(api, 'logout').mockResolvedValue({});
  render(<App />);
  await screen.findByText('Access denied');
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByText('Log out'));
  expect(await screen.findByRole('textbox')).toHaveValue('guest');
  expect(api.me).toHaveBeenCalledTimes(2);
});

it('never shares pending private reads when the server reports another account', async () => {
  api.me.mockResolvedValueOnce({ user: { id: 'a' } }).mockResolvedValue({ user: { id: 'b' } });
  render(<App />);
  expect(await screen.findByRole('textbox')).toHaveValue('a');
  let finish;
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ ok: true, json: async () => ['b'] });
  const read = () => api.getScriptureNotes('John 1');
  const old = read();
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(screen.getByRole('textbox')).toHaveValue('b');
  const fresh = read();
  finish({ ok: true, json: async () => ['a'] });
  await old;
  expect(fetch).toHaveBeenCalledTimes(2);
  await expect(fresh).resolves.toEqual(['b']);
});
