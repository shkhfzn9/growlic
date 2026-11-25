import { describe, it, expect } from 'vitest';
import {
  filterAndPinPosMenuItems,
  getFavoritePosMenuItems,
  PosMenuItemLike,
} from './posMenuFavorites';

const sampleItems: PosMenuItemLike[] = [
  { _id: '1', name: 'Steam Momos', category: 'Momos', price: 120, isFavorite: false },
  { _id: '2', name: 'Chilli Garlic Noodles', category: 'Noodles', price: 160, isFavorite: true },
  { _id: '3', name: 'Fried Momos', category: 'Momos', price: 140, isFavorite: true },
  { _id: '4', name: 'Veg Fried Rice', category: 'Rice', price: 150, isFavorite: false },
];

describe('posMenuFavorites', () => {
  it('pins favorite items to the top in all-items view', () => {
    const result = filterAndPinPosMenuItems(sampleItems, '', 'all');
    expect(result.map((i) => i._id)).toEqual(['2', '3', '1', '4']);
  });

  it('pins favorite items to the top within a specific category', () => {
    const result = filterAndPinPosMenuItems(sampleItems, '', 'Momos');
    expect(result.map((i) => i._id)).toEqual(['3', '1']);
  });

  it('filters to only favorite items when favorites category is selected', () => {
    const result = filterAndPinPosMenuItems(sampleItems, '', 'favorites');
    expect(result.map((i) => i._id)).toEqual(['2', '3']);
  });

  it('filters favorite items by search query across name and category', () => {
    expect(getFavoritePosMenuItems(sampleItems, 'momos').map((i) => i._id)).toEqual(['3']);
    expect(getFavoritePosMenuItems(sampleItems, 'garlic').map((i) => i._id)).toEqual(['2']);
    expect(getFavoritePosMenuItems(sampleItems, 'rice')).toEqual([]);
  });
});
