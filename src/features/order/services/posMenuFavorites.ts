export interface PosMenuItemLike {
  _id: string;
  name: string;
  category: string;
  price: number;
  image?: string;
  available?: boolean;
  isFavorite?: boolean;
}

/**
 * Filters POS menu items by search query and category ('all', 'favorites', or a category name),
 * pinning favorited items first while preserving relative order otherwise.
 */
export function filterAndPinPosMenuItems<T extends PosMenuItemLike>(
  items: T[],
  searchQuery: string,
  selectedCategory: string
): T[] {
  const query = searchQuery.trim().toLowerCase();
  const normalizedCategory = selectedCategory.toLowerCase();

  const filtered = items.filter((item) => {
    const matchesSearch =
      !query ||
      item.name.toLowerCase().includes(query) ||
      item.category.toLowerCase().includes(query);

    if (!matchesSearch) return false;

    if (normalizedCategory === 'all') return true;
    if (normalizedCategory === 'favorites') return Boolean(item.isFavorite);
    return item.category.toLowerCase() === normalizedCategory;
  });

  // Pin favorites to the top within the filtered list
  return [...filtered].sort((a, b) => Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite)));
}

/**
 * Returns favorited POS menu items matching the current search query.
 */
export function getFavoritePosMenuItems<T extends PosMenuItemLike>(
  items: T[],
  searchQuery: string = ''
): T[] {
  return filterAndPinPosMenuItems(items, searchQuery, 'favorites');
}
