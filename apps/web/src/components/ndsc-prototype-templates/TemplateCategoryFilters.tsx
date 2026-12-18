import { useId, useState } from 'react';
import { Button, Dialog, DialogFooter, DialogTitle } from '@open-design/components';
import type { NdscPrototypeTag } from '@open-design/contracts';
import { Icon } from '../Icon';
import type { prototypeTemplateCopy } from './copy';
import styles from './PrototypeTemplatesView.module.css';

const visibleCategoryCount = 4;
const selectionLimit = 50;

interface Props {
  tags: NdscPrototypeTag[];
  tagIds: string[];
  onChange(ids: string[]): void;
  copy: ReturnType<typeof prototypeTemplateCopy>;
}

function toggleCategory(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((selected) => selected !== id) : [...ids, id].sort();
}

export function TemplateCategoryFilters({ tags, tagIds, onChange, copy }: Props) {
  const [pending, setPending] = useState<string[] | null>(null);
  const [keyword, setKeyword] = useState('');
  const dialogTitle = useId();
  const visible = tags.slice(0, visibleCategoryCount);
  const overflow = tags.slice(visibleCategoryCount);
  const overflowSelected = overflow.filter((tag) => tagIds.includes(tag.id)).length;
  const search = keyword.trim().toLocaleLowerCase();
  const matching = search ? tags.filter((tag) => tag.name.toLocaleLowerCase().includes(search)) : tags;

  return (
    <div className={styles.filters} role="group" aria-label={copy.filter}>
      <div className={styles.filterChips}>
        <button type="button" aria-pressed={!tagIds.length} onClick={() => onChange([])}>{copy.all}</button>
        {visible.map((tag) => (
          <button key={tag.id} type="button" aria-label={copy.filter + ': ' + tag.name} title={tag.name}
            aria-pressed={tagIds.includes(tag.id)} disabled={tagIds.length >= selectionLimit && !tagIds.includes(tag.id)}
            onClick={() => onChange(toggleCategory(tagIds, tag.id))}>
            {tag.name}
          </button>
        ))}
      </div>
      {overflow.length > 0 ? (
        <button className={styles.moreCategories} type="button" aria-haspopup="dialog"
          aria-expanded={pending !== null} onClick={() => { setKeyword(''); setPending(tagIds); }}>
          {copy.moreCategories}
          {overflowSelected > 0 ? <span className={styles.categoryCount}>{overflowSelected}</span> : null}
          <Icon name="chevron-down" size={14} />
        </button>
      ) : null}
      {pending !== null ? (
        <Dialog className={styles.categoryDialog} ariaLabelledBy={dialogTitle} closeOnEscape onClose={() => setPending(null)}>
          <DialogTitle id={dialogTitle}>{copy.moreCategories}</DialogTitle>
          <input className={styles.categorySearch} type="search" aria-label={copy.searchCategories} autoFocus
            placeholder={copy.searchCategories} value={keyword} onChange={(event) => setKeyword(event.target.value)} />
          <div className={styles.categoryList}>
            {matching.length ? matching.map((tag) => (
              <label key={tag.id} className={styles.categoryOption}>
                <input type="checkbox" checked={pending.includes(tag.id)}
                  disabled={pending.length >= selectionLimit && !pending.includes(tag.id)}
                  onChange={() => setPending(toggleCategory(pending, tag.id))} />
                <span>{tag.name}</span>
              </label>
            )) : <p className={styles.categoryEmpty} role="status">{copy.noCategories}</p>}
          </div>
          <DialogFooter className={styles.categoryFooter}>
            <Button type="button" variant="ghost" onClick={() => setPending(null)}>{copy.cancel}</Button>
            <Button type="button" variant="primary" onClick={() => { onChange(pending); setPending(null); }}>{copy.applyFilters}</Button>
          </DialogFooter>
        </Dialog>
      ) : null}
    </div>
  );
}
