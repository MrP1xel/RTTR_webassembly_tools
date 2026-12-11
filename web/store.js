// Edited images, kept in IndexedDB so they survive a reload.
// Record: {key, source, item, file, w, h, nx, ny, type, rgba: ArrayBuffer, time}
//   key = source + '|' + item; source = path of the game file; item = "42" or "0/42"; file = path of the PNG in its folder
'use strict';

const EditStore = (() => {
  let dbPromise = null;
  const mem = new Map(); // also used when IndexedDB is not available (private browsing)

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise(resolve => {
        try {
          const req = indexedDB.open('s2-asset-edits', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('edits', { keyPath: 'key' });
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
      });
    }
    return dbPromise;
  }

  async function tx(mode, fn) {
    const db = await open();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const t = db.transaction('edits', mode);
      const r = fn(t.objectStore('edits'));
      t.oncomplete = () => resolve(r && r.result);
      t.onerror = () => reject(t.error);
    });
  }

  return {
    key: (source, item) => source + '|' + item,
    async load() {
      try {
        const all = await tx('readonly', s => s.getAll());
        if (all) for (const r of all) mem.set(r.key, r);
      } catch (e) { console.warn('IndexedDB', e); }
      return mem;
    },
    get: key => mem.get(key),
    has: key => mem.has(key),
    all: () => Array.from(mem.values()),
    get size() { return mem.size; },
    async put(rec) {
      rec.time = Date.now();
      mem.set(rec.key, rec);
      try { await tx('readwrite', s => s.put(rec)); } catch (e) { console.warn('IndexedDB', e); }
    },
    /** Writes many records in one transaction (much faster than one put each); removes the keys in `removed` */
    async putMany(recs, removed) {
      const now = Date.now();
      for (const r of recs) { r.time = now; mem.set(r.key, r); }
      for (const k of removed || []) mem.delete(k);
      try {
        await tx('readwrite', s => { for (const r of recs) s.put(r); for (const k of removed || []) s.delete(k); });
      } catch (e) { console.warn('IndexedDB', e); }
    },
    async remove(key) {
      mem.delete(key);
      try { await tx('readwrite', s => s.delete(key)); } catch (e) { console.warn('IndexedDB', e); }
    },
    async clear() {
      mem.clear();
      try { await tx('readwrite', s => s.clear()); } catch (e) { console.warn('IndexedDB', e); }
    },
  };
})();
