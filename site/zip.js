// Minimal ZIP writer (stored entries, ZIP64 when needed) and reader (stored or deflated entries).
'use strict';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(d) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

const hex8 = n => (n >>> 0).toString(16).padStart(8, '0');

class ZipWriter {
  constructor() { this.parts = []; this.central = []; this.offset = 0; this.count = 0; this.enc = new TextEncoder(); }

  /** Adds a file (Uint8Array or string). Returns its CRC-32. */
  add(name, data) {
    if (typeof data === 'string') data = this.enc.encode(data);
    const nameBytes = this.enc.encode(name);
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); // UTF-8 names
    h.setUint16(8, 0, true); h.setUint16(10, 0, true); h.setUint16(12, 0x21, true);           // stored, 1980-01-01
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, nameBytes.length, true); h.setUint16(28, 0, true);
    this.parts.push(h.buffer, nameBytes, data);
    const big = this.offset >= 0xFFFFFFFF;
    const c = new DataView(new ArrayBuffer(46 + (big ? 12 : 0)));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 45, true); c.setUint16(6, big ? 45 : 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, 0, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nameBytes.length, true); c.setUint16(30, big ? 12 : 0, true);
    c.setUint32(42, big ? 0xFFFFFFFF : this.offset, true);
    if (big) { c.setUint16(46, 1, true); c.setUint16(48, 8, true); c.setBigUint64(50, BigInt(this.offset), true); }
    this.central.push(new Uint8Array(c.buffer), nameBytes);
    this.offset += 30 + nameBytes.length + data.length;
    this.count++;
    return crc;
  }

  finish() {
    const cdStart = this.offset;
    const cdSize = this.central.reduce((s, p) => s + p.length, 0);
    const parts = this.parts.concat(this.central);
    const zip64 = this.count > 0xFFFF || cdStart + cdSize >= 0xFFFFFFFF;
    if (zip64) {
      const z = new DataView(new ArrayBuffer(56 + 20));
      z.setUint32(0, 0x06064b50, true); z.setBigUint64(4, 44n, true); z.setUint16(12, 45, true); z.setUint16(14, 45, true);
      z.setBigUint64(24, BigInt(this.count), true); z.setBigUint64(32, BigInt(this.count), true);
      z.setBigUint64(40, BigInt(cdSize), true); z.setBigUint64(48, BigInt(cdStart), true);
      z.setUint32(56, 0x07064b50, true); z.setBigUint64(64, BigInt(cdStart + cdSize), true); z.setUint32(72, 1, true);
      parts.push(z.buffer);
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, Math.min(this.count, 0xFFFF), true); e.setUint16(10, Math.min(this.count, 0xFFFF), true);
    e.setUint32(12, Math.min(cdSize, 0xFFFFFFFF), true); e.setUint32(16, zip64 ? 0xFFFFFFFF : cdStart, true);
    parts.push(e.buffer);
    return new Blob(parts, { type: 'application/zip' });
  }
}

/** Reads the entries of a ZIP Blob/File: [{name, crc, size, method, read(): Promise<Uint8Array>}] */
async function readZip(blob) {
  const tailSize = Math.min(blob.size, 65536 + 22);
  const tail = new DataView(await blob.slice(blob.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Ce fichier n\'est pas une archive .zip');
  let count = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOffset = tail.getUint32(eocd + 16, true);
  if (cdOffset === 0xFFFFFFFF || count === 0xFFFF) {
    // ZIP64: locator just before the end record
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== 0x07064b50) throw new Error('Archive ZIP64 non prise en charge');
    const z64 = Number(tail.getBigUint64(loc + 8, true));
    const rec = new DataView(await blob.slice(z64, z64 + 56).arrayBuffer());
    count = Number(rec.getBigUint64(32, true)); cdSize = Number(rec.getBigUint64(40, true)); cdOffset = Number(rec.getBigUint64(48, true));
  }
  const cd = new DataView(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const entries = [];
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true), crc = cd.getUint32(p + 16, true);
    let csize = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true);
    const nlen = cd.getUint16(p + 28, true), xlen = cd.getUint16(p + 30, true), clen = cd.getUint16(p + 32, true);
    let offset = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, p + 46, nlen));
    // ZIP64 extra field
    let x = p + 46 + nlen;
    const xend = x + xlen;
    while (x + 4 <= xend) {
      const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === 0xFFFFFFFF) { size = Number(cd.getBigUint64(q, true)); q += 8; }
        if (csize === 0xFFFFFFFF) { csize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (offset === 0xFFFFFFFF) { offset = Number(cd.getBigUint64(q, true)); }
      }
      x += 4 + len;
    }
    p = xend + clen;
    if (name.endsWith('/')) continue;
    entries.push({
      name, crc, size, method,
      async read() {
        const lh = new DataView(await blob.slice(offset, offset + 30).arrayBuffer());
        const start = offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = blob.slice(start, start + csize);
        if (method === 0) return new Uint8Array(await raw.arrayBuffer());
        if (method === 8) {
          const stream = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
          return new Uint8Array(await new Response(stream).arrayBuffer());
        }
        throw new Error('Méthode de compression non prise en charge pour ' + name);
      },
    });
  }
  return entries;
}
