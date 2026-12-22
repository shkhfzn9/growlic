import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  updateDayUsage,
  batchUpdateDayUsage,
  getMonthSheet,
  addDeliveryRow,
  updateItemLowStockThreshold,
  updateItemCategory,
  updateStockRowDetails,
} from './service';
import * as stockRepo from './repository';

vi.mock('./repository');

describe('stockSheet service', () => {
  const restaurantId = 'tokyo-momos';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects usage that exceeds remaining balance', async () => {
    vi.mocked(stockRepo.findById).mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: 10,
      unit: 'packet',
      receivedDate: '2026-12-06',
      dailyUsage: { '6': 4, '7': 3 },
      sortOrder: 0,
    });

    await expect(
      updateDayUsage(restaurantId, {
        rowId: '507f1f77bcf86cd799439011',
        day: 8,
        value: 4, // 4 + 3 + 4 = 11 > 10
      })
    ).rejects.toThrow(/exceeds remaining balance/i);

    expect(stockRepo.updateDayUsage).not.toHaveBeenCalled();
  });

  it('allows entering usage on any valid day in the month and deducts from balance', async () => {
    vi.mocked(stockRepo.findById).mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: 10,
      unit: 'packet',
      receivedDate: '2026-12-06',
      dailyUsage: {},
      sortOrder: 0,
    });
    vi.mocked(stockRepo.updateDayUsage).mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: 10,
      unit: 'packet',
      receivedDate: '2026-12-06',
      dailyUsage: { '5': 1 },
      sortOrder: 0,
    });

    const updated = await updateDayUsage(restaurantId, {
      rowId: '507f1f77bcf86cd799439011',
      day: 5,
      value: 1,
    });

    expect(stockRepo.updateDayUsage).toHaveBeenCalledWith(
      restaurantId,
      '507f1f77bcf86cd799439011',
      5,
      1
    );
    expect(updated.dailyUsage['5']).toBe(1);
  });

  it('carries over previous month remaining balance when opening an empty new month', async () => {
    vi.mocked(stockRepo.findByMonth)
      .mockResolvedValueOnce([]) // 2027-01 empty
      .mockResolvedValueOnce([
        {
          _id: 'row-dec-1',
          restaurantId,
          monthKey: '2026-12',
          itemName: 'Sezwan',
          openingQuantity: 10,
          unit: 'packet',
          receivedDate: '2026-12-06',
          dailyUsage: { '6': 1, '7': 0, '8': 0, '9': 0, '10': 1, '11': 1, '12': 1 },
          sortOrder: 0,
        },
      ]);

    vi.mocked(stockRepo.insertManyRows).mockImplementation(async (rows) =>
      rows.map((r, i) => ({ _id: `new-${i}`, ...r }))
    );

    const sheet = await getMonthSheet(restaurantId, '2027-01');
    expect(sheet.daysInMonth).toBe(31);
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]).toMatchObject({
      itemName: 'Sezwan',
      openingQuantity: 6,
      unit: 'packet',
      receivedDate: '2026-12-06',
      dailyUsage: {},
      carriedFromRowId: 'row-dec-1',
    });
  });

  it('merges new delivery into existing row of same item + unit and appends delivery log', async () => {
    vi.mocked(stockRepo.findByItemInMonth).mockResolvedValue({
      _id: 'row-existing',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: 10,
      unit: 'packet',
      receivedDate: '2026-12-06',
      deliveries: [{ quantity: 10, receivedDate: '2026-12-06' }],
      dailyUsage: { '6': 1 },
      sortOrder: 0,
    });

    vi.mocked(stockRepo.appendDeliveryToRow).mockImplementation(async (_r, id, payload) => ({
      _id: id,
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: payload.newOpeningQuantity,
      unit: 'packet',
      receivedDate: payload.latestReceivedDate,
      deliveries: payload.deliveries,
      dailyUsage: { '6': 1 },
      sortOrder: 0,
    }));

    const merged = await addDeliveryRow(restaurantId, {
      monthKey: '2026-12',
      itemName: 'sezwan',
      openingQuantity: 5,
      unit: 'packet',
      receivedDate: '2026-12-20',
    });

    expect(stockRepo.createRow).not.toHaveBeenCalled();
    expect(merged._id).toBe('row-existing');
    expect(merged.openingQuantity).toBe(15);
    expect(merged.receivedDate).toBe('2026-12-20');
    expect(merged.deliveries).toHaveLength(2);
    expect(merged.deliveries?.[0]).toMatchObject({ quantity: 10, receivedDate: '2026-12-06' });
    expect(merged.deliveries?.[1]).toMatchObject({ quantity: 5, receivedDate: '2026-12-20' });
  });

  it('creates a new delivery row when item is not yet in the month', async () => {
    vi.mocked(stockRepo.findByItemInMonth).mockResolvedValue(null);
    vi.mocked(stockRepo.createRow).mockImplementation(async (data) => ({
      _id: 'row-new',
      dailyUsage: {},
      sortOrder: 1,
      ...data,
    }));

    const created = await addDeliveryRow(restaurantId, {
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: 10,
      unit: 'packet',
      receivedDate: '2026-12-15',
    });

    expect(created.itemName).toBe('Sezwan');
    expect(created.openingQuantity).toBe(10);
    expect(created.receivedDate).toBe('2026-12-15');
  });

  it('persists custom low-stock alert threshold for an item and unit', async () => {
    vi.mocked(stockRepo.updateItemThreshold).mockResolvedValue(undefined);
    await updateItemLowStockThreshold(restaurantId, '2026-12', 'Sezwan', 5, 'packet');
    expect(stockRepo.updateItemThreshold).toHaveBeenCalledWith(
      restaurantId,
      '2026-12',
      'Sezwan',
      5,
      'packet'
    );
  });

  it('batches & deduplicates multiple day edits and validates combined row balance', async () => {
    vi.mocked(stockRepo.findByIds).mockResolvedValue([
      {
        _id: '507f1f77bcf86cd799439011',
        restaurantId,
        monthKey: '2026-12',
        itemName: 'Sezwan',
        openingQuantity: 10,
        unit: 'packet',
        receivedDate: '2026-12-06',
        dailyUsage: { '6': 2 },
        sortOrder: 0,
      },
    ]);
    vi.mocked(stockRepo.batchUpdateDayUsage).mockResolvedValue([
      {
        _id: '507f1f77bcf86cd799439011',
        restaurantId,
        monthKey: '2026-12',
        itemName: 'Sezwan',
        openingQuantity: 10,
        unit: 'packet',
        receivedDate: '2026-12-06',
        dailyUsage: { '6': 2, '7': 3, '8': 4 },
        sortOrder: 0,
      },
    ]);

    const res = await batchUpdateDayUsage(restaurantId, [
      { rowId: '507f1f77bcf86cd799439011', day: 7, value: 1 },
      { rowId: '507f1f77bcf86cd799439011', day: 7, value: 3 }, // last write wins
      { rowId: '507f1f77bcf86cd799439011', day: 8, value: 4 },
    ]);

    expect(stockRepo.findByIds).toHaveBeenCalledTimes(1);
    expect(stockRepo.batchUpdateDayUsage).toHaveBeenCalledWith(restaurantId, [
      { rowId: '507f1f77bcf86cd799439011', day: 7, value: 3 },
      { rowId: '507f1f77bcf86cd799439011', day: 8, value: 4 },
    ]);
    expect(res).toHaveLength(1);

    // Rejects when combined batch usage exceeds openingQuantity (2 + 5 + 4 = 11 > 10)
    await expect(
      batchUpdateDayUsage(restaurantId, [
        { rowId: '507f1f77bcf86cd799439011', day: 7, value: 5 },
        { rowId: '507f1f77bcf86cd799439011', day: 8, value: 4 },
      ])
    ).rejects.toThrow(/exceeds remaining balance/i);
  });

  it('persists normalized category tags for stock items', async () => {
    vi.mocked(stockRepo.updateItemCategory).mockResolvedValue(undefined);
    const saved = await updateItemCategory(restaurantId, '2026-12', 'Sezwan', 'sauces', 'packet');
    expect(saved).toBe('Sauces');
    expect(stockRepo.updateItemCategory).toHaveBeenCalledWith(
      restaurantId,
      '2026-12',
      'Sezwan',
      'Sauces',
      'packet'
    );
  });

  it('updates item name, custom tag, quantity, portion/unit, and date while enforcing used stock floor', async () => {
    vi.mocked(stockRepo.findById).mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Paneer',
      category: 'Veg',
      openingQuantity: 10,
      unit: 'kg',
      receivedDate: '2026-12-06',
      dailyUsage: { '6': 4 },
      sortOrder: 0,
    });
    vi.mocked(stockRepo.updateRowDetails).mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Malai Paneer',
      category: 'Dairy',
      openingQuantity: 12,
      unit: 'portion',
      receivedDate: '2026-12-07',
      dailyUsage: { '6': 4 },
      lowStockThreshold: 3,
      sortOrder: 0,
    });

    await expect(
      updateStockRowDetails(restaurantId, {
        rowId: '507f1f77bcf86cd799439011',
        itemName: 'Paneer',
        category: 'Dairy',
        openingQuantity: 3, // < 4 used
        unit: 'portion',
        receivedDate: '2026-12-06',
      })
    ).rejects.toThrow(/less than already-used stock/i);

    const updated = await updateStockRowDetails(restaurantId, {
      rowId: '507f1f77bcf86cd799439011',
      itemName: 'Malai Paneer',
      category: 'Dairy',
      openingQuantity: 12,
      unit: 'portion',
      receivedDate: '2026-12-07',
      lowStockThreshold: 3,
    });

    expect(updated.category).toBe('Dairy');
    expect(updated.unit).toBe('portion');
    expect(updated.openingQuantity).toBe(12);
  });

  it('stores optional per-unit price and computes weighted rate when restocking', async () => {
    vi.mocked(stockRepo.findByItemInMonth).mockResolvedValue({
      _id: 'row-p1',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Oil',
      category: 'Veg',
      openingQuantity: 10,
      unit: 'litre',
      unitPrice: 120,
      receivedDate: '2026-12-06',
      deliveries: [{ quantity: 10, receivedDate: '2026-12-06', unitPrice: 120, totalCost: 1200 }],
      dailyUsage: {},
      sortOrder: 0,
    });
    vi.mocked(stockRepo.appendDeliveryToRow).mockImplementation(async (_r, _id, payload) => ({
      _id: 'row-p1',
      restaurantId,
      monthKey: '2026-12',
      itemName: 'Oil',
      category: 'Veg',
      openingQuantity: payload.newOpeningQuantity,
      unit: 'litre',
      unitPrice: payload.unitPrice,
      receivedDate: payload.latestReceivedDate,
      deliveries: payload.deliveries,
      dailyUsage: {},
      sortOrder: 0,
    }));

    const res = await addDeliveryRow(restaurantId, {
      monthKey: '2026-12',
      itemName: 'Oil',
      openingQuantity: 10,
      unit: 'litre',
      unitPrice: 140,
      receivedDate: '2026-12-15',
    });

    // (1200 + 1400) / 20 = 130
    expect(res.unitPrice).toBe(130);
    expect(res.openingQuantity).toBe(20);
  });
});
