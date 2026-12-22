import * as stockRepo from './repository';
import {
  IStockSheetRow,
  StockCategory,
  StockSheetMonthData,
  AddDeliveryRowInput,
  UpdateDayUsageInput,
  UpdateStockRowInput,
} from './types';
import {
  getDaysInMonth,
  getPreviousMonthKey,
  calculateRowUsageAndBalance,
  buildCarryOverPayloads,
  normalizeStockCategory,
  roundCurrency,
  roundQty,
  roundUnitPrice,
} from './helpers';
import { ValidationError, NotFoundError } from '@/shared/errors';

function validateMonthKey(monthKey: string) {
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new ValidationError('Invalid month format (expected YYYY-MM)');
  }
}

/**
 * Loads the stock sheet for a month.
 * If the target month is empty and the immediately preceding month has rows with remaining stock,
 * carries those rows over automatically (preserving original receipt date and remaining balance as openingQuantity).
 */
export async function getMonthSheet(
  restaurantId: string,
  monthKey: string
): Promise<StockSheetMonthData> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  validateMonthKey(monthKey);

  const prevMonthKey = getPreviousMonthKey(monthKey);
  const [rows, prevRows] = await Promise.all([
    stockRepo.findByMonth(restaurantId, monthKey),
    stockRepo.findByMonth(restaurantId, prevMonthKey),
  ]);

  let finalRows = rows;
  if (finalRows.length === 0 && prevRows.length > 0) {
    const payloads = buildCarryOverPayloads(prevRows, monthKey);
    if (payloads.length > 0) {
      finalRows = await stockRepo.insertManyRows(payloads);
    }
  }

  return {
    monthKey,
    daysInMonth: getDaysInMonth(monthKey),
    rows: finalRows,
    hasPreviousMonthRows: prevRows.length > 0,
  };
}

/**
 * Carries over any un-carried rows with positive balance from the previous month into `monthKey`.
 */
export async function syncCarryOverFromPreviousMonth(
  restaurantId: string,
  monthKey: string
): Promise<IStockSheetRow[]> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  validateMonthKey(monthKey);

  const prevMonthKey = getPreviousMonthKey(monthKey);
  const [currentRows, prevRows] = await Promise.all([
    stockRepo.findByMonth(restaurantId, monthKey),
    stockRepo.findByMonth(restaurantId, prevMonthKey),
  ]);

  const existingCarriedIds = new Set(
    currentRows.map((r) => r.carriedFromRowId).filter((id): id is string => Boolean(id))
  );

  const payloads = buildCarryOverPayloads(prevRows, monthKey, existingCarriedIds).map(
    (p, idx) => ({ ...p, sortOrder: currentRows.length + idx })
  );

  if (payloads.length > 0) {
    await stockRepo.insertManyRows(payloads);
  }

  return stockRepo.findByMonth(restaurantId, monthKey);
}

/**
 * Logs a new stock delivery for `monthKey`.
 * If an entry for the same item + unit already exists in the month, adds the quantity into that same row
 * and appends the dated entry to its `deliveries` log so the sheet stays consolidated per item.
 */
export async function addDeliveryRow(
  restaurantId: string,
  input: AddDeliveryRowInput
): Promise<IStockSheetRow> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  validateMonthKey(input.monthKey);

  const itemName = (input.itemName || '').trim();
  if (!itemName) {
    throw new ValidationError('Item name is required');
  }

  const openingQuantity = Number(input.openingQuantity);
  if (Number.isNaN(openingQuantity) || openingQuantity <= 0) {
    throw new ValidationError('Quantity must be greater than 0');
  }

  if (!input.receivedDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.receivedDate)) {
    throw new ValidationError('Valid receipt date is required');
  }

  const rowMonthEnd = `${input.monthKey}-${String(getDaysInMonth(input.monthKey)).padStart(2, '0')}`;
  if (input.receivedDate > rowMonthEnd) {
    throw new ValidationError('Receipt date cannot be after the selected month');
  }

  const cleanUnit = (input.unit || '').trim();
  const cleanQty = roundQty(openingQuantity);
  const cleanCategory = normalizeStockCategory(input.category);
  const rawPrice =
    input.unitPrice !== undefined && input.unitPrice !== null && !Number.isNaN(Number(input.unitPrice))
      ? Number(input.unitPrice)
      : null;
  if (rawPrice !== null && rawPrice < 0) {
    throw new ValidationError('Price cannot be negative');
  }
  const cleanUnitPrice = rawPrice !== null ? roundUnitPrice(rawPrice) : null;
  const deliveryCost = cleanUnitPrice !== null ? roundCurrency(cleanQty * cleanUnitPrice) : null;
  const cleanThreshold =
    input.lowStockThreshold !== undefined &&
    input.lowStockThreshold !== null &&
    !Number.isNaN(Number(input.lowStockThreshold))
      ? roundQty(Math.max(0, Number(input.lowStockThreshold)))
      : null;

  const existing = await stockRepo.findByItemInMonth(
    restaurantId,
    input.monthKey,
    itemName,
    cleanUnit
  );

  if (existing) {
    const existingDeliveries =
      existing.deliveries && existing.deliveries.length > 0
        ? existing.deliveries
        : [
            {
              quantity: existing.openingQuantity,
              receivedDate: existing.receivedDate,
              unitPrice: existing.unitPrice ?? null,
              totalCost:
                existing.unitPrice !== undefined && existing.unitPrice !== null
                  ? roundCurrency(existing.openingQuantity * existing.unitPrice)
                  : null,
            },
          ];

    const updatedDeliveries = [
      ...existingDeliveries,
      {
        quantity: cleanQty,
        receivedDate: input.receivedDate,
        unitPrice: cleanUnitPrice,
        totalCost: deliveryCost,
        createdAt: new Date().toISOString(),
      },
    ];

    // Compute weighted average unit price across priced deliveries
    let pricedQty = 0;
    let pricedCost = 0;
    for (const d of updatedDeliveries) {
      const q = Number(d.quantity);
      const rate = d.unitPrice ?? existing.unitPrice ?? null;
      const cost = d.totalCost ?? (rate !== null ? roundCurrency(q * rate) : null);
      if (cost !== null && q > 0) {
        pricedQty += q;
        pricedCost += cost;
      }
    }
    const mergedUnitPrice =
      pricedQty > 0 ? roundUnitPrice(pricedCost / pricedQty) : existing.unitPrice ?? null;

    const latestDate =
      input.receivedDate >= existing.receivedDate ? input.receivedDate : existing.receivedDate;

    const merged = await stockRepo.appendDeliveryToRow(restaurantId, existing._id, {
      newOpeningQuantity: roundQty(existing.openingQuantity + cleanQty),
      latestReceivedDate: latestDate,
      deliveries: updatedDeliveries,
      lowStockThreshold: cleanThreshold,
      category: input.category ? cleanCategory : undefined,
      unitPrice: mergedUnitPrice,
    });

    if (!merged) {
      throw new NotFoundError('Failed to update existing stock row');
    }
    return merged;
  }

  return stockRepo.createRow({
    restaurantId,
    monthKey: input.monthKey,
    itemName,
    category: cleanCategory,
    openingQuantity: cleanQty,
    unit: cleanUnit,
    unitPrice: cleanUnitPrice,
    receivedDate: input.receivedDate,
    deliveries: [
      {
        quantity: cleanQty,
        receivedDate: input.receivedDate,
        unitPrice: cleanUnitPrice,
        totalCost: deliveryCost,
        createdAt: new Date().toISOString(),
      },
    ],
    lowStockThreshold: cleanThreshold,
  });
}

export async function updateItemLowStockThreshold(
  restaurantId: string,
  monthKey: string,
  itemName: string,
  threshold: number | null,
  unit?: string
): Promise<void> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  validateMonthKey(monthKey);
  if (!itemName.trim()) throw new ValidationError('Item name is required');

  const cleanThreshold =
    threshold === null || threshold === undefined || Number.isNaN(Number(threshold))
      ? null
      : roundQty(Math.max(0, Number(threshold)));

  await stockRepo.updateItemThreshold(restaurantId, monthKey, itemName.trim(), cleanThreshold, unit);
}

export async function updateItemCategory(
  restaurantId: string,
  monthKey: string,
  itemName: string,
  category: StockCategory | string,
  unit?: string
): Promise<StockCategory> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  validateMonthKey(monthKey);
  if (!itemName.trim()) throw new ValidationError('Item name is required');

  const cleanCategory = normalizeStockCategory(category);
  await stockRepo.updateItemCategory(restaurantId, monthKey, itemName.trim(), cleanCategory, unit);
  return cleanCategory;
}

function normalizeAndApplyDayUpdate(
  existing: IStockSheetRow,
  day: number,
  rawValue: number | null,
  workingUsage: Record<string, number>
): number | null {
  const daysInMonth = getDaysInMonth(existing.monthKey);
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth) {
    throw new ValidationError(`Day must be between 1 and ${daysInMonth}`);
  }

  let normalizedValue: number | null = null;
  if (rawValue !== null && rawValue !== undefined) {
    const num = Number(rawValue);
    if (Number.isNaN(num) || num < 0) {
      throw new ValidationError('Usage must be 0 ("-") or a positive number');
    }
    normalizedValue = roundQty(num);
  }

  if (normalizedValue === null) {
    delete workingUsage[String(day)];
  } else {
    workingUsage[String(day)] = normalizedValue;
  }

  const { totalUsed } = calculateRowUsageAndBalance({
    openingQuantity: existing.openingQuantity,
    dailyUsage: workingUsage,
  });

  if (totalUsed > roundQty(existing.openingQuantity)) {
    const otherDaysUsed = roundQty(totalUsed - (normalizedValue ?? 0));
    const maxAllowed = roundQty(Math.max(0, existing.openingQuantity - otherDaysUsed));
    throw new ValidationError(
      `Usage exceeds remaining balance. Max allowed for day ${day} is ${maxAllowed}${existing.unit ? ` ${existing.unit}` : ''}.`
    );
  }

  return normalizedValue;
}

/**
 * Updates a single day cell usage value.
 * Enforces: valid day in month and total usage <= openingQuantity.
 */
export async function updateDayUsage(
  restaurantId: string,
  input: UpdateDayUsageInput
): Promise<IStockSheetRow> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  const existing = await stockRepo.findById(restaurantId, input.rowId);
  if (!existing) {
    throw new NotFoundError('Stock sheet row not found');
  }

  const simulatedUsage = { ...(existing.dailyUsage || {}) };
  const normalizedValue = normalizeAndApplyDayUpdate(
    existing,
    input.day,
    input.value,
    simulatedUsage
  );

  const updated = await stockRepo.updateDayUsage(
    restaurantId,
    input.rowId,
    input.day,
    normalizedValue
  );
  if (!updated) {
    throw new NotFoundError('Failed to update stock sheet row');
  }
  return updated;
}

/**
 * Applies a batch of debounced day cell updates in a single DB round-trip per operation.
 */
export async function batchUpdateDayUsage(
  restaurantId: string,
  inputs: UpdateDayUsageInput[]
): Promise<IStockSheetRow[]> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  if (!inputs || inputs.length === 0) return [];

  // Deduplicate last-write-wins per (rowId, day)
  const deduped = new Map<string, UpdateDayUsageInput>();
  for (const item of inputs) {
    deduped.set(`${item.rowId}:${item.day}`, item);
  }
  const uniqueInputs = Array.from(deduped.values());

  const rowIds = Array.from(new Set(uniqueInputs.map((i) => i.rowId)));
  const rows = await stockRepo.findByIds(restaurantId, rowIds);
  const rowMap = new Map(rows.map((r) => [r._id, r]));
  const workingUsageByRow = new Map<string, Record<string, number>>();

  const normalizedEntries: Array<{ rowId: string; day: number; value: number | null }> = [];

  for (const item of uniqueInputs) {
    const existing = rowMap.get(item.rowId);
    if (!existing) {
      throw new NotFoundError('Stock sheet row not found');
    }
    let workingUsage = workingUsageByRow.get(existing._id);
    if (!workingUsage) {
      workingUsage = { ...(existing.dailyUsage || {}) };
      workingUsageByRow.set(existing._id, workingUsage);
    }
    const normalizedValue = normalizeAndApplyDayUpdate(
      existing,
      item.day,
      item.value,
      workingUsage
    );
    normalizedEntries.push({
      rowId: existing._id,
      day: item.day,
      value: normalizedValue,
    });
  }

  return stockRepo.batchUpdateDayUsage(restaurantId, normalizedEntries);
}

export async function updateRowReceivedDate(
  restaurantId: string,
  rowId: string,
  receivedDate: string
): Promise<IStockSheetRow> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  if (!receivedDate || !/^\d{4}-\d{2}-\d{2}$/.test(receivedDate)) {
    throw new ValidationError('Valid receipt date is required');
  }
  const existing = await stockRepo.findById(restaurantId, rowId);
  if (!existing) {
    throw new NotFoundError('Stock sheet row not found');
  }

  const rowMonthEnd = `${existing.monthKey}-${String(getDaysInMonth(existing.monthKey)).padStart(2, '0')}`;
  if (receivedDate > rowMonthEnd) {
    throw new ValidationError('Receipt date cannot be after the selected month');
  }

  // Ensure no recorded usage exists on days before the new receipt date
  for (const [dayKey, val] of Object.entries(existing.dailyUsage || {})) {
    const dayNum = Number(dayKey);
    const cellDateStr = `${existing.monthKey}-${String(dayNum).padStart(2, '0')}`;
    if (val !== undefined && val !== null && cellDateStr < receivedDate) {
      throw new ValidationError(
        `Day ${dayNum} already has an entry. Clear entries before the new receipt date first.`
      );
    }
  }

  const updated = await stockRepo.updateReceivedDate(restaurantId, rowId, receivedDate);
  if (!updated) {
    throw new NotFoundError('Failed to update receipt date');
  }
  return updated;
}

export async function updateStockRowDetails(
  restaurantId: string,
  input: UpdateStockRowInput
): Promise<IStockSheetRow> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  const existing = await stockRepo.findById(restaurantId, input.rowId);
  if (!existing) {
    throw new NotFoundError('Stock sheet row not found');
  }

  const itemName = (input.itemName || '').trim();
  if (!itemName) {
    throw new ValidationError('Item name is required');
  }

  const cleanQty = roundQty(Number(input.openingQuantity));
  if (Number.isNaN(cleanQty) || cleanQty <= 0) {
    throw new ValidationError('Quantity must be greater than 0');
  }

  const { totalUsed } = calculateRowUsageAndBalance(existing);
  if (cleanQty < totalUsed) {
    throw new ValidationError(
      `Quantity cannot be less than already-used stock (${totalUsed}${existing.unit ? ` ${existing.unit}` : ''}).`
    );
  }

  if (!input.receivedDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.receivedDate)) {
    throw new ValidationError('Valid receipt date is required');
  }
  const rowMonthEnd = `${existing.monthKey}-${String(getDaysInMonth(existing.monthKey)).padStart(2, '0')}`;
  if (input.receivedDate > rowMonthEnd) {
    throw new ValidationError('Receipt date cannot be after the selected month');
  }

  const cleanUnit = (input.unit || '').trim();
  const cleanCategory = normalizeStockCategory(input.category);
  const cleanThreshold =
    input.lowStockThreshold !== undefined &&
    input.lowStockThreshold !== null &&
    !Number.isNaN(Number(input.lowStockThreshold))
      ? roundQty(Math.max(0, Number(input.lowStockThreshold)))
      : null;

  let nextUnitPrice =
    existing.unitPrice !== undefined && existing.unitPrice !== null ? Number(existing.unitPrice) : null;
  if (input.unitPrice !== undefined) {
    if (input.unitPrice === null) {
      nextUnitPrice = null;
    } else {
      const numPrice = Number(input.unitPrice);
      if (Number.isNaN(numPrice) || numPrice < 0) {
        throw new ValidationError('Price cannot be negative');
      }
      nextUnitPrice = roundUnitPrice(numPrice);
    }
  }

  // Keep Stock-In Log quantities & unit prices synchronized with openingQuantity
  const existingDeliveries =
    existing.deliveries && existing.deliveries.length > 0
      ? existing.deliveries.map((d) => ({ ...d }))
      : [
          {
            quantity: existing.openingQuantity,
            receivedDate: existing.receivedDate,
            unitPrice: existing.unitPrice ?? null,
            totalCost:
              existing.unitPrice !== undefined && existing.unitPrice !== null
                ? roundCurrency(existing.openingQuantity * existing.unitPrice)
                : null,
          },
        ];

  let nextDeliveries = existingDeliveries;
  if (existingDeliveries.length <= 1) {
    nextDeliveries = [
      {
        quantity: cleanQty,
        receivedDate: input.receivedDate,
        unitPrice: nextUnitPrice,
        totalCost: nextUnitPrice !== null ? roundCurrency(cleanQty * nextUnitPrice) : null,
      },
    ];
  } else {
    if (cleanQty !== roundQty(existing.openingQuantity)) {
      const delta = roundQty(cleanQty - existing.openingQuantity);
      const lastIdx = existingDeliveries.length - 1;
      const adjustedLastQty = roundQty(existingDeliveries[lastIdx].quantity + delta);
      if (adjustedLastQty > 0) {
        const lastRate = nextUnitPrice ?? existingDeliveries[lastIdx].unitPrice ?? null;
        nextDeliveries[lastIdx] = {
          ...existingDeliveries[lastIdx],
          quantity: adjustedLastQty,
          receivedDate: input.receivedDate,
          unitPrice: lastRate,
          totalCost: lastRate !== null ? roundCurrency(adjustedLastQty * lastRate) : null,
        };
      } else {
        nextDeliveries = [
          {
            quantity: cleanQty,
            receivedDate: input.receivedDate,
            unitPrice: nextUnitPrice,
            totalCost: nextUnitPrice !== null ? roundCurrency(cleanQty * nextUnitPrice) : null,
          },
        ];
      }
    } else if (input.unitPrice !== undefined) {
      nextDeliveries = existingDeliveries.map((d) => ({
        ...d,
        unitPrice: nextUnitPrice,
        totalCost: nextUnitPrice !== null ? roundCurrency(d.quantity * nextUnitPrice) : null,
      }));
    }
  }

  const updated = await stockRepo.updateRowDetails(restaurantId, input.rowId, {
    itemName,
    category: cleanCategory,
    openingQuantity: cleanQty,
    unit: cleanUnit,
    unitPrice: nextUnitPrice,
    receivedDate: input.receivedDate,
    deliveries: nextDeliveries,
    lowStockThreshold: cleanThreshold,
  });
  if (!updated) {
    throw new NotFoundError('Failed to update stock sheet row');
  }
  return updated;
}

export async function deleteStockRow(restaurantId: string, rowId: string): Promise<boolean> {
  if (!restaurantId) throw new ValidationError('Restaurant ID is required');
  const deleted = await stockRepo.deleteRow(restaurantId, rowId);
  if (!deleted) {
    throw new NotFoundError('Stock sheet row not found');
  }
  return true;
}
