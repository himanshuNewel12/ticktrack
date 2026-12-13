/**
 * Upload allow-list (finding F-13). A file is accepted only when its extension is listed
 * here AND its first bytes match that type. The stored / served content type comes from
 * this table, never from the client.
 */

type SignatureCheck = (head: Buffer) => boolean;

const startsWith = (...bytes: number[]): SignatureCheck => (head) =>
  head.length >= bytes.length && bytes.every((b, i) => head[i] === b);

const ascii = (text: string, offset = 0): SignatureCheck => (head) =>
  head.length >= offset + text.length && head.toString('latin1', offset, offset + text.length) === text;

const isoMedia: SignatureCheck = ascii('ftyp', 4);
const zip: SignatureCheck = startsWith(0x50, 0x4b, 0x03, 0x04);
const ole: SignatureCheck = startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
const riff = (format: string): SignatureCheck => (head) => ascii('RIFF')(head) && ascii(format, 8)(head);
const mp3: SignatureCheck = (head) =>
  ascii('ID3')(head) || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
/** Plain text: no NUL bytes in the sampled head. */
const text: SignatureCheck = (head) => !head.includes(0x00);

export const ALLOWED_FILE_TYPES: Record<string, { mime: string; check: SignatureCheck }> = {
  pdf: { mime: 'application/pdf', check: ascii('%PDF-') },
  png: { mime: 'image/png', check: startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  jpg: { mime: 'image/jpeg', check: startsWith(0xff, 0xd8, 0xff) },
  jpeg: { mime: 'image/jpeg', check: startsWith(0xff, 0xd8, 0xff) },
  gif: { mime: 'image/gif', check: ascii('GIF8') },
  webp: { mime: 'image/webp', check: riff('WEBP') },
  heic: { mime: 'image/heic', check: isoMedia },
  heif: { mime: 'image/heif', check: isoMedia },
  doc: { mime: 'application/msword', check: ole },
  xls: { mime: 'application/vnd.ms-excel', check: ole },
  ppt: { mime: 'application/vnd.ms-powerpoint', check: ole },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: zip },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: zip },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', check: zip },
  odt: { mime: 'application/vnd.oasis.opendocument.text', check: zip },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', check: zip },
  odp: { mime: 'application/vnd.oasis.opendocument.presentation', check: zip },
  zip: { mime: 'application/zip', check: zip },
  rtf: { mime: 'application/rtf', check: ascii('{\\rtf') },
  txt: { mime: 'text/plain', check: text },
  csv: { mime: 'text/csv', check: text },
  mp4: { mime: 'video/mp4', check: isoMedia },
  mov: { mime: 'video/quicktime', check: isoMedia },
  m4a: { mime: 'audio/mp4', check: isoMedia },
  mp3: { mime: 'audio/mpeg', check: mp3 },
  wav: { mime: 'audio/wav', check: riff('WAVE') },
};

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Returns the safe content type for an accepted file, or null when it is not allowed. */
export function detectAllowedType(fileName: string, buffer: Buffer): string | null {
  const type = ALLOWED_FILE_TYPES[fileExtension(fileName)];
  if (!type || !buffer?.length) return null;
  return type.check(buffer.subarray(0, 8192)) ? type.mime : null;
}

/** Content type to serve a stored key with: from its extension, else a download-only type. */
export function contentTypeForKey(key: string): string {
  return ALLOWED_FILE_TYPES[fileExtension(key)]?.mime ?? 'application/octet-stream';
}
