export const PAGE_SIZE = 50;

export interface CursorValue {
  createdAt: Date;
  id: string;
}

/** Encode a `(createdAt, id)` tuple into an opaque URL-safe cursor. */
export function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
}

/** Decode a cursor string, returning null when malformed. */
export function decodeCursor(raw: string | undefined): CursorValue | null {
  if (!raw) return null;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const sep = decoded.indexOf('|');
    if (sep <= 0 || sep >= decoded.length - 1) return null;
    const datePart = decoded.slice(0, sep);
    const idPart = decoded.slice(sep + 1);
    const ms = Date.parse(datePart);
    if (Number.isNaN(ms)) return null;
    return { createdAt: new Date(ms), id: idPart };
  } catch {
    return null;
  }
}
