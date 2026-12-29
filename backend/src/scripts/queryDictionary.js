import { parentPort } from 'node:worker_threads';
import { searchIndex } from '../services/dictionaryIndex.js';

parentPort.on('message', ({ id, file, q, offset }) => {
  try {
    const info = {};
    const rows = searchIndex(file, q, offset, info);
    parentPort.postMessage({ id, result: { rows, ...info } });
  } catch {
    parentPort.postMessage({ id, result: null });
  }
});
