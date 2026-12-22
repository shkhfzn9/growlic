'use server';

import { cookies } from 'next/headers';
import { verifyToken } from '@/lib/auth';
import * as stockSheetService from '@/features/stockSheet';
import type {
  AddDeliveryRowInput,
  StockCategory,
  UpdateDayUsageInput,
  UpdateStockRowInput,
} from '@/features/stockSheet';
import { validateSession, getAdminByRestaurantId, hasPermission } from '@/features/auth';

async function checkAdminAuth() {
  const cookieStore = await cookies();
  const token = cookieStore.get('admin_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: No token provided');
  }

  const decoded = verifyToken(token);
  if (!decoded) {
    throw new Error('Unauthorized: Invalid token');
  }

  const [isValid, admin] = await Promise.all([
    validateSession(decoded.restaurantId, token),
    getAdminByRestaurantId(decoded.restaurantId),
  ]);

  if (!isValid || !admin) {
    throw new Error('Unauthorized: Session expired or account not found');
  }

  return {
    ...decoded,
    token,
    userId: admin._id,
    role: admin.role || decoded.role,
  };
}

export async function getStockSheetAction(monthKey: string) {
  try {
    const admin = await checkAdminAuth();
    const data = await stockSheetService.getMonthSheet(admin.restaurantId, monthKey);
    return JSON.parse(JSON.stringify(data));
  } catch (error) {
    console.error('Error in getStockSheetAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to load stock sheet';
    throw new Error(message);
  }
}

export async function addStockDeliveryAction(input: AddDeliveryRowInput) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to add stock deliveries');
    }
    const created = await stockSheetService.addDeliveryRow(admin.restaurantId, input);
    return JSON.parse(JSON.stringify(created));
  } catch (error) {
    console.error('Error in addStockDeliveryAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to add delivery row';
    throw new Error(message);
  }
}

export async function updateStockDayUsageAction(input: UpdateDayUsageInput) {
  try {
    const admin = await checkAdminAuth();
    if (
      !hasPermission(admin.role, 'edit_menu') &&
      !hasPermission(admin.role, 'manage_orders') &&
      !hasPermission(admin.role, 'update_order_status')
    ) {
      throw new Error('Forbidden: Insufficient permissions to update stock usage');
    }
    const updated = await stockSheetService.updateDayUsage(admin.restaurantId, input);
    return JSON.parse(JSON.stringify(updated));
  } catch (error) {
    console.error('Error in updateStockDayUsageAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to update day usage';
    throw new Error(message);
  }
}

export async function batchUpdateStockDayUsageAction(inputs: UpdateDayUsageInput[]) {
  try {
    if (!inputs || inputs.length === 0) return [];
    const admin = await checkAdminAuth();
    if (
      !hasPermission(admin.role, 'edit_menu') &&
      !hasPermission(admin.role, 'manage_orders') &&
      !hasPermission(admin.role, 'update_order_status')
    ) {
      throw new Error('Forbidden: Insufficient permissions to update stock usage');
    }
    const updatedRows = await stockSheetService.batchUpdateDayUsage(admin.restaurantId, inputs);
    return JSON.parse(JSON.stringify(updatedRows));
  } catch (error) {
    console.error('Error in batchUpdateStockDayUsageAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to save stock sheet changes';
    throw new Error(message);
  }
}

export async function updateStockRowDateAction(rowId: string, receivedDate: string) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to update receipt date');
    }
    const updated = await stockSheetService.updateRowReceivedDate(
      admin.restaurantId,
      rowId,
      receivedDate
    );
    return JSON.parse(JSON.stringify(updated));
  } catch (error) {
    console.error('Error in updateStockRowDateAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to update receipt date';
    throw new Error(message);
  }
}

export async function deleteStockRowAction(rowId: string) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to delete stock row');
    }
    await stockSheetService.deleteStockRow(admin.restaurantId, rowId);
    return { success: true };
  } catch (error) {
    console.error('Error in deleteStockRowAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to delete stock row';
    throw new Error(message);
  }
}

export async function syncCarryOverAction(monthKey: string) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to carry over stock');
    }
    const rows = await stockSheetService.syncCarryOverFromPreviousMonth(admin.restaurantId, monthKey);
    return JSON.parse(JSON.stringify(rows));
  } catch (error) {
    console.error('Error in syncCarryOverAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to carry over previous month stock';
    throw new Error(message);
  }
}

export async function updateStockItemThresholdAction(
  monthKey: string,
  itemName: string,
  threshold: number | null,
  unit?: string
) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to update stock alert threshold');
    }
    await stockSheetService.updateItemLowStockThreshold(
      admin.restaurantId,
      monthKey,
      itemName,
      threshold,
      unit
    );
    return { success: true };
  } catch (error) {
    console.error('Error in updateStockItemThresholdAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to update threshold';
    throw new Error(message);
  }
}

export async function updateStockItemCategoryAction(
  monthKey: string,
  itemName: string,
  category: StockCategory | string,
  unit?: string
) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to update stock category');
    }
    const cleanCategory = await stockSheetService.updateItemCategory(
      admin.restaurantId,
      monthKey,
      itemName,
      category,
      unit
    );
    return { success: true, category: cleanCategory };
  } catch (error) {
    console.error('Error in updateStockItemCategoryAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to update category';
    throw new Error(message);
  }
}

export async function updateStockRowAction(input: UpdateStockRowInput) {
  try {
    const admin = await checkAdminAuth();
    if (!hasPermission(admin.role, 'edit_menu') && !hasPermission(admin.role, 'manage_orders')) {
      throw new Error('Forbidden: Insufficient permissions to edit stock row');
    }
    const updated = await stockSheetService.updateStockRowDetails(admin.restaurantId, input);
    return JSON.parse(JSON.stringify(updated));
  } catch (error) {
    console.error('Error in updateStockRowAction:', error);
    const message = error instanceof Error ? error.message : 'Failed to update stock row';
    throw new Error(message);
  }
}
