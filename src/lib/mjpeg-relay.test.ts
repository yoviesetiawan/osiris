import { describe, expect, it } from 'vitest';
import {
  MultipartFrameParser,
  boundaryFromContentType,
  createMjpegRelay,
  isJpeg,
} from './mjpeg-relay';

const enc = new TextEncoder();

function jpegFrame(seed: number, size = 64): Uint8Array {
  const body = new Uint8Array(size);
  body[0] = 0xff;
  body[1] = 0xd8;
  body[2] = 0xff;
  for (let i = 3; i < size - 2; i++) body[i] = (seed + i) % 256;
  body[size - 2] = 0xff;
  body[size - 1] = 0xd9;
  return body;
}

function multipartBytes(frames: Uint8Array[], boundary = 'frame'): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const f of frames) {
    parts.push(
      enc.encode(`--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${f.byteLength}\r\n\r\n`),
      f,
      enc.encode('\r\n'),
    );
  }
  // A frame is complete when the NEXT boundary arrives — close the last one.
  parts.push(enc.encode(`--${boundary}\r\n`));
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

describe('boundaryFromContentType', () => {
  it('extracts quoted and unquoted boundaries', () => {
    expect(boundaryFromContentType('multipart/x-mixed-replace; boundary=frame')).toBe('frame');
    expect(boundaryFromContentType('multipart/x-mixed-replace;boundary="my-boundary"')).toBe('my-boundary');
    expect(boundaryFromContentType('image/jpeg')).toBeNull();
    expect(boundaryFromContentType(null)).toBeNull();
  });
});

describe('MultipartFrameParser', () => {
  it('parses frames delivered in arbitrary chunk splits', () => {
    const frames = [jpegFrame(1, 100), jpegFrame(2, 150), jpegFrame(3, 80)];
    const data = multipartBytes(frames);
    const parser = new MultipartFrameParser('frame');
    const found: Uint8Array[] = [];
    // Feed one byte at a time — the worst possible fragmentation.
    for (let i = 0; i < data.byteLength; i++) {
      for (const part of parser.feed(data.slice(i, i + 1))) found.push(part.body);
    }
    expect(found).toHaveLength(3);
    expect(found[0]).toEqual(frames[0]);
    expect(found[2]).toEqual(frames[2]);
  });

  it('captures part headers', () => {
    const parser = new MultipartFrameParser('frame');
    const parts = parser.feed(multipartBytes([jpegFrame(1)]));
    expect(parts).toHaveLength(1);
    expect(parts[0].headers['content-type']).toBe('image/jpeg');
  });

  it('discards garbage before the first boundary', () => {
    const parser = new MultipartFrameParser('frame');
    const data = multipartBytes([jpegFrame(7)]);
    const withGarbage = new Uint8Array(data.byteLength + 20);
    withGarbage.set(enc.encode('random noise!!!!!\r\n'), 0);
    withGarbage.set(data, 20);
    const parts = parser.feed(withGarbage);
    expect(parts).toHaveLength(1);
  });

  it('drops oversized frames instead of buffering forever', () => {
    const parser = new MultipartFrameParser('b');
    // Declare a frame then push way past MAX_FRAME_BYTES with no next boundary.
    const big = new Uint8Array(5 * 1024 * 1024);
    big.set(enc.encode('--b\r\nContent-Type: image/jpeg\r\n\r\n'), 0);
    parser.feed(big);
    expect(parser.oversizedDrops).toBe(1);
  });

  it('waits for incomplete parts across the end of input without emitting junk', () => {
    const parser = new MultipartFrameParser('frame');
    const data = multipartBytes([jpegFrame(1, 100)]);
    const half = data.slice(0, Math.floor(data.byteLength / 2));
    expect(parser.feed(half)).toHaveLength(0);
    const rest = parser.feed(data.slice(half.byteLength));
    expect(rest).toHaveLength(1);
  });
});

describe('isJpeg', () => {
  it('accepts JPEG magic and rejects other bytes', () => {
    expect(isJpeg(jpegFrame(1))).toBe(true);
    expect(isJpeg(enc.encode('<html>not a jpeg</html>'))).toBe(false);
    expect(isJpeg(new Uint8Array(0))).toBe(false);
  });
});

describe('createMjpegRelay', () => {
  function fakeUpstream(frames: Uint8Array[], opts: { chunkBytes?: number; boundary?: string } = {}) {
    const data = multipartBytes(frames, opts.boundary ?? 'frame');
    const chunk = opts.chunkBytes ?? data.byteLength;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < data.byteLength; i += chunk) {
          controller.enqueue(data.slice(i, i + chunk));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': `multipart/x-mixed-replace; boundary=${opts.boundary ?? 'frame'}` },
    });
  }

  async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
    const out: Uint8Array[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) out.push(value);
    }
    return out;
  }

  it('re-emits validated frames with the relay boundary', async () => {
    const frames = [jpegFrame(1, 100), jpegFrame(2, 120)];
    const relay = createMjpegRelay(fakeUpstream(frames, { chunkBytes: 7 }));
    expect(relay).not.toBeNull();
    const chunks = await drain(relay!.response.body!);
    const text = new TextDecoder('latin1').decode(
      chunks.reduce((acc, c) => {
        const merged = new Uint8Array(acc.byteLength + c.byteLength);
        merged.set(acc, 0);
        merged.set(c, acc.byteLength);
        return merged;
      }, new Uint8Array(0)),
    );
    expect(text).toContain('--osirisrelay');
    expect(text).toContain('Content-Type: image/jpeg');
    expect(text).not.toContain('--frame\r\n');
    const ct = relay!.response.headers.get('content-type')!;
    expect(ct).toContain('multipart/x-mixed-replace');
    expect(ct).toContain('boundary=osirisrelay');
  });

  it('drops non-JPEG garbage frames', async () => {
    const garbage = enc.encode('<html>definitely not a frame</html>padding-padding-padding');
    const frames = [jpegFrame(1), garbage, jpegFrame(2)];
    const relay = createMjpegRelay(fakeUpstream(frames));
    const chunks = await drain(relay!.response.body!);
    const all = chunks.reduce((n, c) => n + c.byteLength, 0);
    const merged = new Uint8Array(all);
    let o = 0;
    for (const c of chunks) {
      merged.set(c, o);
      o += c.byteLength;
    }
    const count = new TextDecoder('latin1').decode(merged).split('--osirisrelay').length - 1;
    expect(count).toBe(2);
  });

  it('returns null for non-multipart upstreams', () => {
    const notMultipart = new Response('plain text', {
      headers: { 'Content-Type': 'text/plain' },
    });
    expect(createMjpegRelay(notMultipart)).toBeNull();
  });

  it('delivers frames before the upstream finishes — nothing is buffered whole', async () => {
    // An upstream that emits one frame, then hangs forever (a live camera
    // between frames). If the relay buffered the whole stream, the first
    // frame would never arrive.
    const frame = jpegFrame(1, 100);
    const oneFrame = multipartBytes([frame]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oneFrame);
        // Never closes — like a real camera.
      },
    });
    const upstream = new Response(stream, {
      headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' },
    });
    const relay = createMjpegRelay(upstream)!;
    const reader = relay.response.body!.getReader();
    const first = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('first frame never arrived — stream was buffered')), 2000)),
    ]);
    expect(first.done).toBe(false);
    expect(first.value!.byteLength).toBeGreaterThan(0);
    await reader.cancel();
  });

  it('cancelling the relay stream cancels the upstream reader', async () => {
    let upstreamCancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start() {
        // Never produces data — a hung camera.
      },
      cancel() {
        upstreamCancelled = true;
      },
    });
    const upstream = new Response(stream, {
      headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=f' },
    });
    const relay = createMjpegRelay(upstream)!;
    const reader = relay.response.body!.getReader();
    const pending = reader.read();
    await reader.cancel();
    await expect(pending).resolves.toBeDefined();
    expect(upstreamCancelled).toBe(true);
  });
});
