/**
 * Profile pictures from the chat apps. They are untrusted bytes: only small PNG, JPEG,
 * WebP and GIF images are kept, recognised by their content, not by what the app says they are.
 */
import type { MediaFile } from '../connectors/types.js';

export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type PictureType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** The image type that the first bytes show, or null for anything else, SVG included. */
export function pictureType(data: Buffer): PictureType | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(PNG)) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (data.length >= 6 && /^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}

/** The picture, typed by its content, or null when it is empty, too large or not an image this app shows. */
export function checkedPicture(file: MediaFile | null | undefined): MediaFile | null {
  if (!file || file.data.length === 0 || file.data.length > MAX_PICTURE_BYTES) return null;
  const mime = pictureType(file.data);
  return mime ? { data: file.data, mime, name: `picture.${mime.slice('image/'.length)}` } : null;
}

/** Downloads a picture from a chat app's servers over HTTPS, reading at most MAX_PICTURE_BYTES. */
export async function fetchPicture(url: string | null | undefined): Promise<MediaFile | null> {
  if (!url || !/^https:\/\//i.test(url)) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok || !res.body) return null;
  if (Number(res.headers.get('content-length') ?? 0) > MAX_PICTURE_BYTES) {
    await res.body.cancel();
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving the loop early cancels the download.
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_PICTURE_BYTES) return null;
    chunks.push(Buffer.from(chunk));
  }
  return checkedPicture({ data: Buffer.concat(chunks), mime: '' });
}
