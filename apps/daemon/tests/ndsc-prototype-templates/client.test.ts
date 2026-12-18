import { describe, expect, it, vi } from 'vitest';
import { createNdscPrototypeTemplateClient, ndscPrototypeTemplateOrigin } from '../../src/integrations/ndsc-prototype-templates/client.js';

const origin = 'https://ndsc.example.test';
const id = '11111111-1111-4111-8111-111111111111';
const originalPrompt = '\n画一张看板\n保留筛选栏\n';

describe('NDSC prototype template client', () => {
  it('uses a configured origin, not a user-provided URL or an account session', () => {
    expect(ndscPrototypeTemplateOrigin({ OD_NDSC_AUTH_ORIGIN: origin })).toBe(origin);
    expect(ndscPrototypeTemplateOrigin({ OD_NDSC_TEMPLATE_ORIGIN: origin + '/some/path' })).toBeNull();
    expect(ndscPrototypeTemplateOrigin({ OD_NDSC_TEMPLATE_ORIGIN: 'http://localhost:8002', NODE_ENV: 'production' })).toBeNull();
  });

  it('maps a public list without leaking prompt text or trusting a cover URL', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ id, name: '看板', tags: [{ id: 'dashboard', name: '看板' }], originalPrompt,
        coverUrl: 'https://different.example.test/cover', usageNotes: 'private text' }],
      nextCursor: 'next', totalCount: 4,
    }));
    const client = createNdscPrototypeTemplateClient(origin, request);
    await expect(client.list(new URLSearchParams('tagIds=dashboard'))).resolves.toEqual({
      items: [{ id, name: '看板', tags: [{ id: 'dashboard', name: '看板' }], detailUrl: origin + '/templates/' + id,
        coverUrl: null, hasOriginalPrompt: true }],
      nextCursor: 'next', totalCount: 4,
    });
    expect(String(request.mock.calls[0]?.[0])).toBe(origin + '/api/templates?tagIds=dashboard');
    expect(request.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', credentials: 'omit' });
    expect(new Headers(request.mock.calls[0]?.[1]?.headers).get('authorization')).toBeNull();
  });

  it('returns only the latest original prompt without trimming it', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { id, originalPrompt, usageNotes: 'ignore' } }));
    const client = createNdscPrototypeTemplateClient(origin, request);
    await expect(client.prompt(id)).resolves.toEqual({ originalPrompt });
    expect(String(request.mock.calls[0]?.[0])).toBe(origin + '/api/templates/' + id);
  });

  it('distinguishes blank prompts, deleted templates and upstream responses', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { id, originalPrompt: '\n ' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockResolvedValueOnce(Response.json({ data: { id, originalPrompt: [] } }))
      .mockResolvedValueOnce(new Response('<svg></svg>', { headers: { 'content-type': 'image/svg+xml' } }));
    const client = createNdscPrototypeTemplateClient(origin, request);
    for (const status of [422, 404, 502, 502]) {
      await expect(client.prompt(id)).rejects.toMatchObject({ status });
    }
    await expect(client.cover(id)).rejects.toMatchObject({ status: 502 });
  });
});
