/**
 * Batch 71: a tiny ZIP writer (store only, no compression) — enough to hand over one employee's spreadsheet and
 * document files as a single download, with no new dependency. Files are already-compressed formats (xlsx, pdf,
 * jpg), so storing them loses nothing.
 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A file name that is safe inside a zip on Windows, macOS and Linux; Arabic letters are kept. */
export function safeZipName(name: string): string {
  const cleaned = String(name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_").trim();
  return (cleaned || "file").slice(0, 150);
}

/** Give every entry a different path: "id.pdf", "id (2).pdf", … */
export function uniqueZipPaths(paths: string[]): string[] {
  const seen = new Map<string, number>();
  return paths.map(p => {
    const key = p.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n === 1) return p;
    const dot = p.lastIndexOf(".");
    const slash = p.lastIndexOf("/");
    return dot > slash + 0 && dot > 0 ? `${p.slice(0, dot)} (${n})${p.slice(dot)}` : `${p} (${n})`;
  });
}

export type ZipEntry = { path: string; data: Uint8Array };
/** 4 GB and 65,535 entries are the limits of the plain ZIP format this writes. */
export const ZIP_MAX_BYTES = 0xffffffff;
export const ZIP_MAX_ENTRIES = 0xffff;

export function zipStore(entries: ZipEntry[], when: Date = new Date()): Uint8Array {
  if (entries.length > ZIP_MAX_ENTRIES) throw new Error("Too many files for one zip.");
  const enc = new TextEncoder();
  const dosTime = ((when.getHours() & 31) << 11) | ((when.getMinutes() & 63) << 5) | ((when.getSeconds() >> 1) & 31);
  const dosDate = (((Math.max(1980, when.getFullYear()) - 1980) & 127) << 9) | (((when.getMonth() + 1) & 15) << 5) | (when.getDate() & 31);
  const paths = uniqueZipPaths(entries.map(e => e.path));
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  entries.forEach((entry, i) => {
    const name = enc.encode(paths[i]!);
    const crc = crc32(entry.data);
    const size = entry.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);            // names are UTF-8
    local.setUint16(8, 0, true);                 // stored
    local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    const head = new DataView(new ArrayBuffer(46));
    head.setUint32(0, 0x02014b50, true); head.setUint16(4, 20, true); head.setUint16(6, 20, true);
    head.setUint16(8, 0x0800, true); head.setUint16(10, 0, true);
    head.setUint16(12, dosTime, true); head.setUint16(14, dosDate, true);
    head.setUint32(16, crc, true); head.setUint32(20, size, true); head.setUint32(24, size, true);
    head.setUint16(28, name.length, true);
    head.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, entry.data);
    central.push(new Uint8Array(head.buffer), name);
    offset += 30 + name.length + size;
    if (offset > ZIP_MAX_BYTES) throw new Error("The files are too large for one zip (over 4 GB).");
  });
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const p of [...parts, ...central, new Uint8Array(end.buffer)]) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Batch 75 (re-audit R8): a file that would not fit the zip is refused BEFORE it is held in memory.
 */
/** The body of a response, or null when it is larger than `budget` bytes. Never holds more than `budget` in memory. */
export async function readWithinBudget(res: Response, budget: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > budget) { await res.body?.cancel().catch(() => {}); return null; }
  const reader = res.body?.getReader();
  if (!reader) { const all = new Uint8Array(await res.arrayBuffer()); return all.length > budget ? null : all; }
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > budget) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
