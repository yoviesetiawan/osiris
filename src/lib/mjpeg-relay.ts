/**
 * MJPEG multipart relay — frame-accurate streaming without buffering.
 *
 * Parses an upstream `multipart/x-mixed-replace` stream into individual
 * frames as bytes arrive, validates each frame's JPEG magic, and re-emits a
 * clean multipart stream. At most one frame is ever held in memory; the
 * upstream connection is cancelled the moment the downstream client goes
 * away, so a closed browser tab never leaves an upstream stream running.
 */

const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const JPEG_EOI = [0xff, 0xd9];
/** No legitimate camera frame is larger than this; bigger means garbage. */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

export interface ParsedPart {
  headers: Record<string, string>;
  body: Uint8Array;
}

/** Extract the boundary parameter from a multipart content-type header. */
export function boundaryFromContentType(contentType: string | null | undefined): string | null {
  if (!contentType) return null;
  const m = /boundary="?([^";]+)"?/i.exec(contentType);
  return m ? m[1].trim() : null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function indexOf(haystack: Uint8Array, needle: number[], from: number): number {
  outer: for (let i = from; i + needle.length <= haystack.byteLength; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Incremental multipart frame parser. Feed arbitrary chunks; complete frames
 * come back. Frames split across any number of chunks are reassembled; bytes
 * before the first boundary and garbage between frames are discarded;
 * oversized frames are dropped rather than accumulated forever.
 */
export class MultipartFrameParser {
  private readonly boundary: number[];
  private buffer: Uint8Array = new Uint8Array(0);
  private inPart = false;
  private droppedOversized = 0;

  constructor(boundary: string) {
    this.boundary = [...new TextEncoder().encode(`--${boundary}`)];
  }

  get oversizedDrops(): number {
    return this.droppedOversized;
  }

  /** Feed a chunk; returns every frame completed by it. */
  feed(chunk: Uint8Array): ParsedPart[] {
    this.buffer = concat([this.buffer, chunk]);
    const out: ParsedPart[] = [];
    for (;;) {
      const first = indexOf(this.buffer, this.boundary, 0);
      if (first === -1) {
        // Keep only a boundary-length tail — the next boundary may span chunks.
        const keep = this.boundary.length + 2;
        if (this.buffer.byteLength > keep) this.buffer = this.buffer.slice(this.buffer.byteLength - keep);
        return out;
      }
      const next = indexOf(this.buffer, this.boundary, first + this.boundary.length);
      if (next === -1) {
        // Incomplete part: wait for more bytes unless it is already hopeless.
        const partBytes = this.buffer.byteLength - first;
        if (partBytes > MAX_FRAME_BYTES) {
          this.droppedOversized++;
          this.buffer = this.buffer.slice(first + this.boundary.length);
          continue;
        }
        if (first > 0) this.buffer = this.buffer.slice(first);
        return out;
      }
      const part = this.buffer.slice(first + this.boundary.length, next);
      this.buffer = this.buffer.slice(next);
      const parsed = parsePart(part);
      if (parsed) out.push(parsed);
    }
  }
}

function parsePart(part: Uint8Array): ParsedPart | null {
  // Part layout: optional CRLF, header lines, blank line, body, trailing CRLF.
  const text = new TextDecoder('latin1').decode(part.slice(0, Math.min(part.byteLength, 2048)));
  const splitAt = text.indexOf('\r\n\r\n');
  const sepLen = 4;
  const altSplit = splitAt === -1 ? text.indexOf('\n\n') : -1;
  const headerEnd = splitAt !== -1 ? splitAt : altSplit;
  if (headerEnd === -1 || headerEnd > 2048) return null;
  const headerText = text.slice(0, headerEnd);
  const bodyStart = headerEnd + (splitAt !== -1 ? sepLen : 2);
  const headers: Record<string, string> = {};
  for (const line of headerText.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  let body = part.slice(bodyStart);
  // Strip trailing CRLF before the next boundary.
  while (body.byteLength >= 2 && body[body.byteLength - 2] === 0x0d && body[body.byteLength - 1] === 0x0a) {
    body = body.slice(0, body.byteLength - 2);
  }
  if (!body.byteLength) return null;
  return { headers, body };
}

/** JPEG magic check on the first bytes of a frame body. */
export function isJpeg(body: Uint8Array): boolean {
  return body.byteLength >= 3 && body[0] === JPEG_MAGIC[0] && body[1] === JPEG_MAGIC[1] && body[2] === JPEG_MAGIC[2];
}

export interface RelayOptions {
  /** Boundary used in the re-emitted stream. */
  boundary?: string;
  /** Drop frames failing the JPEG magic check instead of passing them. Default true. */
  validateJpeg?: boolean;
  /** Called for every relayed frame — metrics/logging hooks. */
  onFrame?: (bytes: number) => void;
}

export interface MjpegRelay {
  response: Response;
  boundary: string;
}

/**
 * Build a proper relay Response from an upstream MJPEG response. Parses with
 * the upstream's own boundary, re-emits with ours. Returns null when the
 * upstream is not actually multipart — callers answer 502/415 instead of
 * relaying garbage.
 */
export function createMjpegRelay(
  upstream: Response,
  options: RelayOptions = {},
): MjpegRelay | null {
  const upstreamType = upstream.headers.get('content-type');
  const upstreamBoundary = boundaryFromContentType(upstreamType);
  if (!upstreamBoundary || !upstream.body) return null;

  const boundary = options.boundary ?? 'osirisrelay';
  const validate = options.validateJpeg ?? true;
  const encoder = new TextEncoder();
  const parser = new MultipartFrameParser(upstreamBoundary);
  const reader = upstream.body.getReader();

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Keep pulling upstream until at least one frame is emitted. A pull
      // that enqueues nothing is never repeated by the runtime — chunks that
      // complete no frame (they carry a partial one) must not end the pull.
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (!value) continue;
        let emitted = false;
        for (const part of parser.feed(value)) {
          if (validate && !isJpeg(part.body)) continue;
          const type = part.headers['content-type'] ?? 'image/jpeg';
          controller.enqueue(
            encoder.encode(`--${boundary}\r\nContent-Type: ${type}\r\nContent-Length: ${part.body.byteLength}\r\n\r\n`),
          );
          controller.enqueue(part.body);
          controller.enqueue(encoder.encode('\r\n'));
          options.onFrame?.(part.body.byteLength);
          emitted = true;
        }
        if (emitted) return;
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });

  const response = new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
  return { response, boundary };
}
