export const NDSC_PROTOTYPE_TEMPLATES_API = '/api/ndsc/prototype-templates';

export type NdscPrototypeSort = 'latest' | 'downloads';

export interface NdscPrototypeTag {
  id: string;
  name: string;
}

export interface NdscPrototypeTemplate {
  id: string;
  name: string;
  tags: NdscPrototypeTag[];
  detailUrl: string;
  coverUrl: string | null;
  hasOriginalPrompt: boolean;
}

export interface NdscPrototypeTemplatePage {
  items: NdscPrototypeTemplate[];
  nextCursor: string | null;
  totalCount: number;
}

export interface NdscPrototypeTags {
  items: NdscPrototypeTag[];
}

export interface NdscPrototypePrompt {
  originalPrompt: string;
}

export function isNdscPrototypeTemplateId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}
