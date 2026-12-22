import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IStockDeliveryLogEntry {
  quantity: number;
  receivedDate: string;
  unitPrice?: number | null;
  totalCost?: number | null;
  createdAt?: Date;
}

export interface IStockSheetRowDocument extends Document {
  restaurantId: string;
  monthKey: string;
  itemName: string;
  category: string;
  openingQuantity: number;
  unit: string;
  unitPrice?: number | null;
  receivedDate: string;
  deliveries: IStockDeliveryLogEntry[];
  dailyUsage: Map<string, number>;
  lowStockThreshold?: number | null;
  carriedFromRowId?: string | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

const StockDeliveryLogSchema = new Schema<IStockDeliveryLogEntry>(
  {
    quantity: { type: Number, required: true, min: 0 },
    receivedDate: { type: String, required: true },
    unitPrice: { type: Number, default: null },
    totalCost: { type: Number, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const StockSheetRowSchema: Schema = new Schema<IStockSheetRowDocument>(
  {
    restaurantId: { type: String, required: true, index: true },
    monthKey: { type: String, required: true, index: true },
    itemName: { type: String, required: true },
    category: { type: String, default: 'Other' },
    openingQuantity: { type: Number, required: true, min: 0 },
    unit: { type: String, default: '' },
    unitPrice: { type: Number, default: null },
    receivedDate: { type: String, required: true },
    deliveries: { type: [StockDeliveryLogSchema], default: [] },
    dailyUsage: {
      type: Map,
      of: Number,
      default: {},
    },
    lowStockThreshold: { type: Number, default: null },
    carriedFromRowId: { type: String, default: null },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

StockSheetRowSchema.index({ restaurantId: 1, monthKey: 1, sortOrder: 1, createdAt: 1 });
StockSheetRowSchema.index({ restaurantId: 1, monthKey: 1, carriedFromRowId: 1 });

const existingModel = mongoose.models.StockSheetRow as Model<IStockSheetRowDocument> | undefined;
if (
  existingModel &&
  (!existingModel.schema.path('lowStockThreshold') ||
    !existingModel.schema.path('deliveries') ||
    !existingModel.schema.path('category') ||
    !existingModel.schema.path('unitPrice'))
) {
  delete mongoose.models.StockSheetRow;
}

export const StockSheetRow: Model<IStockSheetRowDocument> =
  mongoose.models.StockSheetRow ||
  mongoose.model<IStockSheetRowDocument>('StockSheetRow', StockSheetRowSchema);

export default StockSheetRow;
