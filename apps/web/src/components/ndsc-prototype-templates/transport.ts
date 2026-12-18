import {
  NDSC_PROTOTYPE_TEMPLATES_API,
  type NdscPrototypePrompt,
  type NdscPrototypeTags,
  type NdscPrototypeTemplatePage,
} from '@open-design/contracts';

export class PrototypeTemplateRequestError extends Error {
  constructor(readonly status: number) {
    super('Prototype template request failed.');
  }
}

async function read<Result>(suffix: string, signal: AbortSignal): Promise<Result> {
  const response = await fetch(NDSC_PROTOTYPE_TEMPLATES_API + suffix, { signal, cache: 'no-store' });
  if (!response.ok) throw new PrototypeTemplateRequestError(response.status);
  return response.json() as Promise<Result>;
}

export function listPrototypeTemplates(key: string, cursor: string | null, signal: AbortSignal) {
  const query = new URLSearchParams(key);
  if (cursor) query.set('cursor', cursor);
  return read<NdscPrototypeTemplatePage>(query.size ? '?' + query.toString() : '', signal);
}

export function listPrototypeTemplateTags(signal: AbortSignal) {
  return read<NdscPrototypeTags>('/tags', signal);
}

export function getPrototypeTemplatePrompt(id: string, signal: AbortSignal) {
  return read<NdscPrototypePrompt>('/' + encodeURIComponent(id) + '/prompt', signal);
}
