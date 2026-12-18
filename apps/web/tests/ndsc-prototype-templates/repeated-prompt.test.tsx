// @vitest-environment jsdom

import { act, render } from '@testing-library/react';
import { createRef, useState } from 'react';
import { expect, it } from 'vitest';
import { LexicalComposerInput, type LexicalComposerInputHandle } from '../../src/components/composer/LexicalComposerInput';

it('seeds the same template again after its previous text was cleared by the user', () => {
  const originalPrompt = 'Draw the dashboard.\nKeep the filters.';
  const input = createRef<LexicalComposerInputHandle>();
  function ControlledInput({ version }: { version: number }) {
    const [draft, setDraft] = useState(originalPrompt);
    return <LexicalComposerInput ref={input} draft={version ? originalPrompt : draft}
      onChange={setDraft} placeholder="Message" knownEntities={[]} onTrigger={() => {}}
      onEnterSend={() => {}} popoverOpen={false} onPopoverKey={() => false} />;
  }
  const { rerender, unmount } = render(<ControlledInput version={0} />);
  try {
    expect(input.current?.getText()).toBe(originalPrompt);
    act(() => { input.current?.clear(); });
    expect(input.current?.getText()).toBe('');
    rerender(<ControlledInput version={1} />);
    expect(input.current?.getText()).toBe(originalPrompt);
  } finally {
    unmount();
  }
});
