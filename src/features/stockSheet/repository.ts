import dbConnect from '@/lib/mongodb';
import StockSheetRow from './model';
import { IStockSheetRow, StockCategory, StockDeliveryLogEntry } from './types';
import { normalizeStockCategory } from './helpers';
import { sanitizeTenantId } from '@/lib/tenant';

export function normalizeStockSheetRow(doc: any): IStockSheetRow {
  const plain = doc.toObject ? doc.toObject() : doc;
  let dailyUsageObj: Record<string, number> = {};

  if (plain.dailyUsage instanceof Map) {
    dailyUsageObj = Object.fromEntries(plain.dailyUsage.entries());
  } else if (plain.dailyUsage && typeof plain.dailyUsage === 'object') {
    dailyUsageObj = { ...plain.dailyUsage };
  }

  const openingQuantity = Number(plain.openingQuantity);
  const rowUnitPrice =
    plain.unitPrice !== undefined && plain.unitPrice !== null ? Number(plain.unitPrice) : null;
  const deliveries: StockDeliveryLogEntry[] =
    Array.isArray(plain.deliveries) && plain.deliveries.length > 0
      ? plain.deliveries.map((d: any) => ({
          quantity: Number(d.quantity),
          receivedDate: d.receivedDate,
          unitPrice:
            d.unitPrice !== undefined && d.unitPrice !== null ? Number(d.unitPrice) : null,
          totalCost:
            d.totalCost !== undefined && d.totalCost !== null ? Number(d.totalCost) : null,
          createdAt: d.createdAt ? new Date(d.createdAt).toISOString() : undefined,
        }))
      : [
          {
            quantity: openingQuantity,
            receivedDate: plain.receivedDate,
            unitPrice: rowUnitPrice,
            totalCost: rowUnitPrice !== null ? Math.round(openingQuantity * rowUnitPrice * 100) / 100 : null,
          },
        ];

  return {
    _id: plain._id.toString(),
    restaurantId: plain.restaurantId,
    monthKey: plain.monthKey,
    itemName: plain.itemName,
    category: normalizeStockCategory(plain.category),
    openingQuantity,
    unit: plain.unit || '',
    unitPrice: rowUnitPrice,
    receivedDate: plain.receivedDate,
    deliveries,
    dailyUsage: dailyUsageObj,
    lowStockThreshold:
      plain.lowStockThreshold !== undefined && plain.lowStockThreshold !== null
        ? Number(plain.lowStockThreshold)
        : null,
    carriedFromRowId: plain.carriedFromRowId || null,
    sortOrder: plain.sortOrder ?? 0,
    createdAt: plain.createdAt ? new Date(plain.createdAt).toISOString() : undefined,
    updatedAt: plain.updatedAt ? new Date(plain.updatedAt).toISOString() : undefined,
  };
}

export async function findByMonth(restaurantId: string, monthKey: string): Promise<IStockSheetRow[]> {
  await dbConnect();
  const docs = await StockSheetRow.find({
    restaurantId: sanitizeTenantId(restaurantId),
    monthKey,
  })
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  return docs.map(normalizeStockSheetRow);
}

export async function countByMonth(restaurantId: string, monthKey: string): Promise<number> {
  await dbConnect();
  return StockSheetRow.countDocuments({
    restaurantId: sanitizeTenantId(restaurantId),
    monthKey,
  });
}

export async function findById(restaurantId: string, rowId: string): Promise<IStockSheetRow | null> {
  await dbConnect();
  if (!rowId || !/^[0-9a-fA-F]{24}$/.test(rowId)) return null;
  const doc = await StockSheetRow.findOne({
    _id: rowId,
    restaurantId: sanitizeTenantId(restaurantId),
  }).lean();
  return doc ? normalizeStockSheetRow(doc) : null;
}

export async function findByIds(restaurantId: string, rowIds: string[]): Promise<IStockSheetRow[]> {
  await dbConnect();
  const validIds = Array.from(new Set(rowIds.filter((id) => Boolean(id) && /^[0-9a-fA-F]{24}$/.test(id))));
  if (validIds.length === 0) return [];
  const docs = await StockSheetRow.find({
    _id: { $in: validIds },
    restaurantId: sanitizeTenantId(restaurantId),
  }).lean();
  return docs.map(normalizeStockSheetRow);
}

export async function findByItemInMonth(
  restaurantId: string,
  monthKey: string,
  itemName: string,
  unit: string
): Promise<IStockSheetRow | null> {
  await dbConnect();
  const escapedName = itemName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedUnit = (unit || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const doc = await StockSheetRow.findOne({
    restaurantId: sanitizeTenantId(restaurantId),
    monthKey,
    itemName: { $regex: `^${escapedName}$`, $options: 'i' },
    unit: { $regex: `^${escapedUnit}$`, $options: 'i' },
  })
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  return doc ? normalizeStockSheetRow(doc) : null;
}

export async function createRow(data: {
  restaurantId: string;
  monthKey: string;
  itemName: string;
  category?: StockCategory;
  openingQuantity: number;
  unit: string;
  unitPrice?: number | null;
  receivedDate: string;
  deliveries?: StockDeliveryLogEntry[];
  dailyUsage?: Record<string, number>;
  lowStockThreshold?: number | null;
  carriedFromRowId?: string | null;
  sortOrder?: number;
}): Promise<IStockSheetRow> {
  await dbConnect();
  const cleanRestId = sanitizeTenantId(data.restaurantId);
  const nextOrder =
    data.sortOrder !== undefined
      ? data.sortOrder
      : await StockSheetRow.countDocuments({ restaurantId: cleanRestId, monthKey: data.monthKey });

  const qty = Number(data.openingQuantity);
  const unitPrice =
    data.unitPrice !== undefined && data.unitPrice !== null ? Number(data.unitPrice) : null;
  const doc = await StockSheetRow.create({
    restaurantId: cleanRestId,
    monthKey: data.monthKey,
    itemName: data.itemName.trim(),
    category: normalizeStockCategory(data.category),
    openingQuantity: qty,
    unit: (data.unit || '').trim(),
    unitPrice,
    receivedDate: data.receivedDate,
    deliveries:
      data.deliveries && data.deliveries.length > 0
        ? data.deliveries.map((d) => ({
            quantity: Number(d.quantity),
            receivedDate: d.receivedDate,
            unitPrice: d.unitPrice ?? null,
            totalCost: d.totalCost ?? null,
            createdAt: d.createdAt ? new Date(d.createdAt) : new Date(),
          }))
        : [
            {
              quantity: qty,
              receivedDate: data.receivedDate,
              unitPrice,
              totalCost: unitPrice !== null ? Math.round(qty * unitPrice * 100) / 100 : null,
            },
          ],
    dailyUsage: data.dailyUsage || {},
    lowStockThreshold: data.lowStockThreshold ?? null,
    carriedFromRowId: data.carriedFromRowId || null,
    sortOrder: nextOrder,
  });
  return normalizeStockSheetRow(doc);
}

export async function appendDeliveryToRow(
  restaurantId: string,
  rowId: string,
  payload: {
    newOpeningQuantity: number;
    latestReceivedDate: string;
    deliveries: StockDeliveryLogEntry[];
    lowStockThreshold?: number | null;
    category?: StockCategory;
    unitPrice?: number | null;
  }
): Promise<IStockSheetRow | null> {
  await dbConnect();
  if (!rowId || !/^[0-9a-fA-F]{24}$/.test(rowId)) return null;
  const updateFields: Record<string, any> = {
    openingQuantity: payload.newOpeningQuantity,
    receivedDate: payload.latestReceivedDate,
    deliveries: payload.deliveries,
  };
  if (payload.lowStockThreshold !== undefined && payload.lowStockThreshold !== null) {
    updateFields.lowStockThreshold = payload.lowStockThreshold;
  }
  if (payload.category && payload.category !== 'Other') {
    updateFields.category = payload.category;
  }
  if (payload.unitPrice !== undefined) {
    updateFields.unitPrice = payload.unitPrice;
  }
  const doc = await StockSheetRow.findOneAndUpdate(
    { _id: rowId, restaurantId: sanitizeTenantId(restaurantId) },
    { $set: updateFields },
    { returnDocument: 'after' }
  ).lean();
  return doc ? normalizeStockSheetRow(doc) : null;
}

export async function insertManyRows(
  rows: Array<{
    restaurantId: string;
    monthKey: string;
    itemName: string;
    category?: StockCategory;
    openingQuantity: number;
    unit: string;
    unitPrice?: number | null;
    receivedDate: string;
    deliveries?: StockDeliveryLogEntry[];
    dailyUsage: Record<string, number>;
    lowStockThreshold?: number | null;
    carriedFromRowId?: string | null;
    sortOrder: number;
  }>
): Promise<IStockSheetRow[]> {
  if (rows.length === 0) return [];
  await dbConnect();
  const docs = await StockSheetRow.insertMany(
    rows.map((r) => ({
      ...r,
      restaurantId: sanitizeTenantId(r.restaurantId),
    }))
  );
  return docs.map(normalizeStockSheetRow);
}

export async function updateDayUsage(
  restaurantId: string,
  rowId: string,
  day: number,
  value: number | null
): Promise<IStockSheetRow | null> {
  await dbConnect();
  if (!rowId || !/^[0-9a-fA-F]{24}$/.test(rowId)) return null;
  const cleanRestId = sanitizeTenantId(restaurantId);
  const fieldKey = `dailyUsage.${day}`;

  const updateOp =
    value === null
      ? { $unset: { [fieldKey]: '' } }
      : { $set: { [fieldKey]: value } };

  const doc = await StockSheetRow.findOneAndUpdate(
    { _id: rowId, restaurantId: cleanRestId },
    updateOp,
    { returnDocument: 'after' }
  ).lean();

  return doc ? normalizeStockSheetRow(doc) : null;
}

export async function batchUpdateDayUsage(
  restaurantId: string,
  entries: Array<{ rowId: string; day: number; value: number | null }>
): Promise<IStockSheetRow[]> {
  await dbConnect();
  const cleanRestId = sanitizeTenantId(restaurantId);
  const byRow = new Map<
    string,
    { setFields: Record<string, number>; unsetFields: Record<string, string> }
  >();

  for (const entry of entries) {
    if (!entry.rowId || !/^[0-9a-fA-F]{24}$/.test(entry.rowId)) continue;
    let group = byRow.get(entry.rowId);
    if (!group) {
      group = { setFields: {}, unsetFields: {} };
      byRow.set(entry.rowId, group);
    }
    const fieldKey = `dailyUsage.${entry.day}`;
    if (entry.value === null) {
      delete group.setFields[fieldKey];
      group.unsetFields[fieldKey] = '';
    } else {
      delete group.unsetFields[fieldKey];
      group.setFields[fieldKey] = entry.value;
    }
  }

  if (byRow.size === 0) return [];

  const ops = Array.from(byRow.entries()).map(([rowId, { setFields, unsetFields }]) => {
    const update: Record<string, Record<string, unknown>> = {};
    if (Object.keys(setFields).length > 0) update.$set = setFields;
    if (Object.keys(unsetFields).length > 0) update.$unset = unsetFields;
    return {
      updateOne: {
        filter: { _id: rowId, restaurantId: cleanRestId },
        update,
      },
    };
  });

  await StockSheetRow.bulkWrite(ops, { ordered: false });
  return findByIds(cleanRestId, Array.from(byRow.keys()));
}

function buildItemMonthQuery(
  restaurantId: string,
  monthKey: string,
  itemName: string,
  unit?: string
): Record<string, unknown> {
  const escaped = itemName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const query: Record<string, unknown> = {
    restaurantId: sanitizeTenantId(restaurantId),
    monthKey,
    itemName: { $regex: `^${escaped}$`, $options: 'i' },
  };
  if (unit !== undefined) {
    const escapedUnit = unit.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.unit = { $regex: `^${escapedUnit}$`, $options: 'i' };
  }
  return query;
}

export async function updateItemThreshold(
  restaurantId: string,
  monthKey: string,
  itemName: string,
  threshold: number | null,
  unit?: string
): Promise<void> {
  await dbConnect();
  await StockSheetRow.updateMany(buildItemMonthQuery(restaurantId, monthKey, itemName, unit), {
    $set: { lowStockThreshold: threshold },
  });
}

export async function updateItemCategory(
  restaurantId: string,
  monthKey: string,
  itemName: string,
  category: StockCategory,
  unit?: string
): Promise<void> {
  await dbConnect();
  await StockSheetRow.updateMany(buildItemMonthQuery(restaurantId, monthKey, itemName, unit), {
    $set: { category: normalizeStockCategory(category) },
  });
}

export async function updateReceivedDate(
  restaurantId: string,
  rowId: string,
  receivedDate: string
): Promise<IStockSheetRow | null> {
  await dbConnect();
  if (!rowId || !/^[0-9a-fA-F]{24}$/.test(rowId)) return null;
  const doc = await StockSheetRow.findOneAndUpdate(
    { _id: rowId, restaurantId: sanitizeTenantId(restaurantId) },
    { $set: { receivedDate } },
    { returnDocument: 'after' }
  ).lean();
  return doc ? normalizeStockSheetRow(doc) : null;
}

export async function updateRowDetails(
  restaurantId: string,
  rowId: string,
  payload: {
    itemName: string;
    category: StockCategory;
    openingQuantity: number;
    unit: string;
    unitPrice?: number | null;
    receivedDate: string;
    deliveries: StockDeliveryLogEntry[];
    lowStockThreshold: number | null;
  }
): Promise<IStockSheetRow | null> {
  await dbConnect();
  if (!rowId || !/^[0-9a-fA-F]{24}$/.test(rowId)) return null;
  const updateDoc: Record<string, unknown> = {
    itemName: payload.itemName.trim(),
    category: normalizeStockCategory(payload.category),
    openingQuantity: payload.openingQuantity,
    unit: (payload.unit || '').trim(),
    receivedDate: payload.receivedDate,
    deliveries: payload.deliveries,
    lowStockThreshold: payload.lowStockThreshold,
  };
  if (payload.unitPrice !== undefined) {
    updateDoc.unitPrice = payload.unitPrice;
  }
  const doc = await StockSheetRow.findOneAndUpdate(
    { _id: rowId, restaurantId: sanitizeTenantId(restaurantId) },
    { $set: updateDoc },
    { returnDocument: 'after' }
  ).lean();
  return doc ? normalizeStockSheetRow(doc) : null;
}

export async function deleteRow(restaurantId: string, rowId: string): Promise<boolean> {
  await dbConnect();
  if (!rowId || !/^[0-9a-fA-F]{24}$/.test(rowId)) return false;
  const res = await StockSheetRow.findOneAndDelete({
    _id: rowId,
    restaurantId: sanitizeTenantId(restaurantId),
  });
  return !!res;
}
