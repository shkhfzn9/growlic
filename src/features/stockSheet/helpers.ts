import {
  BUILTIN_STOCK_CATEGORIES,
  IStockSheetRow,
  ItemStockHealthSummary,
  STOCK_CATEGORIES,
  StockCategory,
} from './types';

function formatCustomTagLabel(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  if (!collapsed) return 'Other';
  return collapsed.charAt(0).toUpperCase() + collapsed.slice(1);
}

export function normalizeStockCategory(input?: string | null): StockCategory {
  const collapsed = (input || '').trim().replace(/\s+/g, ' ');
  const cleaned = collapsed.toLowerCase();
  if (!cleaned || cleaned === 'other') return 'Other';
  if (cleaned === 'veg' || cleaned === 'vegetable' || cleaned === 'vegetables') return 'Veg';
  if (cleaned === 'meat' || cleaned === 'mutton') return 'Meat';
  if (cleaned === 'chicken') return 'Chicken';
  if (cleaned === 'sauce' || cleaned === 'sauces') return 'Sauces';
  if (cleaned === 'packaging' || cleaned === 'pack' || cleaned === 'packing') return 'Packaging';
  if (cleaned === 'spice' || cleaned === 'spices' || cleaned === 'masala') return 'Spices';
  const exact = STOCK_CATEGORIES.find((c) => c.toLowerCase() === cleaned);
  return exact || formatCustomTagLabel(collapsed);
}

export function inferStockCategoryFromName(itemName: string): StockCategory | null {
  const lower = (itemName || '').trim().toLowerCase();
  if (!lower) return null;
  if (/\b(chicken|breast|thigh|wing|wings|drumstick|lolipop|lollipop)\b/.test(lower)) {
    return 'Chicken';
  }
  if (/\b(mutton|meat|lamb|beef|pork|fish|prawn|prawns|shrimp|keema)\b/.test(lower)) {
    return 'Meat';
  }
  if (
    /\b(sauce|sauces|sezwan|schezwan|schezuan|chilli\s*sauce|soy|soya|ketchup|mayo|mayonnaise|vinegar|chutney|dip|paste|dressing|marinade)\b/.test(
      lower
    )
  ) {
    return 'Sauces';
  }
  if (
    /\b(box|boxes|bag|bags|foil|container|cup|cups|straw|napkin|tissue|lid|pouch|pack|packet|packaging|tray|spoon|fork|wrap)\b/.test(
      lower
    )
  ) {
    return 'Packaging';
  }
  if (
    /\b(spice|spices|masala|chilli|chili|pepper|salt|turmeric|haldi|cumin|jeera|oregano|chilli\s*flakes|seasoning|cardamom|clove|cinnamon|garam|coriander|dhania)\b/.test(
      lower
    )
  ) {
    return 'Spices';
  }
  if (
    /\b(veg|onion|tomato|cabbage|carrot|paneer|corn|capsicum|mushroom|potato|garlic|ginger|spinach|palak|peas|beans|lemon|coriander|lettuce|cucumber)\b/.test(
      lower
    )
  ) {
    return 'Veg';
  }
  return null;
}

export function groupItemsByCategory<T extends { category?: StockCategory | string }>(
  items: T[]
): Array<{ category: StockCategory; items: T[] }> {
  const map = new Map<StockCategory, T[]>();
  const customCategories: string[] = [];

  for (const item of items) {
    const cat = normalizeStockCategory(item.category);
    let list = map.get(cat);
    if (!list) {
      list = [];
      map.set(cat, list);
      if (
        !BUILTIN_STOCK_CATEGORIES.includes(cat as (typeof BUILTIN_STOCK_CATEGORIES)[number]) &&
        cat !== 'Other'
      ) {
        customCategories.push(cat);
      }
    }
    list.push(item);
  }

  customCategories.sort((a, b) => a.localeCompare(b));

  const orderedKeys: StockCategory[] = [
    ...BUILTIN_STOCK_CATEGORIES,
    ...customCategories,
    'Other',
  ];

  return orderedKeys
    .filter((category) => (map.get(category)?.length ?? 0) > 0)
    .map((category) => ({
      category,
      items: map.get(category)!,
    }));
}

export function getAllAvailableStockCategories(
  rows: Array<{ category?: string }>,
  savedCustomTags: string[] = []
): StockCategory[] {
  const customSet = new Set<string>();
  let hasOther = false;

  const inspect = (raw?: string) => {
    const cat = normalizeStockCategory(raw);
    if (cat === 'Other') {
      hasOther = true;
    } else if (
      !BUILTIN_STOCK_CATEGORIES.includes(cat as (typeof BUILTIN_STOCK_CATEGORIES)[number])
    ) {
      customSet.add(cat);
    }
  };

  savedCustomTags.forEach((tag) => inspect(tag));
  rows.forEach((r) => {
    if (r.category) inspect(r.category);
  });

  const sortedCustom = Array.from(customSet).sort((a, b) => a.localeCompare(b));
  return hasOther
    ? [...BUILTIN_STOCK_CATEGORIES, ...sortedCustom, 'Other']
    : [...BUILTIN_STOCK_CATEGORIES, ...sortedCustom];
}

export function roundQty(val: number): number {
  return Math.round((val + Number.EPSILON) * 1000) / 1000;
}

export function roundCurrency(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function roundUnitPrice(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

export function formatCurrency(amount: number): string {
  const clean = roundCurrency(amount);
  const formatted = clean.toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(clean) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `₹${formatted}`;
}

export function formatUnitRate(unitPrice: number, unit?: string): string {
  const cleanRate = roundCurrency(unitPrice) === roundUnitPrice(unitPrice)
    ? roundCurrency(unitPrice)
    : roundUnitPrice(unitPrice);
  const formatted = cleanRate.toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(cleanRate) ? 0 : 2,
    maximumFractionDigits: 4,
  });
  const cleanUnit = (unit || '').trim() || 'unit';
  return `₹${formatted}/${cleanUnit}`;
}

export function getDaysInMonth(monthKey: string): number {
  const [yearStr, monthStr] = monthKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!year || !month || month < 1 || month > 12) return 31;
  return new Date(year, month, 0).getDate();
}

export function getPreviousMonthKey(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  let year = Number(yearStr);
  let month = Number(monthStr) - 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function getNextMonthKey(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  let year = Number(yearStr);
  let month = Number(monthStr) + 1;
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function getCurrentIstDateStr(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().split('T')[0];
}

export function getCurrentIstMonthKey(): string {
  return getCurrentIstDateStr().slice(0, 7);
}

/**
 * Formats YYYY-MM-DD as d/m/yy (e.g. 2026-12-06 -> 6/12/26).
 */
export function formatReceiptDate(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
  const [yearStr, monthStr, dayStr] = isoDate.split('-');
  const day = Number(dayStr);
  const month = Number(monthStr);
  const shortYear = yearStr.slice(-2);
  return `${day}/${month}/${shortYear}`;
}

/**
 * Formats YYYY-MM-DD as dd/mm/yyyy (e.g. 2026-12-18 -> 18/12/2026) for date/month/year inputs.
 */
export function formatDateInputDDMMYYYY(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
  const [yearStr, monthStr, dayStr] = isoDate.split('-');
  return `${dayStr}/${monthStr}/${yearStr}`;
}

/**
 * Parses a date/month/year string (dd/mm/yyyy, d/m/yyyy, or d/m/yy; / or -) into YYYY-MM-DD.
 * Returns null if the string is not a valid calendar date.
 */
export function parseDateMonthYearToIso(raw: string): string | null {
  const cleaned = (raw || '').trim();
  const match = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2}|\d{4})$/.exec(cleaned);
  if (!match) return null;

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2099) {
    return null;
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!year || !month) return monthKey;
  return new Date(year, month - 1, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
}

/**
 * Formats quantity + unit cleanly, e.g. 10 + "packet" -> "10 packet".
 */
export function formatQuantityWithUnit(quantity: number, unit: string): string {
  const cleanQty = roundQty(quantity);
  const cleanUnit = (unit || '').trim();
  return cleanUnit ? `${cleanQty} ${cleanUnit}` : String(cleanQty);
}

/**
 * Computes total used and remaining balance for a single delivery row.
 */
export function calculateRowUsageAndBalance(row: Pick<IStockSheetRow, 'openingQuantity' | 'dailyUsage'>): {
  totalUsed: number;
  balance: number;
} {
  let sum = 0;
  const usage = row.dailyUsage || {};
  for (const val of Object.values(usage)) {
    if (typeof val === 'number' && !Number.isNaN(val) && val > 0) {
      sum += val;
    }
  }
  const totalUsed = roundQty(sum);
  const balance = roundQty(Math.max(0, row.openingQuantity - totalUsed));
  return { totalUsed, balance };
}

/**
 * Returns whether a specific day (1..31) in `monthKey` is before the row's receipt date
 * or in the future relative to `todayDateStr` (YYYY-MM-DD).
 */
export function getDayCellStatus(
  monthKey: string,
  day: number,
  receivedDate: string,
  todayDateStr: string = getCurrentIstDateStr()
): 'before_receipt' | 'future' | 'editable' {
  const cellDateStr = `${monthKey}-${String(day).padStart(2, '0')}`;
  if (receivedDate && cellDateStr < receivedDate) {
    return 'before_receipt';
  }
  if (todayDateStr && cellDateStr > todayDateStr) {
    return 'future';
  }
  return 'editable';
}

/**
 * Formats a day cell's display text according to the notebook register rules:
 * - Blank ("") for days before receipt or future days, or unset days.
 * - "-" when 0 is recorded (nothing used that day).
 * - Numeric string when > 0 is recorded.
 */
export function getDayCellDisplay(
  row: Pick<IStockSheetRow, 'monthKey' | 'receivedDate' | 'dailyUsage'>,
  day: number
): string {
  const val = row.dailyUsage?.[String(day)];
  if (val === undefined || val === null) {
    return '';
  }
  if (val === 0) {
    return '-';
  }
  return String(roundQty(val));
}

/**
 * Builds carry-over rows for `targetMonthKey` from `previousRows`, preserving original receivedDate
 * and setting openingQuantity = remaining balance for rows with balance > 0.
 */
export function buildCarryOverPayloads(
  previousRows: IStockSheetRow[],
  targetMonthKey: string,
  existingCarriedIds: Set<string> = new Set()
): Array<{
  restaurantId: string;
  monthKey: string;
  itemName: string;
  category: StockCategory;
  openingQuantity: number;
  unit: string;
  unitPrice: number | null;
  receivedDate: string;
  deliveries: Array<{
    quantity: number;
    receivedDate: string;
    unitPrice?: number | null;
    totalCost?: number | null;
  }>;
  dailyUsage: Record<string, number>;
  lowStockThreshold: number | null;
  carriedFromRowId: string;
  sortOrder: number;
}> {
  const payloads: Array<{
    restaurantId: string;
    monthKey: string;
    itemName: string;
    category: StockCategory;
    openingQuantity: number;
    unit: string;
    unitPrice: number | null;
    receivedDate: string;
    deliveries: Array<{
      quantity: number;
      receivedDate: string;
      unitPrice?: number | null;
      totalCost?: number | null;
    }>;
    dailyUsage: Record<string, number>;
    lowStockThreshold: number | null;
    carriedFromRowId: string;
    sortOrder: number;
  }> = [];

  previousRows.forEach((prev, idx) => {
    if (existingCarriedIds.has(prev._id)) return;
    const { balance } = calculateRowUsageAndBalance(prev);
    if (balance <= 0) return;

    const unitPrice =
      prev.unitPrice !== undefined && prev.unitPrice !== null ? Number(prev.unitPrice) : null;
    const carriedCost = unitPrice !== null ? roundCurrency(balance * unitPrice) : null;

    payloads.push({
      restaurantId: prev.restaurantId,
      monthKey: targetMonthKey,
      itemName: prev.itemName,
      category: normalizeStockCategory(prev.category),
      openingQuantity: balance,
      unit: prev.unit,
      unitPrice,
      receivedDate: prev.receivedDate, // Preserve receipt date
      deliveries: [
        {
          quantity: balance,
          receivedDate: prev.receivedDate,
          unitPrice,
          totalCost: carriedCost,
        },
      ],
      dailyUsage: {},
      lowStockThreshold: prev.lowStockThreshold ?? null,
      carriedFromRowId: prev._id,
      sortOrder: prev.sortOrder ?? idx,
    });
  });

  return payloads;
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().split('T')[0];
}

function diffDaysInclusive(startIso: string, endIso: string): number {
  const [y1, m1, d1] = startIso.split('-').map(Number);
  const [y2, m2, d2] = endIso.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  if (t2 < t1) return 0;
  return Math.floor((t2 - t1) / 86400000) + 1;
}

/**
 * Aggregates all delivery rows by item name + unit to show combined stock,
 * batch history (with receipt dates), average daily usage, days left, and refill alerts.
 */
export function computeItemHealthSummaries(
  rows: IStockSheetRow[],
  monthKey: string,
  todayDateStr: string = getCurrentIstDateStr()
): ItemStockHealthSummary[] {
  const daysInMonth = getDaysInMonth(monthKey);
  const monthStart = `${monthKey}-01`;
  const monthEnd = `${monthKey}-${String(daysInMonth).padStart(2, '0')}`;
  const effectiveEnd = todayDateStr < monthEnd ? todayDateStr : monthEnd;

  const grouped = new Map<
    string,
    {
      itemName: string;
      category: StockCategory;
      unit: string;
      lowStockThreshold: number | null;
      rows: IStockSheetRow[];
    }
  >();

  for (const row of rows) {
    const key = `${row.itemName.trim().toLowerCase()}__${(row.unit || '').trim().toLowerCase()}`;
    const existing = grouped.get(key);
    const rowCategory = normalizeStockCategory(row.category);
    if (!existing) {
      grouped.set(key, {
        itemName: row.itemName.trim(),
        category: rowCategory,
        unit: (row.unit || '').trim(),
        lowStockThreshold:
          row.lowStockThreshold !== undefined && row.lowStockThreshold !== null
            ? Number(row.lowStockThreshold)
            : null,
        rows: [row],
      });
    } else {
      existing.rows.push(row);
      if (rowCategory !== 'Other') {
        existing.category = rowCategory;
      }
      if (row.lowStockThreshold !== undefined && row.lowStockThreshold !== null) {
        existing.lowStockThreshold = Number(row.lowStockThreshold);
      }
    }
  }

  const summaries: ItemStockHealthSummary[] = [];

  for (const [key, group] of grouped.entries()) {
    let totalReceived = 0;
    let totalUsed = 0;
    let pricedQty = 0;
    let pricedCostSum = 0;
    let earliestActiveStart = '';
    const deliveryLog: Array<{
      key: string;
      receivedDate: string;
      formattedDate: string;
      quantity: number;
      unitPrice: number | null;
      totalCost: number | null;
    }> = [];

    const batches = group.rows.map((row) => {
      const { totalUsed: rowUsed, balance: rowBalance } = calculateRowUsageAndBalance(row);
      totalReceived += row.openingQuantity;
      totalUsed += rowUsed;

      const rowFallbackPrice =
        row.unitPrice !== undefined && row.unitPrice !== null ? Number(row.unitPrice) : null;
      const rowDeliveries =
        row.deliveries && row.deliveries.length > 0
          ? row.deliveries
          : [
              {
                quantity: row.openingQuantity,
                receivedDate: row.receivedDate,
                unitPrice: rowFallbackPrice,
                totalCost:
                  rowFallbackPrice !== null
                    ? roundCurrency(row.openingQuantity * rowFallbackPrice)
                    : null,
              },
            ];

      rowDeliveries.forEach((d, dIdx) => {
        const clampedStart = d.receivedDate < monthStart ? monthStart : d.receivedDate;
        if (!earliestActiveStart || clampedStart < earliestActiveStart) {
          earliestActiveStart = clampedStart;
        }
        const qty = roundQty(d.quantity);
        let dUnitPrice =
          d.unitPrice !== undefined && d.unitPrice !== null ? Number(d.unitPrice) : null;
        let dTotalCost =
          d.totalCost !== undefined && d.totalCost !== null ? Number(d.totalCost) : null;

        if (dUnitPrice === null && dTotalCost !== null && qty > 0) {
          dUnitPrice = roundUnitPrice(dTotalCost / qty);
        } else if (dTotalCost === null && dUnitPrice !== null) {
          dTotalCost = roundCurrency(qty * dUnitPrice);
        } else if (dUnitPrice === null && dTotalCost === null && rowFallbackPrice !== null) {
          dUnitPrice = rowFallbackPrice;
          dTotalCost = roundCurrency(qty * rowFallbackPrice);
        }

        if (dTotalCost !== null && qty > 0) {
          pricedQty += qty;
          pricedCostSum += dTotalCost;
        }

        deliveryLog.push({
          key: `${row._id}-${dIdx}`,
          receivedDate: d.receivedDate,
          formattedDate: formatReceiptDate(d.receivedDate),
          quantity: qty,
          unitPrice: dUnitPrice,
          totalCost: dTotalCost,
        });
      });

      return {
        rowId: row._id,
        receivedDate: row.receivedDate,
        formattedDate: formatReceiptDate(row.receivedDate),
        openingQuantity: roundQty(row.openingQuantity),
        totalUsed: rowUsed,
        balance: rowBalance,
      };
    });

    totalReceived = roundQty(totalReceived);
    totalUsed = roundQty(totalUsed);
    const totalBalance = roundQty(Math.max(0, totalReceived - totalUsed));

    const effectiveUnitPrice =
      pricedQty > 0 ? roundUnitPrice(pricedCostSum / pricedQty) : null;
    const totalStockCost =
      effectiveUnitPrice !== null ? roundCurrency(totalReceived * effectiveUnitPrice) : null;
    const totalUsedCost =
      effectiveUnitPrice !== null ? roundCurrency(totalUsed * effectiveUnitPrice) : null;
    const remainingStockValue =
      effectiveUnitPrice !== null ? roundCurrency(totalBalance * effectiveUnitPrice) : null;
    const alertThresholdValue =
      effectiveUnitPrice !== null && group.lowStockThreshold !== null
        ? roundCurrency(group.lowStockThreshold * effectiveUnitPrice)
        : null;

    let avgDailyUsage = 0;
    if (totalUsed > 0 && earliestActiveStart && effectiveEnd >= earliestActiveStart) {
      const spanDays = Math.max(1, diffDaysInclusive(earliestActiveStart, effectiveEnd));
      avgDailyUsage = Math.round((totalUsed / spanDays) * 100) / 100;
    }

    let estimatedDaysLeft: number | null = null;
    let estimatedRefillDate: string | null = null;

    if (totalBalance <= 0) {
      estimatedDaysLeft = 0;
      estimatedRefillDate = formatReceiptDate(todayDateStr);
    } else if (avgDailyUsage > 0) {
      estimatedDaysLeft = Math.round((totalBalance / avgDailyUsage) * 10) / 10;
      const wholeDays = Math.max(0, Math.floor(totalBalance / avgDailyUsage));
      estimatedRefillDate = formatReceiptDate(addDaysToIsoDate(todayDateStr, wholeDays));
    }

    let status: 'out' | 'low' | 'healthy' = 'healthy';
    if (totalBalance <= 0) {
      status = 'out';
    } else if (
      group.lowStockThreshold !== null
        ? totalBalance < group.lowStockThreshold
        : estimatedDaysLeft !== null && estimatedDaysLeft <= 3
    ) {
      status = 'low';
    }

    summaries.push({
      key,
      itemName: group.itemName,
      category: group.category,
      unit: group.unit,
      totalReceived,
      totalUsed,
      totalBalance,
      avgDailyUsage,
      estimatedDaysLeft,
      estimatedRefillDate,
      lowStockThreshold: group.lowStockThreshold,
      status,
      batches,
      unitPrice: effectiveUnitPrice,
      totalStockCost,
      totalUsedCost,
      remainingStockValue,
      alertThresholdValue,
      deliveryLog,
    });
  }

  // Sort: out of stock first, then low stock, then healthy
  const rank = { out: 0, low: 1, healthy: 2 };
  return summaries.sort((a, b) => rank[a.status] - rank[b.status]);
}
