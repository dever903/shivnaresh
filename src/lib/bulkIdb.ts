export type BulkFolder =
  | 'ready'
  | 'generated'
  | 'edited'
  | 'watermark'
  | 'bg'
  | 'originals'
  | 'bin';

export interface StoredBulkItem {
  id: string;
  name: string;
  blob: Blob;
  thumbBlob?: Blob;
  folder: BulkFolder;
  prevFolder?: Exclude<BulkFolder, 'bin'>;
  sourceId?: string;
  badge?: string;
  width: number;
  height: number;
  createdAt: number;
}

const DB_NAME = 'pixeljadu_bulk_studio_v1';
const STORE_NAME = 'items';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function idbGetAllItems(): Promise<StoredBulkItem[]> {
  try {
    const db = await openDb();
    return await new Promise<StoredBulkItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result) ? (req.result as StoredBulkItem[]) : [];
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function idbPutItems(items: StoredBulkItem[]): Promise<void> {
  if (items.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const it of items) store.put(it);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Local browser storage write failed'));
    tx.onabort = () => reject(tx.error || new Error('Local browser storage quota exceeded'));
  });
}

export async function idbDeleteItems(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const id of ids) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Local browser storage delete failed'));
    tx.onabort = () => reject(tx.error || new Error('Local browser storage delete aborted'));
  });
}
