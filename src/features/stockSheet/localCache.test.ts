import { describe, it, expect } from 'vitest';
import {
  readMonthSnapshot,
  writeMonthSnapshot,
  readMonthOutbox,
  upsertOutboxEntries,
  removeOutboxEntries,
  reconcileRowsWithOutbox,
  rollbackOutboxOnRows,
  readCustomTags,
  saveCustomTag,
  StorageLike,
} from './localCache';
import { IStockSheetRow } from './types';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
    get length() {
      return store.size;
    },
    key: (idx) => Array.from(store.keys())[idx] ?? null,
  };
}

describe('stockSheet localCache & outbox', () => {
  const baseRow: IStockSheetRow = {
    _id: 'row-1',
    restaurantId: 'tokyo-momos',
    monthKey: '2026-12',
    itemName: 'Sezwan',
    openingQuantity: 10,
    unit: 'packet',
    receivedDate: '2026-12-06',
    dailyUsage: { '6': 1 },
    sortOrder: 0,
  };

  it('persists and retrieves month snapshots scoped per restaurant & month', () => {
    const storage = createMemoryStorage();
    writeMonthSnapshot(
      'tokyo-momos',
      {
        monthKey: '2026-12',
        daysInMonth: 31,
        rows: [baseRow],
        hasPreviousMonthRows: false,
        fetchedAt: 1000,
      },
      storage
    );

    const loaded = readMonthSnapshot('tokyo-momos', '2026-12', storage);
    expect(loaded?.rows).toHaveLength(1);
    expect(loaded?.rows[0].itemName).toBe('Sezwan');
    expect(readMonthSnapshot('other-rest', '2026-12', storage)).toBeNull();
  });

  it('preserves original prevVal across repeated offline edits and drops no-op reverts', () => {
    const storage = createMemoryStorage();
    upsertOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [{ rowId: 'row-1', day: 6, value: 3, prevVal: 1, updatedAt: 100 }],
      storage
    );
    const afterSecondEdit = upsertOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [{ rowId: 'row-1', day: 6, value: 5, prevVal: 3, updatedAt: 200 }],
      storage
    );
    expect(afterSecondEdit).toHaveLength(1);
    expect(afterSecondEdit[0]).toMatchObject({ value: 5, prevVal: 1 });

    // Reverted back to original server value (1) -> auto-cleaned from outbox
    const afterRevert = upsertOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [{ rowId: 'row-1', day: 6, value: 1, prevVal: 5, updatedAt: 300 }],
      storage
    );
    expect(afterRevert).toHaveLength(0);
  });

  it('reconciles server rows with local outbox, flags orphaned rows, and supports clean rollback', () => {
    const storage = createMemoryStorage();
    const outbox = upsertOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [
        { rowId: 'row-1', day: 7, value: 2, prevVal: null, updatedAt: 100 },
        { rowId: 'deleted-row', day: 8, value: 1, prevVal: null, updatedAt: 101 },
      ],
      storage
    );

    const { rows: merged, orphanedKeys } = reconcileRowsWithOutbox([baseRow], outbox);
    expect(merged[0].dailyUsage).toEqual({ '6': 1, '7': 2 });
    expect(orphanedKeys).toEqual(['deleted-row:8']);

    const reverted = rollbackOutboxOnRows(merged, outbox);
    expect(reverted[0].dailyUsage).toEqual({ '6': 1 });

    const remaining = removeOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [
        { key: 'row-1:7', updatedAt: 100 },
        { key: 'deleted-row:8', updatedAt: 101 },
      ],
      storage
    );
    expect(remaining).toHaveLength(0);
    expect(readMonthOutbox('tokyo-momos', '2026-12', storage)).toHaveLength(0);

    // Keeps entry if a newer edit happened while previous batch was in flight
    upsertOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [{ rowId: 'row-1', day: 7, value: 9, prevVal: null, updatedAt: 500 }],
      storage
    );
    const preserved = removeOutboxEntries(
      'tokyo-momos',
      '2026-12',
      [{ key: 'row-1:7', updatedAt: 200 }],
      storage
    );
    expect(preserved).toHaveLength(1);
    expect(preserved[0].value).toBe(9);
  });

  it('saves and deduplicates custom stock category tags in storage', () => {
    const storage = createMemoryStorage();
    saveCustomTag('tokyo-momos', 'Dairy', storage);
    saveCustomTag('tokyo-momos', 'dairy', storage);
    saveCustomTag('tokyo-momos', 'Frozen', storage);
    expect(readCustomTags('tokyo-momos', storage)).toEqual(['Dairy', 'Frozen']);
  });
});
