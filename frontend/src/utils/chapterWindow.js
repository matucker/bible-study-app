import { api } from '../api/client.js';
import { getAdjacentChapter } from './bibleBooks.js';

const MAX_SLOTS = 5;
const keyOf = ({ book, chapter }) => `${book}|${chapter}`;

// Each navigation owns its requests, timers and recently evicted Scripture.
// Only extend a contiguous edge, even when the two directions finish out of order.
export function createChapterWindow(module, initial, { commit, canDrop, atEdge, fail }) {
  const slots = [];
  const pending = new Map();
  const retries = new Map();
  const failures = new Map();
  const recent = new Map();
  let active = keyOf(initial);
  let direction = 1;
  let prefetchedSide = 0;
  let disposed = false;
  let layoutRetry;

  function needed(side, ahead = false) {
    if (!slots.length) return side === 0 ? initial : null;
    if (!side) return null;
    const index = slots.findIndex(slot => slot.key === active);
    const distance = side < 0 ? index : slots.length - 1 - index;
    if (distance > 2 || (distance === 2 && !ahead)) return null;
    const edge = side < 0 ? slots[0] : slots.at(-1);
    const target = getAdjacentChapter(edge.book, edge.chapter, side);
    if (target && !ahead && slots.length === MAX_SLOTS && !canDrop(side < 0 ? slots.at(-1) : slots[0], side)) {
      // A cached chapter can be waiting on layout, with no request or
      // scroll event left to trigger a fresh check. Never trim visible text.
      if (!disposed && !layoutRetry && atEdge?.(side) && !document.hidden) {
        layoutRetry = setTimeout(() => {
          layoutRetry = null;
          if (atEdge(side) && !document.hidden) fill();
        }, 500);
      }
      return null;
    }
    return target;
  }

  async function extend(side, ahead = false) {
    const target = needed(side, ahead);
    if (!target) return;
    const key = keyOf(target);
    if (pending.has(key) || retries.has(key) || (ahead && recent.has(key))) return;
    const controller = new AbortController();
    pending.set(key, controller);
    // A stalled prefetch owns the same key a swipe needs. Give the first
    // neighbor request a short deadline, then allow slower transfers.
    const deadline = side && !failures.has(key) ? 2500 : 15000;
    const timeout = setTimeout(() => controller.abort(), deadline);
    let verses;
    try {
      verses = recent.get(key);
      if (!verses) {
        // Release the pending key even if the transport ignores abort.
        const { signal } = controller;
        const cancelled = new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Chapter request timed out')), { once: true });
        });
        const result = await Promise.race([
          api.getPassage(module, `${target.book} ${target.chapter}`, signal),
          cancelled,
        ]);
        // SWORD can include the next book in a single-chapter book response.
        verses = result.verses?.filter(v => v.bibleBookShortTitle === target.book && Number(v.chapter) === target.chapter);
      }
      if (!verses?.length) throw new Error('Chapter unavailable');
    } catch (error) {
      const wanted = needed(side);
      if (disposed || !wanted || keyOf(wanted) !== key) return;
      if (!side) fail(error.message);
      const attempts = failures.get(key) || 0;
      failures.set(key, attempts + 1);
      // Once a reader reaches the last available chapter, no further
      // scroll event is guaranteed. Recheck that edge after a cooldown.
      const shouldRetry = () => attempts < 2 || (side && atEdge?.(side) && !document.hidden);
      const delay = [500, 2000, 10000][attempts] ?? 30000;
      const timer = shouldRetry() ? setTimeout(() => {
        if (!shouldRetry()) return retries.set(key, null);
        retries.delete(key);
        fill();
      }, delay) : null;
      retries.set(key, timer);
      return;
    } finally {
      clearTimeout(timeout);
      pending.delete(key);
    }

    if (disposed) return;
    failures.delete(key);
    recent.delete(key);
    const wanted = needed(side);
    const slot = { ...target, key, verses };
    let dropped;
    if (wanted && keyOf(wanted) === key) {
      if (side < 0) slots.unshift(slot);
      else slots.push(slot);
      if (slots.length > MAX_SLOTS) dropped = side < 0 ? slots.pop() : slots.shift();
      commit(slot, side, dropped);
      // A swipe can request lookahead while this same edge is in flight.
      // Once it lands, warm the next chapter without growing the window.
      if (side && prefetchedSide === side) extend(side, true);
    } else {
      dropped = slot;
    }
    if (dropped) {
      recent.set(dropped.key, dropped.verses);
      if (recent.size > MAX_SLOTS) recent.delete(recent.keys().next().value);
    }
  }

  function fill() {
    if (disposed) return;
    if (!slots.length) return extend(0);
    extend(direction);
    extend(-direction);
  }

  function recover() {
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear();
    failures.clear();
    fill();
  }

  window.addEventListener('online', recover);
  return {
    fill,
    // Fetch one chapter beyond the rendered edge while moving. The normal
    // commit-time check keeps it in the bounded cache until it is needed.
    prefetch(side) {
      if (disposed || !slots.length || prefetchedSide === side) return;
      prefetchedSide = side;
      extend(side, true);
    },
    contains: slot => slots.includes(slot),
    retryFailed() {
      if ([...retries.keys()].some(key => failures.get(key) >= 3)) recover();
    },
    focus(key) {
      const index = slots.findIndex(slot => slot.key === key);
      if (index < 0) return false;
      if (active !== key) {
        direction = Math.sign(index - slots.findIndex(slot => slot.key === active));
        active = key;
        prefetchedSide = 0;
        recover();
      }
      return true;
    },
    dispose() {
      disposed = true;
      clearTimeout(layoutRetry);
      window.removeEventListener('online', recover);
      for (const controller of pending.values()) controller.abort();
      for (const timer of retries.values()) clearTimeout(timer);
    },
  };
}
