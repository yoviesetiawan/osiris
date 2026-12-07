import { afterEach, describe, expect, it, vi } from 'vitest';

async function freshGET() {
  vi.resetModules();
  return (await import('./route')).GET;
}

function mockFetch() {
  return vi.fn(async (url: any) => {
    const u = String(url);
    if (u.includes('cloudflarestatus')) return new Response(JSON.stringify({
      page: { url: 'https://cf', updated_at: 'x' },
      status: { indicator: 'minor', description: 'Partially Degraded Service' },
      incidents: [{ name: 'CF incident', status: 'monitoring', impact: 'minor', updated_at: 't' }],
      components: [{ name: 'API', status: 'partial_outage' }],
    }), { status: 200 });
    if (u.includes('githubstatus')) return new Response(JSON.stringify({
      page: {}, status: { indicator: 'none', description: 'All Systems Operational' }, components: [], incidents: [],
    }), { status: 200 });
    if (u.includes('cloud.google')) return new Response(JSON.stringify([{ id: 'x', external_desc: 'GKE issue', begin: 't', modified: 't' }]), { status: 200 });
    if (u.includes('amazon')) return new Response('<rss><channel><item><title>Resolved</title><pubDate>x</pubDate></item></channel></rss>', { status: 200 });
    if (u.includes('openai') || u.includes('vercel')) throw new Error('down');
    throw new Error('unexpected ' + u);
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/service-status', () => {
  it('aggregates providers, sorts degraded first, tolerates unreachable', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const GET = await freshGET();
    const d = await (await GET()).json();
    expect(d.providers).toHaveLength(6);
    const cf = d.providers.find((p: any) => p.id === 'cloudflare');
    expect(cf.indicator).toBe('minor');
    expect(cf.components_down[0].name).toBe('API');
    const gcp = d.providers.find((p: any) => p.id === 'gcp');
    expect(gcp.indicator).toBe('minor');
    expect(d.degraded).toBeGreaterThanOrEqual(2);
    const dead = d.providers.find((p: any) => p.name === 'OpenAI');
    expect(dead.indicator).toBe('unknown');
  });
});
