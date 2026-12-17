import { describe, expect, it } from 'vitest';
import { packNdscShare } from '../../src/integrations/ndsc-project-share/publication.js';

describe('NDSC project share payload', () => {
  it('uses the upstream exact-payload fingerprint and resource order', () => {
    const result = packNdscShare('index.html', [
      { file: 'index.html', data: '<h1>Draft</h1>' },
      { file: 'theme.css', data: 'h1 {color:red}' },
    ]);
    expect(result.manifest.fingerprint).toMatch(/^share-payload-v1:[0-9a-f]{64}$/u);
    expect(result.manifest.assets.map(({ path }) => path)).toEqual(['index.html', 'theme.css']);
    expect(result.files.map(file => file.toString())).toEqual(['<h1>Draft</h1>', 'h1 {color:red}']);
  });

  it('refuses another draft in the same planned publish', () => {
    expect(() => packNdscShare('index.html', [
      { file: 'index.html', data: '<h1>Draft</h1>' },
      { file: 'other.html', data: '<h1>Not selected</h1>' },
    ])).toThrow();
  });
});
