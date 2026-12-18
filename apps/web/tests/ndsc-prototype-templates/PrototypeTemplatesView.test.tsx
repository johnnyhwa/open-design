// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PrototypeTemplatesView } from '../../src/components/ndsc-prototype-templates/PrototypeTemplatesView';

const id = '11111111-1111-4111-8111-111111111111';
const tag = { id: 'dashboards', name: 'Dashboards' };
const originalPrompt = '\nDraw a dashboard\nKeep the filters\n';
const template = {
  id, name: 'Sales dashboard', tags: [tag], coverUrl: null, hasOriginalPrompt: true,
  detailUrl: 'https://ndsc.example.test/templates/' + id,
};
const withoutPrompt = { ...template, id: '22222222-2222-4222-8222-222222222222', name: 'No prompt', hasOriginalPrompt: false };
const list = (items = [template, withoutPrompt], nextCursor: string | null = null) => Response.json({ items, nextCursor, totalCount: items.length });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup(draft = '', read?: (url: URL) => Response | Promise<Response>) {
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost');
    if (read) return read(url);
    if (url.pathname.endsWith('/tags')) return Response.json({ items: [tag] });
    if (url.pathname.endsWith('/prompt')) return Response.json({ originalPrompt });
    return list();
  });
  vi.stubGlobal('fetch', fetcher);
  const onUsePrompt = vi.fn();
  const props = { active: true, readHomeDraft: () => draft, onUsePrompt };
  return { ...render(<PrototypeTemplatesView {...props} />), onUsePrompt, fetcher, props };
}

it('opens details separately and inserts only the prompt for an empty draft', async () => {
  const { onUsePrompt, fetcher } = setup();
  const link = await screen.findByRole('link', { name: 'Sales dashboard' });
  expect(link).toHaveAttribute('href', template.detailUrl);
  expect(link).toHaveAttribute('target', '_blank');
  expect(screen.getByRole('button', { name: 'Use prompt: No prompt' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Use prompt: Sales dashboard' }));
  await waitFor(() => expect(onUsePrompt).toHaveBeenCalledExactlyOnceWith(originalPrompt));
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/' + id + '/prompt'))).toBe(true);
});

it('does not replace a draft until the user confirms and leaves it intact on cancel', async () => {
  const { onUsePrompt } = setup('my draft');
  const button = await screen.findByRole('button', { name: 'Use prompt: Sales dashboard' });
  fireEvent.click(button);
  expect(await screen.findByRole('dialog', { name: 'Replace your home draft?' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onUsePrompt).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button', { name: 'Replace draft' }));
  expect(onUsePrompt).toHaveBeenCalledExactlyOnceWith(originalPrompt);
});

it('ignores an old search response and forwards a filtered next-page cursor', async () => {
  let finishOld: (response: Response) => void = () => { throw new Error('Old request not started'); };
  const pending = new Promise<Response>((resolve) => { finishOld = resolve; });
  const { fetcher } = setup('', (url) => {
    if (url.pathname.endsWith('/tags')) return Response.json({ items: [tag] });
    if (!url.searchParams.size) return pending;
    if (url.searchParams.has('cursor')) return list([{ ...withoutPrompt, name: 'Second result' }]);
    return list([template], 'next');
  });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sales' } });
  await screen.findByRole('link', { name: 'Sales dashboard' });
  await act(async () => { finishOld(list([{ ...template, name: 'Stale' }])); });
  expect(screen.queryByText('Stale')).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Filter: Dashboards' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'downloads' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Load more' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByRole('link', { name: 'Second result' });
  const finalUrl = new URL(fetcher.mock.lastCall![0], 'http://localhost');
  expect(Object.fromEntries(finalUrl.searchParams)).toEqual({ q: 'sales', sort: 'downloads', tagIds: 'dashboards', cursor: 'next' });
});

it('offers retry when the catalog is unavailable without showing an empty catalog', async () => {
  let offline = true;
  setup('', (url) => url.pathname.endsWith('/tags') ? Response.json({ items: [tag] })
    : offline ? new Response(null, { status: 503 }) : list());
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load templates');
  offline = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByRole('link', { name: 'Sales dashboard' });
});

it('folds extra categories into a searchable picker and applies selections in one query', async () => {
  const tags = [tag, ...['Forms', 'Lists', 'Workspaces', 'Monitoring', 'Reporting']
    .map((name) => ({ id: name.toLowerCase(), name }))];
  const { fetcher } = setup('', (url) => url.pathname.endsWith('/tags') ? Response.json({ items: tags }) : list());
  const more = await screen.findByRole('button', { name: 'More categories' });
  expect(screen.queryByRole('button', { name: 'Filter: Monitoring' })).not.toBeInTheDocument();
  const callsBefore = fetcher.mock.calls.length;
  fireEvent.click(more);
  let dialog = within(screen.getByRole('dialog', { name: 'More categories' }));
  fireEvent.change(dialog.getByRole('searchbox'), { target: { value: 'MONITOR' } });
  expect(dialog.queryByRole('checkbox', { name: 'Reporting' })).not.toBeInTheDocument();
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Monitoring' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(fetcher).toHaveBeenCalledTimes(callsBefore);
  fireEvent.click(more);
  dialog = within(screen.getByRole('dialog', { name: 'More categories' }));
  expect(dialog.getByRole('checkbox', { name: 'Monitoring' })).not.toBeChecked();
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Monitoring' }));
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Reporting' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Apply filters' }));
  expect(more).toHaveTextContent('2');
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(callsBefore + 1));
  expect(new URL(fetcher.mock.lastCall![0], 'http://localhost').searchParams.getAll('tagIds'))
    .toEqual(['monitoring', 'reporting']);
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(more).not.toHaveTextContent('2');
});

it('keeps the draft and catalog when a template has since been deleted', async () => {
  const { onUsePrompt } = setup('my draft', (url) => {
    if (url.pathname.endsWith('/tags')) return Response.json({ items: [tag] });
    if (url.pathname.endsWith('/prompt')) return new Response(null, { status: 404 });
    return list();
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Use prompt: Sales dashboard' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This template is no longer available.');
  expect(onUsePrompt).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('does not hand off after leaving the template view', async () => {
  let finish: (response: Response) => void = () => {};
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const { rerender, props, onUsePrompt } = setup('', (url) => {
    if (url.pathname.endsWith('/tags')) return Response.json({ items: [tag] });
    if (url.pathname.endsWith('/prompt')) return pending;
    return list();
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Use prompt: Sales dashboard' }));
  rerender(<PrototypeTemplatesView {...props} active={false} />);
  await act(async () => { finish(Response.json({ originalPrompt })); });
  expect(onUsePrompt).not.toHaveBeenCalled();
});
