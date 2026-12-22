import { describe, it, expect } from 'vitest';
import {
  getDaysInMonth,
  formatReceiptDate,
  formatDateInputDDMMYYYY,
  parseDateMonthYearToIso,
  formatQuantityWithUnit,
  calculateRowUsageAndBalance,
  getDayCellDisplay,
  buildCarryOverPayloads,
  computeItemHealthSummaries,
  normalizeStockCategory,
  inferStockCategoryFromName,
  groupItemsByCategory,
  getAllAvailableStockCategories,
} from './helpers';
import { IStockSheetRow } from './types';

describe('stockSheet helpers', () => {
  const sezwanRow: IStockSheetRow = {
    _id: 'row-1',
    restaurantId: 'tokyo-momos',
    monthKey: '2026-12',
    itemName: 'Sezwan',
    openingQuantity: 10,
    unit: 'packet',
    receivedDate: '2026-12-06',
    dailyUsage: {
      '6': 1,
      '7': 0,
      '8': 0,
      '9': 0,
      '10': 1,
      '11': 1,
      '12': 1,
    },
    sortOrder: 0,
  };

  it('matches month lengths accurately including leap years', () => {
    expect(getDaysInMonth('2026-12')).toBe(31);
    expect(getDaysInMonth('2026-11')).toBe(30);
    expect(getDaysInMonth('2026-02')).toBe(28);
    expect(getDaysInMonth('2024-02')).toBe(29);
  });

  it('formats receipt date as d/m/yy and quantity with unit', () => {
    expect(formatReceiptDate('2026-12-06')).toBe('6/12/26');
    expect(formatQuantityWithUnit(10, 'packet')).toBe('10 packet');
    expect(formatDateInputDDMMYYYY('2026-12-18')).toBe('18/12/2026');
    expect(parseDateMonthYearToIso('6/12/26')).toBe('2026-12-06');
    expect(parseDateMonthYearToIso('18/12/2026')).toBe('2026-12-18');
    expect(parseDateMonthYearToIso('31/02/2026')).toBeNull();
  });

  it('renders the exact Sezwan example row and computes balance = 6', () => {
    // Days 1-5 before receipt are blank
    for (let d = 1; d <= 5; d++) {
      expect(getDayCellDisplay(sezwanRow, d)).toBe('');
    }
    expect(getDayCellDisplay(sezwanRow, 6)).toBe('1');
    expect(getDayCellDisplay(sezwanRow, 7)).toBe('-');
    expect(getDayCellDisplay(sezwanRow, 8)).toBe('-');
    expect(getDayCellDisplay(sezwanRow, 9)).toBe('-');
    expect(getDayCellDisplay(sezwanRow, 10)).toBe('1');
    expect(getDayCellDisplay(sezwanRow, 11)).toBe('1');
    expect(getDayCellDisplay(sezwanRow, 12)).toBe('1');
    // Unset future days are blank
    expect(getDayCellDisplay(sezwanRow, 13)).toBe('');

    const { totalUsed, balance } = calculateRowUsageAndBalance(sezwanRow);
    expect(totalUsed).toBe(4);
    expect(balance).toBe(6);
  });

  it('carries over rows with stock remaining into new month keeping original Date', () => {
    const emptyRow: IStockSheetRow = {
      ...sezwanRow,
      _id: 'row-2',
      itemName: 'Soy Sauce',
      openingQuantity: 2,
      unit: 'bottle',
      dailyUsage: { '6': 2 },
    };

    const carried = buildCarryOverPayloads([sezwanRow, emptyRow], '2027-01');
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({
      monthKey: '2027-01',
      itemName: 'Sezwan',
      openingQuantity: 6,
      unit: 'packet',
      receivedDate: '2026-12-06',
      dailyUsage: {},
      carriedFromRowId: 'row-1',
    });

    // Does not duplicate if already carried over
    const deduped = buildCarryOverPayloads([sezwanRow], '2027-01', new Set(['row-1']));
    expect(deduped).toHaveLength(0);
  });

  it('combines multi-batch deliveries of the same item, computes daily run-rate, and flags low stock', () => {
    const restockRow: IStockSheetRow = {
      _id: 'row-2',
      restaurantId: 'tokyo-momos',
      monthKey: '2026-12',
      itemName: 'Sezwan',
      openingQuantity: 5,
      unit: 'packet',
      receivedDate: '2026-12-20',
      dailyUsage: { '20': 2 },
      lowStockThreshold: 10,
      sortOrder: 1,
    };

    const summaries = computeItemHealthSummaries([sezwanRow, restockRow], '2026-12', '2026-12-20');
    expect(summaries).toHaveLength(1);
    const s = summaries[0];
    expect(s.totalReceived).toBe(15);
    expect(s.totalUsed).toBe(6); // 4 from row 1 + 2 from row 2
    expect(s.totalBalance).toBe(9);
    expect(s.batches).toHaveLength(2);
    expect(s.batches[0].formattedDate).toBe('6/12/26');
    expect(s.batches[1].formattedDate).toBe('20/12/26');
    expect(s.batches[1].openingQuantity).toBe(5);
    // 6 used over 15 days (Dec 6 .. Dec 20 inclusive) = 0.4/day -> ~22.5 days left
    expect(s.avgDailyUsage).toBe(0.4);
    expect(s.estimatedDaysLeft).toBe(22.5);
    // totalBalance (9) < lowStockThreshold (10) -> 'low'
    expect(s.status).toBe('low');
  });

  it('does not trigger refill when custom threshold is set and balance has not dropped below limit, even if runway <= 3d', () => {
    const highBurnHealthyRow: IStockSheetRow = {
      _id: 'row-3',
      restaurantId: 'tokyo-momos',
      monthKey: '2026-12',
      itemName: 'Sauce',
      openingQuantity: 10,
      unit: 'packet',
      receivedDate: '2026-12-18',
      dailyUsage: { '18': 4 }, // balance = 6, avg = 4/day, runway = 1.5 days (<= 3d)
      lowStockThreshold: 3, // alert strictly below 3
      sortOrder: 0,
    };

    const [healthySummary] = computeItemHealthSummaries(
      [highBurnHealthyRow],
      '2026-12',
      '2026-12-18'
    );
    expect(healthySummary.totalBalance).toBe(6);
    expect(healthySummary.estimatedDaysLeft).toBe(1.5);
    expect(healthySummary.status).toBe('healthy');

    // Exact boundary: balance === lowStockThreshold (3) should still be healthy ("Alert below 3")
    const atLimitRow: IStockSheetRow = {
      ...highBurnHealthyRow,
      dailyUsage: { '18': 7 }, // balance = 3
    };
    const [atLimitSummary] = computeItemHealthSummaries([atLimitRow], '2026-12', '2026-12-18');
    expect(atLimitSummary.totalBalance).toBe(3);
    expect(atLimitSummary.status).toBe('healthy');

    // Below threshold: balance = 2 (< 3) -> 'low'
    const belowLimitRow: IStockSheetRow = {
      ...highBurnHealthyRow,
      dailyUsage: { '18': 8 }, // balance = 2
    };
    const [belowLimitSummary] = computeItemHealthSummaries(
      [belowLimitRow],
      '2026-12',
      '2026-12-18'
    );
    expect(belowLimitSummary.totalBalance).toBe(2);
    expect(belowLimitSummary.status).toBe('low');

    // No custom threshold -> falls back to <= 3d runway
    const autoRunwayRow: IStockSheetRow = {
      ...highBurnHealthyRow,
      lowStockThreshold: null,
    };
    const [autoSummary] = computeItemHealthSummaries([autoRunwayRow], '2026-12', '2026-12-18');
    expect(autoSummary.status).toBe('low');
  });

  it('normalizes, infers, and groups items cleanly across built-in and custom tags', () => {
    expect(normalizeStockCategory('sauces')).toBe('Sauces');
    expect(normalizeStockCategory('CHICKEN')).toBe('Chicken');
    expect(normalizeStockCategory('')).toBe('Other');
    expect(normalizeStockCategory('dairy & milk')).toBe('Dairy & milk');

    expect(inferStockCategoryFromName('Sezwan Sauce')).toBe('Sauces');
    expect(inferStockCategoryFromName('Chicken Breast')).toBe('Chicken');
    expect(inferStockCategoryFromName('Mutton Keema')).toBe('Meat');
    expect(inferStockCategoryFromName('Takeaway Box')).toBe('Packaging');
    expect(inferStockCategoryFromName('Garam Masala')).toBe('Spices');
    expect(inferStockCategoryFromName('Paneer Cubes')).toBe('Veg');

    const grouped = groupItemsByCategory([
      { itemName: 'Butter', category: 'Dairy' },
      { itemName: 'Oregano', category: 'Spices' },
      { itemName: 'Onion', category: 'Veg' },
      { itemName: 'Sezwan', category: 'Sauces' },
      { itemName: 'Box', category: 'Packaging' },
      { itemName: 'Wings', category: 'Chicken' },
      { itemName: 'Mutton', category: 'Meat' },
    ]);

    expect(grouped.map((g) => g.category)).toEqual([
      'Veg',
      'Meat',
      'Chicken',
      'Sauces',
      'Packaging',
      'Spices',
      'Dairy',
    ]);

    expect(
      getAllAvailableStockCategories([{ category: 'Frozen' }], ['Dairy', 'Veg'])
    ).toEqual(['Veg', 'Meat', 'Chicken', 'Sauces', 'Packaging', 'Spices', 'Dairy', 'Frozen']);
  });

  it('calculates per-unit rate, remaining inventory value, and alert limit total dynamically', () => {
    const pricedRow: IStockSheetRow = {
      _id: 'row-price-1',
      restaurantId: 'tokyo-momos',
      monthKey: '2026-12',
      itemName: 'Chicken',
      category: 'Chicken',
      openingQuantity: 15,
      unit: 'kg',
      unitPrice: 220,
      receivedDate: '2026-12-06',
      deliveries: [
        { quantity: 10, receivedDate: '2026-12-06', unitPrice: 200, totalCost: 2000 },
        { quantity: 5, receivedDate: '2026-12-10', unitPrice: 260, totalCost: 1300 },
      ],
      dailyUsage: { '6': 5 }, // used 5 -> 10 kg left
      lowStockThreshold: 4,
      sortOrder: 0,
    };

    const [summary] = computeItemHealthSummaries([pricedRow], '2026-12', '2026-12-18');
    // Weighted avg rate: (2000 + 1300) / 15 = 220/kg
    expect(summary.unitPrice).toBe(220);
    expect(summary.totalStockCost).toBe(3300);
    expect(summary.totalUsedCost).toBe(1100);
    expect(summary.remainingStockValue).toBe(2200);
    expect(summary.alertThresholdValue).toBe(880); // 4 * 220

    // Updating alert threshold updates alertThresholdValue dynamically
    const [updatedAlertSummary] = computeItemHealthSummaries(
      [{ ...pricedRow, lowStockThreshold: 6 }],
      '2026-12',
      '2026-12-18'
    );
    expect(updatedAlertSummary.alertThresholdValue).toBe(1320); // 6 * 220
  });
});
