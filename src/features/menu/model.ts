import mongoose, { Schema, Document, Model } from 'mongoose';

// 1. Menu Item Schema
export interface IMenu extends Document {
  restaurantId: string;
  category: string;
  name: string;
  description: string;
  image: string;
  price: number;
  available: boolean;
  pairsWithCategories: string[];
  active: boolean;
  images: string[];
  preparation: string;
  ingredients: string[];
  nutrition: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
  };
  spiceLevel: number;
  portionSize: string;
  prepTimeMin: number;
  prepTimeMax: number;
  chefNote?: string;
  trackInventory?: boolean;
  stockQuantity?: number;
  lowStockThreshold?: number;
  isFavorite?: boolean;
}

const MenuSchema: Schema = new Schema<IMenu>(
  {
    restaurantId: { type: String, required: true, index: true },
    category: { type: String, required: true, index: true },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    image: { type: String, default: '' },
    price: { type: Number, required: true },
    available: { type: Boolean, default: true },
    pairsWithCategories: { type: [String], default: [] },
    active: { type: Boolean, default: true },
    images: { type: [String], default: [] },
    preparation: { type: String, default: '' },
    ingredients: { type: [String], default: [] },
    nutrition: {
      calories: { type: Number, default: 0 },
      protein: { type: Number, default: 0 },
      carbs: { type: Number, default: 0 },
      fat: { type: Number, default: 0 },
    },
    spiceLevel: { type: Number, default: 0 },
    portionSize: { type: String, default: '' },
    prepTimeMin: { type: Number, default: 0 },
    prepTimeMax: { type: Number, default: 0 },
    chefNote: { type: String, default: '' },
    trackInventory: { type: Boolean, default: false },
    stockQuantity: { type: Number, default: -1 },
    lowStockThreshold: { type: Number, default: 5 },
    isFavorite: { type: Boolean, default: false },
  },
  { timestamps: true }
);

MenuSchema.index({ restaurantId: 1, category: 1 });

export const Menu: Model<IMenu> = mongoose.models.Menu || mongoose.model<IMenu>('Menu', MenuSchema);

// 2. Combo Rule Schema
export interface IComboRule extends Document {
  restaurantId: string;
  conditionCategory: string;
  conditionExcludeCategory: string | null;
  rewardType: 'free_item' | 'percent_off_item' | 'percent_off_order';
  rewardTarget: string;
  customerMessage: string;
  active: boolean;
  triggerCount: number;
}

const ComboRuleSchema: Schema = new Schema<IComboRule>(
  {
    restaurantId: { type: String, required: true, index: true },
    conditionCategory: { type: String, required: true },
    conditionExcludeCategory: { type: String, default: null },
    rewardType: {
      type: String,
      enum: ['free_item', 'percent_off_item', 'percent_off_order'],
      required: true,
    },
    rewardTarget: { type: String, required: true },
    customerMessage: { type: String, required: true },
    active: { type: Boolean, default: true },
    triggerCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const ComboRule: Model<IComboRule> =
  mongoose.models.ComboRule || mongoose.model<IComboRule>('ComboRule', ComboRuleSchema);

// 3. Discount Tier Schema
export interface IDiscountTier extends Document {
  restaurantId: string;
  minSpend: number;
  percentOff: number;
  categoryScope: string | null;
  active: boolean;
}

const DiscountTierSchema: Schema = new Schema<IDiscountTier>(
  {
    restaurantId: { type: String, required: true, index: true },
    minSpend: { type: Number, required: true },
    percentOff: { type: Number, required: true },
    categoryScope: { type: String, default: null },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const DiscountTier: Model<IDiscountTier> =
  mongoose.models.DiscountTier || mongoose.model<IDiscountTier>('DiscountTier', DiscountTierSchema);

// 4. Pairing Rule Schema
export interface IPairingRule extends Document {
  restaurantId: string;
  triggerCategory: string;
  suggestCategories: string[];
  active: boolean;
  triggerCount: number;
}

const PairingRuleSchema: Schema = new Schema<IPairingRule>(
  {
    restaurantId: { type: String, required: true, index: true },
    triggerCategory: { type: String, required: true, index: true },
    suggestCategories: { type: [String], required: true },
    active: { type: Boolean, default: true },
    triggerCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const PairingRule: Model<IPairingRule> =
  mongoose.models.PairingRule || mongoose.model<IPairingRule>('PairingRule', PairingRuleSchema);

// 5. Banner Schema
export interface IBanner extends Document {
  restaurantId: string;
  title: string;
  subtitle: string;
  buttonText: string;
  buttonLink: string;
  image: string;
  active: boolean;
}

const BannerSchema: Schema = new Schema<IBanner>(
  {
    restaurantId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    subtitle: { type: String, default: '' },
    buttonText: { type: String, default: 'Order Now' },
    buttonLink: { type: String, default: '' },
    image: { type: String, default: '' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const Banner: Model<IBanner> =
  mongoose.models.Banner || mongoose.model<IBanner>('Banner', BannerSchema);

// 6. Developer Promo Schema
export interface IDeveloperPromo extends Document {
  restaurantId: string;
  active: boolean;
  position: number;
  headline: string;
  subheadline: string;
  ctaText: string;
  ctaLink: string;
  bgColorFrom: string;
  bgColorTo: string;
  textColor: string;
  ctaBgColor: string;
  ctaTextColor: string;
  badgeText: string;
  image?: string;
}

const DeveloperPromoSchema: Schema = new Schema<IDeveloperPromo>(
  {
    restaurantId: { type: String, required: true, unique: true, index: true },
    active: { type: Boolean, default: true },
    position: { type: Number, default: 1 },
    headline: { type: String, default: 'Your Business Deserves Better Software.' },
    subheadline: { type: String, default: 'Custom websites, web apps, mobile apps & AI automation built to grow your business.' },
    ctaText: { type: String, default: 'Book a Free Consultation' },
    ctaLink: { type: String, default: 'https://growlic.com' },
    bgColorFrom: { type: String, default: '#0F172A' },
    bgColorTo: { type: String, default: '#1E1B4B' },
    textColor: { type: String, default: '#FFFFFF' },
    ctaBgColor: { type: String, default: '#F5C518' },
    ctaTextColor: { type: String, default: '#1A1A1A' },
    badgeText: { type: String, default: 'SOFTWARE & DIGITAL SOLUTIONS' },
    image: { type: String, default: '' },
  },
  { timestamps: true }
);

export const DeveloperPromo: Model<IDeveloperPromo> =
  mongoose.models.DeveloperPromo || mongoose.model<IDeveloperPromo>('DeveloperPromo', DeveloperPromoSchema);

export default Menu;

