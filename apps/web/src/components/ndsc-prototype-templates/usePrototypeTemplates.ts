import { useCallback, useEffect, useRef, useState } from 'react';
import type { NdscPrototypeTag, NdscPrototypeTemplatePage } from '@open-design/contracts';
import { listPrototypeTemplates, listPrototypeTemplateTags } from './transport';

interface ListState {
  key: string;
  page: NdscPrototypeTemplatePage | null;
  phase: 'loading' | 'ready' | 'more' | 'error';
}

export function usePrototypeTemplates(active: boolean, key: string) {
  const [visited, setVisited] = useState(active);
  const [list, setList] = useState<ListState | null>(null);
  const [tags, setTags] = useState<NdscPrototypeTag[] | null>(null);
  const [tagError, setTagError] = useState(false);
  const [tagAttempt, setTagAttempt] = useState(0);
  const listRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);

  const load = useCallback((previous: NdscPrototypeTemplatePage | null) => {
    listRequest.current?.abort();
    const request = new AbortController();
    listRequest.current = request;
    setList({ key, page: previous, phase: previous ? 'more' : 'loading' });
    void listPrototypeTemplates(key, previous?.nextCursor ?? null, request.signal).then((page) => {
      if (request.signal.aborted) return;
      if (previous) {
        const merged = new Map(previous.items.map((template) => [template.id, template]));
        for (const template of page.items) merged.set(template.id, template);
        page = { ...page, items: [...merged.values()] };
      }
      setList({ key, page, phase: 'ready' });
    }).catch(() => {
      if (!request.signal.aborted) setList({ key, page: previous, phase: 'error' });
    });
  }, [key]);

  useEffect(() => {
    if (!visited) return;
    load(null);
    return () => { listRequest.current?.abort(); };
  }, [load, visited]);

  useEffect(() => {
    if (!visited) return;
    const request = new AbortController();
    setTagError(false);
    void listPrototypeTemplateTags(request.signal).then(({ items }) => {
      if (!request.signal.aborted) setTags(items);
    }).catch(() => {
      if (!request.signal.aborted) setTagError(true);
    });
    return () => { request.abort(); };
  }, [tagAttempt, visited]);

  const current = list?.key === key ? list : null;
  return {
    list: current,
    tags,
    tagError,
    retryTags: () => setTagAttempt((attempt) => attempt + 1),
    loadMore: () => {
      if (current?.page?.nextCursor && current.phase !== 'more') load(current.page);
    },
    retryList: () => load(current?.page ?? null),
  };
}
