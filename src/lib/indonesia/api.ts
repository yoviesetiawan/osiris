/**
 * Standard API envelope for the CCTV Indonesia platform.
 * Routes return NextResponse.json(ok(...)) / NextResponse.json(fail(...), {status}).
 */
export interface ApiOk<T> {
  ok: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiFail {
  ok: false;
  error: { code: string; message: string };
}

export function ok<T>(data: T, meta?: Record<string, unknown>): ApiOk<T> {
  return meta ? { ok: true, data, meta } : { ok: true, data };
}

export function fail(code: string, message: string): ApiFail {
  return { ok: false, error: { code, message } };
}
