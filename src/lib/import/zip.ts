/**
 * Just enough ZIP reading to open a Todoist backup: the CSV files in it, stored or deflated.
 * The file is untrusted, so the unpacked size is counted as it is produced, not read from headers.
 */
import { ImportError } from './csv';

const MAX_ENTRIES = 500;
const BAD = 'That zip file could not be read. Unzip it and choose the CSV files instead.';

export const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] <= 0x05;

async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new ImportError('That zip unpacks to more than the 5 MB limit.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The .csv files in the archive (folders dropped from their names), at most `maxBytes` in total. */
export async function readCsvZip(bytes: Uint8Array, maxBytes: number): Promise<Array<{ name: string; bytes: Uint8Array }>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is last, followed only by a comment of at most 64 KB.
  let end = bytes.length - 22;
  while (end >= 0 && end >= bytes.length - 22 - 0xffff && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new ImportError(BAD);
  const count = view.getUint16(end + 10, true);
  if (count > MAX_ENTRIES) throw new ImportError('That zip holds too many files.');

  const files: Array<{ name: string; bytes: Uint8Array }> = [];
  let total = 0;
  let at = view.getUint32(end + 16, true);
  try {
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw new ImportError(BAD);
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const packed = view.getUint32(at + 20, true);
      const nameLength = view.getUint16(at + 28, true);
      const local = view.getUint32(at + 42, true);
      const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);

      const name = path.split('/').pop()!;
      if (!/\.csv$/i.test(name) || name.startsWith('.') || path.startsWith('__MACOSX/')) continue;
      if (flags & 1 || (method !== 0 && method !== 8)) throw new ImportError(BAD); // encrypted or unknown
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + packed > bytes.length) throw new ImportError(BAD);
      const data = bytes.subarray(start, start + packed);
      const content = method === 8 ? await inflate(data, maxBytes - total) : data;
      total += content.length;
      if (total > maxBytes) throw new ImportError('That zip unpacks to more than the 5 MB limit.');
      files.push({ name, bytes: content });
    }
  } catch (e) {
    // Offsets pointing outside the file, or damaged compressed data.
    throw e instanceof ImportError ? e : new ImportError(BAD);
  }
  if (files.length === 0) throw new ImportError('There are no CSV files in that zip.');
  return files;
}
