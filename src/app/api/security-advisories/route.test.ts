import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

const RSS = `<?xml version="1.0"?><rss><channel>
<item><title>Haiti - Level 4: Do Not Travel</title><link>https://travel.state.gov/x/haiti</link><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>Do not travel due to crime and kidnapping.</p>]]></description></item>
<item><title>Japan - Level 1: Exercise Normal Precautions</title><link>https://travel.state.gov/x/japan</link><pubDate>Sun, 30 Nov 2026 10:00:00 GMT</pubDate><description>Exercise normal precautions.</description></item>
<item><title>Haiti - Security Alert: Demonstrations</title><link>https://travel.state.gov/x/haiti2</link><pubDate>Tue, 02 Dec 2026 10:00:00 GMT</pubDate><description>Monitor local media.</description></item>
<item><title>Atlantis - Level 9: Not A Level</title><link>https://x</link><pubDate>Wed, 03 Dec 2026 10:00:00 GMT</pubDate><description>bad level</description></item>
</channel></rss>`;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('GET /api/security-advisories', () => {
  it('rolls items up to one marker per country with worst level', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(RSS, { status: 200 })));
    const GET = await freshGET();
    const res = await GET();
    expect(res.status).toBe(200);
    const d = await res.json();
    const haiti = d.countries.find((c: any) => c.iso === 'HT');
    expect(haiti).toBeTruthy();
    expect(haiti.level).toBe(4);
    expect(haiti.level_label).toBe('Do Not Travel');
    expect(haiti.alerts).toBe(1); // the Security Alert item counts separately
    expect(haiti.latest.title).toContain('Security Alert'); // newest item wins
    expect(Number.isFinite(haiti.lat)).toBe(true);
    const japan = d.countries.find((c: any) => c.iso === 'JP');
    expect(japan.level).toBe(1);
    expect(d.countries.some((c: any) => c.country === 'Atlantis')).toBe(false); // unresolved country skipped
  });

  it('502s on upstream failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down'); }));
    const GET = await freshGET();
    expect((await GET()).status).toBe(502);
  });
});
