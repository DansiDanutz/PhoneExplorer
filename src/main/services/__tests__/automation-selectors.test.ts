import { describe, expect, it } from 'vitest';
import type { OcrBox, PhoneUiNode } from '../../../shared/types';
import {
  buildSnapshot,
  findInOcr,
  findInSnapshot,
  formatSnapshot,
  normalizeSelector,
} from '../automation/selectors';

function node(partial: Partial<PhoneUiNode>): PhoneUiNode {
  return {
    id: 'node',
    label: '',
    role: 'View',
    packageName: 'com.example',
    bounds: { x: 0, y: 0, width: 100, height: 50 },
    center: { x: 0.5, y: 0.5 },
    clickable: false,
    enabled: true,
    selected: false,
    scrollable: false,
    ...partial,
  };
}

const tree: PhoneUiNode[] = [
  node({ id: 'node-0', label: 'FrameLayout', role: 'FrameLayout' }),
  node({ id: 'com.example:id/login', label: 'Sign in', role: 'Button', clickable: true, center: { x: 0.5, y: 0.8 } }),
  node({ id: 'Search', label: 'Search', role: 'ImageView', clickable: true, center: { x: 0.9, y: 0.05 } }),
  node({ id: 'Sign in with Google', label: 'Sign in with Google', role: 'TextView', center: { x: 0.5, y: 0.9 } }),
  node({ id: 'com.example:id/list', label: 'com.example:id/list', role: 'RecyclerView', scrollable: true }),
  node({ id: 'node-5', label: 'LinearLayout', role: 'LinearLayout' }),
];

describe('buildSnapshot', () => {
  it('keeps labelled, clickable and scrollable nodes and drops bare layout containers', () => {
    const snapshot = buildSnapshot(tree);
    expect(snapshot.map((entry) => entry.label)).toEqual([
      'Sign in',
      'Search',
      'Sign in with Google',
      'com.example:id/list',
    ]);
  });

  it('drops containers labelled only by their resource id', () => {
    const snapshot = buildSnapshot([
      node({ id: 'com.launcher:id/workspace', label: 'com.launcher:id/workspace', role: 'FrameLayout' }),
      node({ id: 'com.launcher:id/title', label: 'Inbox', role: 'TextView' }),
    ]);
    expect(snapshot.map((entry) => entry.label)).toEqual(['Inbox']);
  });

  it('drops a plain text node that repeats a tappable element label', () => {
    const snapshot = buildSnapshot([
      node({ id: 'com.launcher:id/icon_container', label: 'Viber', role: 'FrameLayout', clickable: true }),
      node({ id: 'com.launcher:id/icon', label: 'Viber', role: 'TextView' }),
    ]);
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0].clickable).toBe(true);
  });

  it('assigns stable sequential refs', () => {
    const snapshot = buildSnapshot(tree);
    expect(snapshot.map((entry) => entry.ref)).toEqual(['@e1', '@e2', '@e3', '@e4']);
  });

  it('returns every node when includeAll is set', () => {
    expect(buildSnapshot(tree, { includeAll: true })).toHaveLength(tree.length);
  });

  it('caps the number of entries', () => {
    const many = Array.from({ length: 500 }, (_, i) => node({ id: `b${i}`, label: `Item ${i}`, clickable: true }));
    expect(buildSnapshot(many, { limit: 50 })).toHaveLength(50);
  });
});

describe('formatSnapshot', () => {
  it('renders one compact line per element', () => {
    const text = formatSnapshot(buildSnapshot(tree).slice(0, 1));
    expect(text).toBe('@e1 Button "Sign in" id=com.example:id/login [tap] @(0.500,0.800)');
  });
});

describe('normalizeSelector', () => {
  it('turns a bare string into a text selector', () => {
    expect(normalizeSelector('Sign in')).toEqual({ text: 'Sign in' });
  });

  it('recognises a bare ref', () => {
    expect(normalizeSelector('@e3')).toEqual({ ref: '@e3' });
  });

  it('rejects empty selectors', () => {
    expect(() => normalizeSelector({})).toThrow(/selector/i);
    expect(() => normalizeSelector('  ')).toThrow(/selector/i);
  });

  it('rejects unknown fields', () => {
    expect(() => normalizeSelector({ text: 'a', xpath: '//x' })).toThrow(/xpath/);
  });

  it('bounds the index', () => {
    expect(() => normalizeSelector({ text: 'a', index: -1 })).toThrow(/index/);
  });
});

describe('findInSnapshot', () => {
  const snapshot = buildSnapshot(tree);

  it('prefers an exact label over a substring match', () => {
    expect(findInSnapshot(snapshot, { text: 'Sign in' })?.label).toBe('Sign in');
  });

  it('matches text case-insensitively by substring', () => {
    expect(findInSnapshot(snapshot, { text: 'with google' })?.label).toBe('Sign in with Google');
  });

  it('matches resource ids by suffix', () => {
    expect(findInSnapshot(snapshot, { id: 'login' })?.ref).toBe('@e1');
  });

  it('resolves refs', () => {
    expect(findInSnapshot(snapshot, { ref: '@e2' })?.label).toBe('Search');
  });

  it('selects the nth match with index', () => {
    expect(findInSnapshot(snapshot, { text: 'sign in', index: 1 })?.label).toBe('Sign in with Google');
  });

  it('filters by role', () => {
    expect(findInSnapshot(snapshot, { text: 'sign in', role: 'TextView' })?.label).toBe('Sign in with Google');
  });

  it('returns null when nothing matches', () => {
    expect(findInSnapshot(snapshot, { text: 'Checkout' })).toBeNull();
  });
});

describe('findInOcr', () => {
  const box = (text: string, x: number, y: number): OcrBox => ({
    text,
    confidence: 90,
    x,
    y,
    width: 0.1,
    height: 0.02,
    center: { x: x + 0.05, y: y + 0.01 },
  });

  it('finds a phrase in OCR output', () => {
    const boxes = [box('Battery 80%', 0.1, 0.01), box('Play now', 0.4, 0.7)];
    expect(findInOcr(boxes, { text: 'play' })?.center).toEqual({ x: 0.45, y: 0.71 });
  });

  it('ignores id-only selectors', () => {
    expect(findInOcr([box('login', 0, 0)], { id: 'login' })).toBeNull();
  });
});

describe('normalizeSelector ref exclusivity', () => {
  it('rejects a ref combined with other fields', () => {
    expect(() => normalizeSelector({ ref: '@e1', text: 'OK' })).toThrow(/ref/);
  });
});
