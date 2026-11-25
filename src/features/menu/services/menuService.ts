import * as menuRepo from '../repositories/menuRepository';
import { ValidationError, NotFoundError } from '@/shared/errors';
import { IMenuItem } from '../types';

/**
 * Retrieves all menu items registered under a specific restaurant.
 * Throws a ValidationError if the restaurantId argument is missing.
 * 
 * @param restaurantId The unique identifier slug of the restaurant tenant.
 * @returns A list of normalized IMenuItem objects.
 */
export async function getMenuItems(restaurantId: string): Promise<IMenuItem[]> {
  if (!restaurantId) {
    throw new ValidationError('Restaurant ID is required');
  }
  return menuRepo.findAll(restaurantId);
}

/**
 * Retrieves a single menu item by its database ID.
 * Throws ValidationError if ID is missing or NotFoundError if no item matches.
 * 
 * @param id The database ID string.
 * @returns The matching, normalized IMenuItem record.
 */
export async function getMenuItemById(restaurantId: string, id: string): Promise<IMenuItem> {
  if (!restaurantId) {
    throw new ValidationError('Restaurant ID is required');
  }
  if (!id) {
    throw new ValidationError('Item ID is required');
  }
  const item = await menuRepo.findById(restaurantId, id);
  if (!item) {
    throw new NotFoundError('Menu item not found');
  }
  return item;
}

/**
 * Creates a new menu item inside the specified restaurant tenant.
 * Validates that category, name, and pricing are correctly defined.
 * 
 * @param restaurantId The identifier of the restaurant tenant.
 * @param data The configuration properties of the new menu item.
 * @returns The newly created and normalized menu item object.
 */
export async function createMenuItem(restaurantId: string, data: Partial<IMenuItem> & { category: string; name: string; price: number }) {
  if (!restaurantId) {
    throw new ValidationError('Restaurant ID is required');
  }
  if (!data.category || !data.name || data.price === undefined) {
    throw new ValidationError('Category, name, and price are required');
  }
  return menuRepo.create({
    ...data,
    restaurantId,
  });
}

/**
 * Bulk creates multiple menu items inside the specified restaurant tenant.
 * Validates that all items contain valid category, name, and price fields.
 * 
 * @param restaurantId The identifier of the restaurant tenant.
 * @param items Array of menu item objects to create.
 * @returns Array of newly created menu item objects.
 */
export async function bulkCreateMenuItems(
  restaurantId: string,
  items: Array<{ name: string; description?: string; price: number; category: string; image?: string }>
): Promise<IMenuItem[]> {
  if (!restaurantId) {
    throw new ValidationError('Restaurant ID is required');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError('At least one item is required for bulk creation');
  }

  const sanitized = items.map((item) => {
    if (!item.name || !item.category || item.price === undefined || isNaN(Number(item.price))) {
      throw new ValidationError(`Invalid item payload for "${item.name || 'unnamed'}"`);
    }
    return {
      name: item.name.trim(),
      description: item.description?.trim() || '',
      price: Number(item.price),
      category: item.category.trim(),
      image: item.image || '',
      available: true,
      active: true,
    } as Omit<IMenuItem, '_id'>;
  });

  return menuRepo.bulkCreate(restaurantId, sanitized);
}

/**
 * Updates menu item configurations after validating ownership scopes.
 * 
 * @param id The database ID string of the target menu item.
 * @param restaurantId The active restaurant slug of the administrator.
 * @param data The updated menu item properties.
 * @returns The updated, normalized menu item object.
 */
export async function updateMenuItem(id: string, restaurantId: string, data: Partial<IMenuItem>) {
  if (!id) {
    throw new ValidationError('Item ID is required');
  }
  const item = await menuRepo.findById(restaurantId, id);
  if (!item || item.restaurantId !== restaurantId) {
    throw new NotFoundError('Unauthorized or item not found');
  }
  return menuRepo.update(restaurantId, id, data);
}

/**
 * Toggles the instant availability status of a menu item.
 * 
 * @param id The database ID string of the target menu item.
 * @param restaurantId The active restaurant slug of the administrator.
 * @param available The target availability state to set.
 * @returns The updated, normalized menu item object.
 */
export async function toggleMenuItemAvailability(id: string, restaurantId: string, available: boolean) {
  if (!id) {
    throw new ValidationError('Item ID is required');
  }
  const item = await menuRepo.findById(restaurantId, id);
  if (!item || item.restaurantId !== restaurantId) {
    throw new NotFoundError('Unauthorized or item not found');
  }
  return menuRepo.update(restaurantId, id, { available });
}

/**
 * Toggles whether a menu item is pinned as a POS counter favorite.
 *
 * @param id The database ID string of the target menu item.
 * @param restaurantId The active restaurant slug of the administrator.
 * @param isFavorite Target favorite status.
 * @returns The updated, normalized menu item object.
 */
export async function toggleMenuItemFavorite(id: string, restaurantId: string, isFavorite: boolean) {
  if (!id) {
    throw new ValidationError('Item ID is required');
  }
  const item = await menuRepo.findById(restaurantId, id);
  if (!item || item.restaurantId !== restaurantId) {
    throw new NotFoundError('Unauthorized or item not found');
  }
  return menuRepo.update(restaurantId, id, { isFavorite: Boolean(isFavorite) });
}

/**
 * Deletes a menu item after checking security and tenant ownership.
 * 
 * @param id The target menu item ID string.
 * @param restaurantId Scope parameter enforcing multi-tenant isolation.
 * @returns Resolves to true if deleted successfully.
 */
export async function deleteMenuItem(id: string, restaurantId: string) {
  if (!id) {
    throw new ValidationError('Item ID is required');
  }
  const item = await menuRepo.findById(restaurantId, id);
  if (!item || item.restaurantId !== restaurantId) {
    throw new NotFoundError('Unauthorized or item not found');
  }
  return menuRepo.deleteItem(restaurantId, id);
}

/**
 * Adjusts all menu item prices for a restaurant by a specified amount (e.g. +1 or -1).
 * 
 * @param restaurantId The restaurant slug ID.
 * @param amount The numeric adjustment amount (+1 or -1).
 * @returns The count of updated menu items.
 */
export async function adjustAllPrices(restaurantId: string, amount: number): Promise<number> {
  if (!restaurantId) {
    throw new ValidationError('Restaurant ID is required');
  }
  return menuRepo.adjustAllPrices(restaurantId, amount);
}

export async function increaseAllPrices(restaurantId: string, amount: number = 1): Promise<number> {
  return adjustAllPrices(restaurantId, amount);
}
