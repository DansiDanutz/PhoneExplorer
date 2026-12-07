import type { OcrBox, PhoneUiNode } from '../../../shared/types';

/**
 * Element targeting for AI agents.
 *
 * Inspired by agent-device's `@e1` snapshot refs, mobile-mcp's
 * "list elements on screen" and Maestro's `tapOn: "text"` selectors: an agent
 * asks for a compact list of what is on screen, then acts on an element by
 * ref, visible text or resource id instead of guessing pixel coordinates.
 */

export interface Selector {
  /** A ref from the latest snapshot, e.g. "@e3". */
  ref?: string;
  /** Visible text or accessibility label, case-insensitive substring. */
  text?: string;
  /** Android resource id, full or suffix ("login" matches "com.app:id/login"). */
  id?: string;
  /** Widget class name, e.g. "Button". */
  role?: string;
  /** Pick the nth match (0-based) when several elements match. */
  index?: number;
}

export interface SnapshotEntry {
  ref: string;
  label: string;
  role: string;
  resourceId: string;
  center: { x: number; y: number };
  clickable: boolean;
  scrollable: boolean;
  enabled: boolean;
  selected: boolean;
}

export const DEFAULT_SNAPSHOT_LIMIT = 200;
const MAX_INDEX = 50;
const SELECTOR_FIELDS = new Set(['ref', 'text', 'id', 'role', 'index']);
const REF_RE = /^@e\d{1,4}$/;
const LAYOUT_ROLES = /^(FrameLayout|LinearLayout|RelativeLayout|ConstraintLayout|View|ViewGroup|ComposeView|AndroidComposeView)$/;

function resourceIdOf(node: PhoneUiNode): string {
  return /:id\//.test(node.id) ? node.id : '';
}

/** A node is worth showing when it has a human label or can be acted on. */
function isMeaningful(node: PhoneUiNode): boolean {
  if (node.clickable || node.scrollable) return true;
  const onlyResourceId = node.label === resourceIdOf(node);
  const hasLabel = node.label !== node.role && !/^node-\d+$/.test(node.label) && !onlyResourceId;
  return hasLabel && !LAYOUT_ROLES.test(node.label);
}

export function buildSnapshot(
  nodes: readonly PhoneUiNode[],
  options: { includeAll?: boolean; limit?: number } = {},
): SnapshotEntry[] {
  const limit = options.limit ?? DEFAULT_SNAPSHOT_LIMIT;
  // A tappable container usually carries the same label as its text child;
  // keep only the tappable one so the agent sees each control once.
  const tappableLabels = new Set(nodes.filter((node) => node.clickable).map((node) => node.label));
  const isEcho = (node: PhoneUiNode): boolean =>
    !node.clickable && !node.scrollable && tappableLabels.has(node.label);
  return nodes
    .filter((node) => options.includeAll || (isMeaningful(node) && !isEcho(node)))
    .slice(0, limit)
    .map((node, i) => ({
      ref: `@e${i + 1}`,
      label: node.label,
      role: node.role,
      resourceId: resourceIdOf(node),
      center: node.center,
      clickable: node.clickable,
      scrollable: node.scrollable,
      enabled: node.enabled,
      selected: node.selected,
    }));
}

export function formatSnapshot(entries: readonly SnapshotEntry[]): string {
  return entries
    .map((entry) => {
      const flags = [
        entry.clickable ? 'tap' : null,
        entry.scrollable ? 'scroll' : null,
        entry.selected ? 'selected' : null,
        entry.enabled ? null : 'disabled',
      ].filter(Boolean);
      const id = entry.resourceId && entry.resourceId !== entry.label ? ` id=${entry.resourceId}` : '';
      const flagText = flags.length ? ` [${flags.join(',')}]` : '';
      const at = `@(${entry.center.x.toFixed(3)},${entry.center.y.toFixed(3)})`;
      return `${entry.ref} ${entry.role || 'View'} ${JSON.stringify(entry.label)}${id}${flagText} ${at}`;
    })
    .join('\n');
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 300) {
    throw new Error(`selector.${field} must be a non-empty string of at most 300 characters.`);
  }
  return value.trim();
}

/** Validate untrusted selector input from the bridge or a flow file. */
export function normalizeSelector(input: unknown): Selector {
  if (typeof input === 'string') {
    const value = input.trim();
    if (!value) throw new Error('A selector needs text, id or ref.');
    return REF_RE.test(value) ? { ref: value } : { text: value };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('A selector must be a string or an object with text, id or ref.');
  }
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((key) => !SELECTOR_FIELDS.has(key));
  if (unknown.length) throw new Error(`Unsupported selector field: ${unknown.join(', ')}.`);
  const ref = optionalString(raw.ref, 'ref');
  if (ref !== undefined && !REF_RE.test(ref)) throw new Error('selector.ref must look like "@e3".');
  if (ref !== undefined && Object.keys(raw).length > 1) {
    throw new Error('selector.ref cannot be combined with text, id, role or index.');
  }
  const selector: Selector = {
    ...(ref !== undefined ? { ref } : {}),
    ...(raw.text !== undefined ? { text: optionalString(raw.text, 'text') } : {}),
    ...(raw.id !== undefined ? { id: optionalString(raw.id, 'id') } : {}),
    ...(raw.role !== undefined ? { role: optionalString(raw.role, 'role') } : {}),
  };
  if (raw.index !== undefined) {
    if (typeof raw.index !== 'number' || !Number.isInteger(raw.index) || raw.index < 0 || raw.index > MAX_INDEX) {
      throw new Error(`selector.index must be an integer between 0 and ${MAX_INDEX}.`);
    }
    selector.index = raw.index;
  }
  if (!selector.ref && !selector.text && !selector.id) {
    throw new Error('A selector needs text, id or ref.');
  }
  return selector;
}

export function describeSelector(selector: Selector): string {
  if (selector.ref) return selector.ref;
  const parts = [
    selector.text ? `text "${selector.text}"` : null,
    selector.id ? `id "${selector.id}"` : null,
    selector.role ? `role ${selector.role}` : null,
    selector.index ? `#${selector.index}` : null,
  ].filter(Boolean);
  return parts.join(' ');
}

function matchesId(entry: SnapshotEntry, id: string): boolean {
  const target = id.toLowerCase();
  const own = entry.resourceId.toLowerCase();
  return own === target || own.endsWith(`/${target}`);
}

/** Exact text matches rank ahead of substring matches; document order breaks ties. */
export function findInSnapshot(entries: readonly SnapshotEntry[], selector: Selector): SnapshotEntry | null {
  if (selector.ref) return entries.find((entry) => entry.ref === selector.ref) ?? null;
  const text = selector.text?.toLowerCase();
  const role = selector.role?.toLowerCase();
  const scored = entries
    .map((entry, order) => {
      if (selector.id && !matchesId(entry, selector.id)) return null;
      if (role && entry.role.toLowerCase() !== role) return null;
      if (!text) return { entry, rank: 0, order };
      const label = entry.label.toLowerCase();
      if (label === text) return { entry, rank: 0, order };
      if (label.includes(text)) return { entry, rank: 1, order };
      return null;
    })
    .filter((item): item is { entry: SnapshotEntry; rank: number; order: number } => item !== null)
    .sort((a, b) => a.rank - b.rank || a.order - b.order);
  return scored[selector.index ?? 0]?.entry ?? null;
}

/** OCR targeting only understands visible text. */
export function findInOcr(boxes: readonly OcrBox[], selector: Selector): OcrBox | null {
  if (!selector.text) return null;
  const text = selector.text.toLowerCase();
  const matches = boxes.filter((box) => box.text.toLowerCase().includes(text));
  const exact = matches.filter((box) => box.text.toLowerCase() === text);
  const ordered = [...exact, ...matches.filter((box) => !exact.includes(box))];
  return ordered[selector.index ?? 0] ?? null;
}
