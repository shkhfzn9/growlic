import { IStockSheetRow } from './types';

export interface OutboxCellEntry {
  rowId: string;
  day: number;
  value: number | null;
  prevVal: number | null;
  itemName?: string;
  updatedAt: number;
}

export interface StockSheetMonthSnapshot {
  monthKey: string;
  daysInMonth: number;
  rows: IStockSheetRow[];
  hasPreviousMonthRows: boolean;
  fetchedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  length?: number;
  key?(index: number): string | null;
}

const SNAPSHOT_PREFIX = 'growlic:stockSheet:snapshot:';
const OUTBOX_PREFIX = 'growlic:stockSheet:outbox:';
const CUSTOM_TAGS_PREFIX = 'growlic:stockSheet:customTags:';

export function readCustomTags(
  scope: string,
  storage: StorageLike | null = getDefaultStorage()
): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(`${CUSTOM_TAGS_PREFIX}${normalizeCacheScope(scope)}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function saveCustomTag(
  scope: string,
  tag: string,
  storage: StorageLike | null = getDefaultStorage()
): string[] {
  const trimmed = tag.trim().replace(/\s+/g, ' ').slice(0, 32);
  const existing = readCustomTags(scope, storage);
  if (!trimmed) return existing;
  const exists = existing.some((t) => t.toLowerCase() === trimmed.toLowerCase());
  const next = exists ? existing : [...existing, trimmed];
  if (storage) {
    try {
      storage.setItem(`${CUSTOM_TAGS_PREFIX}${normalizeCacheScope(scope)}`, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeCacheScope(restaurantId?: string | null): string {
  const cleaned = (restaurantId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return cleaned || 'default';
}

export function getSnapshotStorageKey(scope: string, monthKey: string): string {
  return `${SNAPSHOT_PREFIX}${normalizeCacheScope(scope)}:${monthKey}`;
}

export function getOutboxStorageKey(scope: string, monthKey: string): string {
  return `${OUTBOX_PREFIX}${normalizeCacheScope(scope)}:${monthKey}`;
}

export function getOutboxEntryKey(rowId: string, day: number): string {
  return `${rowId}:${day}`;
}

export function readMonthSnapshot(
  scope: string,
  monthKey: string,
  storage: StorageLike | null = getDefaultStorage()
): StockSheetMonthSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(getSnapshotStorageKey(scope, monthKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StockSheetMonthSnapshot;
    if (!parsed || !Array.isArray(parsed.rows) || typeof parsed.daysInMonth !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isSnapshotFresh(
  snapshot: StockSheetMonthSnapshot | null | undefined,
  ttlMs: number = 30_000
): boolean {
  return Boolean(snapshot && Date.now() - snapshot.fetchedAt < ttlMs);
}

export function writeMonthSnapshot(
  scope: string,
  snapshot: Omit<StockSheetMonthSnapshot, 'fetchedAt'> & { fetchedAt?: number },
  storage: StorageLike | null = getDefaultStorage()
): StockSheetMonthSnapshot {
  const stamped: StockSheetMonthSnapshot = {
    ...snapshot,
    fetchedAt: snapshot.fetchedAt ?? Date.now(),
  };
  if (!storage) return stamped;
  const key = getSnapshotStorageKey(scope, snapshot.monthKey);
  const serialized = JSON.stringify(stamped);
  try {
    storage.setItem(key, serialized);
  } catch {
    // Evict older cached month snapshots if storage quota is tight, keeping outbox untouched
    try {
      const len = storage.length ?? 0;
      const toDelete: string[] = [];
      for (let i = 0; i < len; i++) {
        const k = storage.key?.(i);
        if (k && k.startsWith(SNAPSHOT_PREFIX) && k !== key) {
          toDelete.push(k);
        }
      }
      toDelete.forEach((k) => storage.removeItem(k));
      storage.setItem(key, serialized);
    } catch {
      // Ignore storage quota failures silently
    }
  }
  return stamped;
}

export function readMonthOutbox(
  scope: string,
  monthKey: string,
  storage: StorageLike | null = getDefaultStorage()
): OutboxCellEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(getOutboxStorageKey(scope, monthKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is OutboxCellEntry =>
        Boolean(entry) && typeof entry.rowId === 'string' && Number.isInteger(entry.day)
    );
  } catch {
    return [];
  }
}

function writeMonthOutbox(
  scope: string,
  monthKey: string,
  entries: OutboxCellEntry[],
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  const key = getOutboxStorageKey(scope, monthKey);
  try {
    if (entries.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage write errors
  }
}

/**
 * Merges cell edits into the persistent local outbox.
 * Preserves the original `prevVal` from before offline edits so Discard cleanly reverts,
 * and drops an entry if the user reverts back to its original server value.
 */
export function upsertOutboxEntries(
  scope: string,
  monthKey: string,
  additions: Array<Omit<OutboxCellEntry, 'updatedAt'> & { updatedAt?: number }>,
  storage: StorageLike | null = getDefaultStorage()
): OutboxCellEntry[] {
  const existing = readMonthOutbox(scope, monthKey, storage);
  const byKey = new Map<string, OutboxCellEntry>(
    existing.map((e) => [getOutboxEntryKey(e.rowId, e.day), e])
  );

  for (const add of additions) {
    const k = getOutboxEntryKey(add.rowId, add.day);
    const prev = byKey.get(k);
    const originalPrevVal = prev ? prev.prevVal : add.prevVal;

    if (add.value === originalPrevVal) {
      byKey.delete(k);
    } else {
      byKey.set(k, {
        ...add,
        updatedAt: add.updatedAt ?? Date.now(),
        prevVal: originalPrevVal,
      });
    }
  }

  const next = Array.from(byKey.values());
  writeMonthOutbox(scope, monthKey, next, storage);
  return next;
}

export function removeOutboxEntries(
  scope: string,
  monthKey: string,
  entriesToRemove: Array<string | { key: string; updatedAt: number }>,
  storage: StorageLike | null = getDefaultStorage()
): OutboxCellEntry[] {
  if (entriesToRemove.length === 0) {
    return readMonthOutbox(scope, monthKey, storage);
  }
  const removeMap = new Map<string, number | null>();
  for (const item of entriesToRemove) {
    if (typeof item === 'string') {
      removeMap.set(item, null);
    } else {
      removeMap.set(item.key, item.updatedAt);
    }
  }
  const next = readMonthOutbox(scope, monthKey, storage).filter((entry) => {
    const key = getOutboxEntryKey(entry.rowId, entry.day);
    if (!removeMap.has(key)) return true;
    const sentAt = removeMap.get(key);
    // Keep entry if a newer edit occurred after this batch was dispatched
    if (sentAt !== null && sentAt !== undefined && entry.updatedAt > sentAt) {
      return true;
    }
    return false;
  });
  writeMonthOutbox(scope, monthKey, next, storage);
  return next;
}

export function removeOutboxForRow(
  scope: string,
  monthKey: string,
  rowId: string,
  storage: StorageLike | null = getDefaultStorage()
): OutboxCellEntry[] {
  const next = readMonthOutbox(scope, monthKey, storage).filter((e) => e.rowId !== rowId);
  writeMonthOutbox(scope, monthKey, next, storage);
  return next;
}

export function clearMonthOutbox(
  scope: string,
  monthKey: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  writeMonthOutbox(scope, monthKey, [], storage);
}

/**
 * Overlays pending local outbox edits onto server/snapshot rows so unsaved edits
 * survive reloads and never get clobbered by background refreshes.
 */
export function reconcileRowsWithOutbox(
  rows: IStockSheetRow[],
  outbox: OutboxCellEntry[]
): { rows: IStockSheetRow[]; orphanedKeys: string[] } {
  if (outbox.length === 0) {
    return { rows, orphanedKeys: [] };
  }

  const rowIds = new Set(rows.map((r) => r._id));
  const byRow = new Map<string, OutboxCellEntry[]>();
  const orphanedKeys: string[] = [];

  for (const entry of outbox) {
    if (!rowIds.has(entry.rowId)) {
      orphanedKeys.push(getOutboxEntryKey(entry.rowId, entry.day));
      continue;
    }
    const list = byRow.get(entry.rowId) || [];
    list.push(entry);
    byRow.set(entry.rowId, list);
  }

  if (byRow.size === 0) {
    return { rows, orphanedKeys };
  }

  const reconciled = rows.map((row) => {
    const entries = byRow.get(row._id);
    if (!entries) return row;
    const nextUsage = { ...(row.dailyUsage || {}) };
    for (const entry of entries) {
      if (entry.value === null) {
        delete nextUsage[String(entry.day)];
      } else {
        nextUsage[String(entry.day)] = entry.value;
      }
    }
    return { ...row, dailyUsage: nextUsage };
  });

  return { rows: reconciled, orphanedKeys };
}

/**
 * Reverts outbox entries back to each cell's original `prevVal` when the user clicks Discard.
 */
export function rollbackOutboxOnRows(
  rows: IStockSheetRow[],
  outbox: OutboxCellEntry[]
): IStockSheetRow[] {
  if (outbox.length === 0) return rows;
  const byRow = new Map<string, OutboxCellEntry[]>();
  for (const entry of outbox) {
    const list = byRow.get(entry.rowId) || [];
    list.push(entry);
    byRow.set(entry.rowId, list);
  }

  return rows.map((row) => {
    const entries = byRow.get(row._id);
    if (!entries) return row;
    const nextUsage = { ...(row.dailyUsage || {}) };
    for (const entry of entries) {
      if (entry.prevVal === null) {
        delete nextUsage[String(entry.day)];
      } else {
        nextUsage[String(entry.day)] = entry.prevVal;
      }
    }
    return { ...row, dailyUsage: nextUsage };
  });
}
