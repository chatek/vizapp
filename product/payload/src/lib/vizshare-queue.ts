import type { SubmitPayload } from './vizshare-client';

/**
 * Durable outbox for submissions that could not reach the broker.
 *
 * One IndexedDB database, one object store. A queued payload survives a reload,
 * which is the point: the desktop app may be closed, or the registry API down,
 * when the author hits Submit. No dependency, no IDB library.
 */

const DB_NAME = 'vizmaster-share';
const STORE = 'vizshare-queue';
const DB_VERSION = 1;
const MAX_BACKOFF_MS = 30 * 60_000;
const BASE_BACKOFF_MS = 60_000;

export interface QueuedShare {
  /** Auto-incremented key assigned by IndexedDB. */
  key: number;
  queuedAt: number;
  attempts: number;
  /** Earliest time the sheet should retry; grows exponentially per failure. */
  nextAttemptAt: number;
  lastError?: string;
  payload: SubmitPayload;
}

export class VizShareQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VizShareQueueError';
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(new VizShareQueueError(error instanceof Error ? error.message : 'This browser blocked local storage.'));
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key', autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new VizShareQueueError(request.error?.message ?? 'Could not open the local queue.'));
    request.onblocked = () => reject(new VizShareQueueError('The local queue is locked by another tab.'));
  });

  // A failed open must be retried on the next call, not cached forever.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

/** Runs one request and resolves after the transaction commits, so a write is durable. */
async function run<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    let result!: T;

    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(new VizShareQueueError(tx.error?.message ?? 'The local queue rejected the write.'));
    tx.onabort = () => reject(new VizShareQueueError(tx.error?.message ?? 'The local queue transaction was aborted.'));

    const request = operation(tx.objectStore(STORE));
    request.onsuccess = () => {
      result = request.result as T;
    };
  });
}

/** Stores a payload that failed to send; returns its queue key. */
export function queueAdd(payload: SubmitPayload): Promise<number> {
  const now = Date.now();
  const record: Omit<QueuedShare, 'key'> = { queuedAt: now, attempts: 0, nextAttemptAt: now, payload };
  return run<number>('readwrite', (store) => store.add(record));
}

/** Oldest first — the order retries should run in. */
export async function queueList(): Promise<QueuedShare[]> {
  const records = await run<QueuedShare[]>('readonly', (store) => store.getAll());
  return records.sort((a, b) => a.queuedAt - b.queuedAt);
}

export function queueRemove(key: number): Promise<undefined> {
  return run<undefined>('readwrite', (store) => store.delete(key));
}

/** Records a failed retry and pushes `nextAttemptAt` out by binary-exponential backoff. */
export async function queueMarkFailure(key: number, message: string): Promise<void> {
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new VizShareQueueError(tx.error?.message ?? 'The local queue rejected the update.'));
    tx.onabort = () => reject(new VizShareQueueError(tx.error?.message ?? 'The local queue update was aborted.'));

    const store = tx.objectStore(STORE);
    const request = store.get(key);
    request.onsuccess = () => {
      const record = request.result as QueuedShare | undefined;
      if (!record) return;
      const attempts = record.attempts + 1;
      const backoff = Math.min(BASE_BACKOFF_MS * 2 ** (attempts - 1), MAX_BACKOFF_MS);
      store.put({ ...record, attempts, lastError: message, nextAttemptAt: Date.now() + backoff });
    };
  });
}
