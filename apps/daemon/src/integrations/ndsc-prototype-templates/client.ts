import {
  isNdscPrototypeTemplateId,
  NDSC_PROTOTYPE_TEMPLATES_API,
  type NdscPrototypePrompt,
  type NdscPrototypeTag,
  type NdscPrototypeTags,
  type NdscPrototypeTemplate,
  type NdscPrototypeTemplatePage,
} from '@open-design/contracts';
import { parseNeteaseOrigin } from '../netease-account/ndsc-client.js';

const jsonLimit = 4 * 1024 ** 2;
const coverLimit = 8 * 1024 ** 2;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export type NdscPrototypeTemplateStatus = 404 | 422 | 502;

export class NdscPrototypeTemplateError extends Error {
  constructor(readonly status: NdscPrototypeTemplateStatus) {
    super({
      404: 'The NDSC template or cover was not found.',
      422: 'The NDSC template has no original prompt.',
      502: 'The NDSC template service is unavailable.',
    }[status]);
  }
}

export function ndscPrototypeTemplateOrigin(env: NodeJS.ProcessEnv): string | null {
  const configured = env.OD_NDSC_TEMPLATE_ORIGIN ?? env.OD_NDSC_AUTH_ORIGIN;
  try {
    return configured ? parseNeteaseOrigin(configured, env.NODE_ENV !== 'production') : null;
  } catch {
    return null;
  }
}

function unavailable(): never {
  throw new NdscPrototypeTemplateError(502);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readBytes(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return unavailable();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks, size);
      size += part.value.byteLength;
      if (size > limit) return unavailable();
      chunks.push(part.value);
    }
  } catch {
    void reader.cancel().catch(() => {});
    return unavailable();
  } finally {
    reader.releaseLock();
  }
}

function readTag(value: unknown): NdscPrototypeTag {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || value.id.length > 128 ||
      typeof value.name !== 'string' || !value.name.trim()) return unavailable();
  return { id: value.id, name: value.name };
}

function readOriginalPrompt(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== 'string' || raw.length > 32_000) return unavailable();
  return raw.trim() ? raw : null;
}

export function createNdscPrototypeTemplateClient(origin: string, request = fetch) {
  async function get(path: string, accept: string): Promise<Response> {
    const url = new URL(path, origin);
    if (url.origin !== origin) return unavailable();
    let response: Response;
    try {
      response = await request(url, {
        headers: { Accept: accept },
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return unavailable();
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404 && /^\/api\/templates\//.test(url.pathname)) {
        throw new NdscPrototypeTemplateError(404);
      }
      return unavailable();
    }
    return response;
  }

  async function getJson(path: string): Promise<Record<string, unknown>> {
    const response = await get(path, 'application/json');
    const bytes = await readBytes(response, jsonLimit);
    let payload: unknown;
    try {
      payload = JSON.parse(bytes.toString('utf8'));
    } catch {
      return unavailable();
    }
    return isRecord(payload) ? payload : unavailable();
  }

  function templatePath(id: string): string {
    return isNdscPrototypeTemplateId(id) ? '/api/templates/' + id : unavailable();
  }

  function readTemplate(value: unknown): NdscPrototypeTemplate {
    if (!isRecord(value) || !isNdscPrototypeTemplateId(value.id) ||
        typeof value.name !== 'string' || !value.name.trim() || !Array.isArray(value.tags)) return unavailable();
    const id = value.id;
    return {
      id,
      name: value.name,
      tags: value.tags.map(readTag),
      detailUrl: new URL('/templates/' + id, origin).href,
      coverUrl: value.coverUrl === templatePath(id) + '/cover' ? NDSC_PROTOTYPE_TEMPLATES_API + '/' + id + '/cover' : null,
      hasOriginalPrompt: readOriginalPrompt(value.originalPrompt) !== null,
    };
  }

  return {
    async list(query: URLSearchParams): Promise<NdscPrototypeTemplatePage> {
      const payload = await getJson('/api/templates' + (query.size ? '?' + query.toString() : ''));
      const { data, nextCursor, totalCount } = payload;
      if (!Array.isArray(data) || (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > 1024)) ||
          typeof totalCount !== 'number' || !Number.isSafeInteger(totalCount) || totalCount < 0) return unavailable();
      return { items: data.map(readTemplate), nextCursor, totalCount };
    },
    async tags(): Promise<NdscPrototypeTags> {
      const { data } = await getJson('/api/tags');
      return Array.isArray(data) ? { items: data.map(readTag) } : unavailable();
    },
    async prompt(id: string): Promise<NdscPrototypePrompt> {
      const { data } = await getJson(templatePath(id));
      if (!isRecord(data) || data.id !== id) return unavailable();
      const originalPrompt = readOriginalPrompt(data.originalPrompt);
      if (originalPrompt === null) throw new NdscPrototypeTemplateError(422);
      return { originalPrompt };
    },
    async cover(id: string): Promise<Buffer> {
      const response = await get(templatePath(id) + '/cover', 'image/png');
      if (response.headers.get('content-type') !== 'image/png') {
        void response.body?.cancel().catch(() => {});
        return unavailable();
      }
      const bytes = await readBytes(response, coverLimit);
      return bytes.subarray(0, pngSignature.length).equals(pngSignature) ? bytes : unavailable();
    },
  };
}

export type NdscPrototypeTemplateClient = ReturnType<typeof createNdscPrototypeTemplateClient>;
