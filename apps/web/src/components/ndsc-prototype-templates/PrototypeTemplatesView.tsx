import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, DialogDescription, DialogFooter, DialogTitle } from '@open-design/components';
import type { NdscPrototypeSort, NdscPrototypeTemplate } from '@open-design/contracts';
import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { prototypeTemplateCopy } from './copy';
import { getPrototypeTemplatePrompt, PrototypeTemplateRequestError } from './transport';
import { TemplateCategoryFilters } from './TemplateCategoryFilters';
import { usePrototypeTemplates } from './usePrototypeTemplates';
import styles from './PrototypeTemplatesView.module.css';

interface Props {
  active: boolean;
  readHomeDraft(): string;
  onUsePrompt(prompt: string): void;
}

function Cover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={styles.cover} aria-hidden="true">
      {url && !failed ? (
        <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <Icon name="layout" size={32} />
      )}
    </div>
  );
}

export function PrototypeTemplatesView({ active, readHomeDraft, onUsePrompt }: Props) {
  const { locale } = useI18n();
  const copy = prototypeTemplateCopy(locale);
  const [keyword, setKeyword] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [sort, setSort] = useState<NdscPrototypeSort>('latest');
  const query = new URLSearchParams();
  if (keyword.trim()) query.set('q', keyword.trim());
  if (sort !== 'latest') query.set('sort', sort);
  for (const tag of tagIds) query.append('tagIds', tag);
  const { list, tags, tagError, retryTags, loadMore, retryList } = usePrototypeTemplates(active, query.toString());
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [promptError, setPromptError] = useState<number | null>(null);
  const [replacement, setReplacement] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const referenceButton = useRef<HTMLButtonElement | null>(null);
  const confirmationId = useId();

  useEffect(() => {
    if (!active) {
      setLoadingId(null);
      setPromptError(null);
      setReplacement(null);
      return;
    }
    return () => { requestRef.current?.abort(); };
  }, [active]);

  async function usePrompt(template: NdscPrototypeTemplate, button: HTMLButtonElement) {
    if (!active || !template.hasOriginalPrompt) return;
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    referenceButton.current = button;
    setLoadingId(template.id);
    setPromptError(null);
    try {
      const { originalPrompt } = await getPrototypeTemplatePrompt(template.id, request.signal);
      if (request.signal.aborted) return;
      if (typeof originalPrompt !== 'string' || !originalPrompt.trim()) throw new PrototypeTemplateRequestError(422);
      if (readHomeDraft().trim()) setReplacement(originalPrompt);
      else onUsePrompt(originalPrompt);
    } catch (error) {
      if (!request.signal.aborted) setPromptError(error instanceof PrototypeTemplateRequestError ? error.status : 500);
    } finally {
      if (!request.signal.aborted) setLoadingId(null);
    }
  }

  function cancelReplacement() {
    setReplacement(null);
    referenceButton.current?.focus();
  }

  const page = list?.page;
  const catalogLoading = !list || list.phase === 'loading';
  return (
    <section className={styles.page} aria-label={copy.title}>
      <header className={styles.header}>
        <h1>{copy.title}</h1>
        <p>{copy.description}</p>
      </header>
      <div className={styles.toolbar}>
        <label className={styles.templateSearch}>
          <Icon name="search" size={16} />
          <input type="search" placeholder={copy.search} aria-label={copy.search} maxLength={200}
            value={keyword} onChange={(event) => setKeyword(event.target.value)} />
        </label>
        <select aria-label={copy.sort} value={sort} onChange={(event) => setSort(event.target.value === 'downloads' ? 'downloads' : 'latest')}>
          <option value="latest">{copy.latest}</option>
          <option value="downloads">{copy.downloads}</option>
        </select>
      </div>
      {active && tags && tags.length > 0 ? (
        <TemplateCategoryFilters tags={tags} tagIds={tagIds} onChange={setTagIds} copy={copy} />
      ) : null}
      {tagError ? <div className={styles.notice}><span role="alert">{copy.tagsError}</span><Button onClick={retryTags}>{copy.retry}</Button></div> : null}
      {promptError ? (
        <p className={styles.notice} role="alert">
          {promptError === 404 ? copy.deleted : promptError === 422 ? copy.unavailable : copy.useError}
        </p>
      ) : null}
      {catalogLoading ? <p className={styles.notice} role="status">{copy.loading}</p> : null}
      {list?.phase === 'error' && !page ? (
        <div className={styles.notice}><span role="alert">{copy.catalogError}</span><Button onClick={retryList}>{copy.retry}</Button></div>
      ) : null}
      {page && !page.items.length ? <p className={styles.notice} role="status">{keyword.trim() || tagIds.length ? copy.noResults : copy.empty}</p> : null}
      {page?.items.length ? (
        <div className={styles.grid}>
          {page.items.map((template) => (
            <article key={template.id} className={styles.card}>
              <a className={styles.link} href={template.detailUrl} aria-label={template.name} target="_blank" rel="noopener noreferrer">
                <Cover key={template.coverUrl} url={template.coverUrl} />
                <h2>{template.name}</h2>
              </a>
              <div className={styles.cardFooter}>
                <div className={styles.labels}>
                  {template.tags.map((tag) => (
                    <span key={tag.id}>{tag.name}</span>
                  ))}
                  {!template.hasOriginalPrompt ? <span>{copy.unavailable}</span> : null}
                </div>
                <Button type="button" size="sm" data-testid="prototype-template-reference" aria-label={copy.use + ': ' + template.name}
                  disabled={!template.hasOriginalPrompt || loadingId === template.id}
                  onClick={(event) => { void usePrompt(template, event.currentTarget); }}>
                  {loadingId === template.id ? copy.preparing : copy.use}
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
      {page?.nextCursor ? (
        <div className={styles.notice}>
          {list?.phase === 'error' ? <span role="alert">{copy.moreError}</span> : null}
          <Button disabled={list?.phase === 'more'} onClick={loadMore}>{list?.phase === 'error' ? copy.retry : copy.more}</Button>
        </div>
      ) : null}
      {active && replacement !== null && typeof document !== 'undefined' ? createPortal(
        <Dialog className="modal-confirm" ariaLabelledBy={confirmationId}
          ariaDescribedBy={confirmationId + '-description'} onClose={cancelReplacement} closeOnEscape>
          <DialogTitle id={confirmationId}>{copy.replaceTitle}</DialogTitle>
          <DialogDescription id={confirmationId + '-description'}>{copy.replaceDescription}</DialogDescription>
          <DialogFooter>
            <Button type="button" onClick={cancelReplacement}>{copy.cancel}</Button>
            <Button type="button" onClick={() => {
              setReplacement(null);
              onUsePrompt(replacement);
            }}>{copy.replace}</Button>
          </DialogFooter>
        </Dialog>,
        document.body,
      ) : null}
    </section>
  );
}
