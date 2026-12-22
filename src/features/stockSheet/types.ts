export const BUILTIN_STOCK_CATEGORIES = [
  'Veg',
  'Meat',
  'Chicken',
  'Sauces',
  'Packaging',
  'Spices',
] as const;

export const STOCK_CATEGORIES = [
  ...BUILTIN_STOCK_CATEGORIES,
  'Other',
] as const;

export type StockCategory = string;

export interface StockDeliveryLogEntry {
  quantity: number;
  receivedDate: string; // YYYY-MM-DD
  createdAt?: string;
}

export interface IStockSheetRow {
  _id: string;
  restaurantId: string;
  monthKey: string; // YYYY-MM
  itemName: string;
  category?: StockCategory;
  openingQuantity: number;
  unit: string;
  receivedDate: string; // YYYY-MM-DD (latest or initial delivery receipt date)
  deliveries?: StockDeliveryLogEntry[];
  dailyUsage: Record<string, number>; // key: day number string "1".."31", value: >= 0 (0 renders as "-")
  lowStockThreshold?: number | null;
  carriedFromRowId?: string | null;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface StockBatchBreakdown {
  rowId: string;
  receivedDate: string;
  formattedDate: string;
  openingQuantity: number;
  totalUsed: number;
  balance: number;
}

export interface ItemStockHealthSummary {
  key: string;
  itemName: string;
  category: StockCategory;
  unit: string;
  totalReceived: number;
  totalUsed: number;
  totalBalance: number;
  avgDailyUsage: number;
  estimatedDaysLeft: number | null;
  estimatedRefillDate: string | null;
  lowStockThreshold: number | null;
  status: 'out' | 'low' | 'healthy';
  batches: StockBatchBreakdown[];
  deliveryLog: Array<{
    key: string;
    receivedDate: string;
    formattedDate: string;
    quantity: number;
  }>;
}

export interface AddDeliveryRowInput {
  monthKey: string;
  itemName: string;
  category?: StockCategory;
  openingQuantity: number;
  unit: string;
  receivedDate: string; // YYYY-MM-DD
  lowStockThreshold?: number | null;
}

export interface StockSheetMonthData {
  monthKey: string; // YYYY-MM
  daysInMonth: number;
  rows: IStockSheetRow[];
  hasPreviousMonthRows: boolean;
}

export interface UpdateDayUsageInput {
  rowId: string;
  day: number;
  /** null clears the cell back to blank; 0 renders as "-"; positive numbers record usage */
  value: number | null;
}

export interface UpdateStockRowInput {
  rowId: string;
  itemName: string;
  category: StockCategory;
  openingQuantity: number;
  unit: string;
  receivedDate: string; // YYYY-MM-DD
  lowStockThreshold?: number | null;
}
