'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSelector } from 'react-redux';
import { RootState } from '@/redux/store';
import { getMenuItems, toggleMenuItemFavorite } from '@/actions/menu';
import { getRestaurantDetails } from '@/actions/auth';
import { isValidPhoneNumber, normalizePhoneNumber, generateWhatsAppOrderLink } from '@/lib/whatsappService';
import {
  ArrowLeft,
  ArrowRight,
  Plus,
  Minus,
  Trash2,
  Search,
  ShoppingBag,
  CheckCircle2,
  AlertCircle,
  Clock,
  Phone,
  User,
  UtensilsCrossed,
  MessageSquare,
  Sparkles,
  RefreshCw,
  Heart,
} from 'lucide-react';

import { getVocabulary } from '@/config/businessVocabulary';
import {
  getCachedPosMenu,
  setCachedPosMenu,
  prependOrderToCache,
  updateOrderInCache,
  removeOrderFromCache,
} from '../services/orderClientCache';
import { filterAndPinPosMenuItems, getFavoritePosMenuItems } from '../services/posMenuFavorites';
import { normalizeCustomerPhone } from '@/lib/phoneUtils';
import { getPreloadCustomersAction, lookupCustomerByPhoneAction } from '@/actions/customers';
import {
  isCustomerCacheLoaded,
  initializeCustomerCache,
  getCachedCustomer,
  setCachedCustomer,
} from '../services/customerPosCache';

interface MenuItem {
  _id: string;
  name: string;
  price: number;
  category: string;
  image?: string;
  available?: boolean;
  isFavorite?: boolean;
}

interface CartItem {
  menuItemId: string;
  name: string;
  price: number;
  quantity: number;
  image?: string;
}

export default function CounterOrderForm() {
  const router = useRouter();
  const auth = useSelector((state: RootState) => state.auth);

  // Check if we have pre-cached POS data for 0ms mount
  const cachedPos = getCachedPosMenu();

  // Form State
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [isAutofilled, setIsAutofilled] = useState(false);
  const [lookupLoading, setLookupLoading] = useState(false);
  const isNameAutofilledRef = React.useRef(false);
  const isNameManuallyEditedRef = React.useRef(false);
  const activeLookupPhoneRef = React.useRef('');
  const currentPhoneRef = React.useRef('');

  const [orderType, setOrderType] = useState<'takeaway' | 'dine_in' | 'delivery'>('takeaway');
  const [tableId, setTableId] = useState('');
  const [paymentMode, setPaymentMode] = useState<'cash' | 'online' | 'credit'>('cash');
  const [notes, setNotes] = useState('');
  const [businessCategory, setBusinessCategory] = useState<string>(
    cachedPos?.details?.businessCategory ||
    (cachedPos?.details?.themePreset === 'rose_quartz' || cachedPos?.details?.themePreset === 'velvet_noir' ? 'salon' :
     cachedPos?.details?.themePreset === 'carbon_crimson' || cachedPos?.details?.themePreset === 'cyber_cyan' ? 'detailing' : 'restaurant')
  );

  // Mobile / Small Screen Navigation Tab
  const [activeMobileTab, setActiveMobileTab] = useState<'menu' | 'ticket'>('menu');

  // Cart & Menu State
  const [menuItems, setMenuItems] = useState<MenuItem[]>(cachedPos?.items || []);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [restaurantName, setRestaurantName] = useState(
    cachedPos?.details?.restaurantName ||
    cachedPos?.details?.name ||
    auth.restaurantName ||
    'Restaurant'
  );

  // UI state: instant 0ms mount if cache is present
  const [loading, setLoading] = useState(!cachedPos);
  const [refreshingMenu, setRefreshingMenu] = useState(false);
  const [error, setError] = useState('');
  const [successOrder, setSuccessOrder] = useState<any | null>(null);
  const [pendingOrderIds, setPendingOrderIds] = useState<string[]>([]);
  const [failedOrders, setFailedOrders] = useState<
    Array<{
      clientOrderId: string;
      payload: any;
      optimisticOrder: any;
      error: string;
    }>
  >([]);
  const pendingFavoriteIdsRef = React.useRef<Set<string>>(new Set());

  // Warn only if user tries to close tab while a background save is still in flight
  useEffect(() => {
    if (pendingOrderIds.length === 0) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [pendingOrderIds.length]);

  const handleToggleFavorite = async (item: MenuItem) => {
    if (pendingFavoriteIdsRef.current.has(item._id)) return;
    const nextFavorite = !item.isFavorite;
    pendingFavoriteIdsRef.current.add(item._id);

    const applyFavoriteState = (targetState: boolean) => {
      setMenuItems((prev) => {
        const updated = prev.map((m) =>
          m._id === item._id ? { ...m, isFavorite: targetState } : m
        );
        const latestCache = getCachedPosMenu();
        setCachedPosMenu(updated, latestCache?.details ?? cachedPos?.details);
        return updated;
      });
    };

    // Optimistic instant toggle
    applyFavoriteState(nextFavorite);

    try {
      await toggleMenuItemFavorite(item._id, nextFavorite);
    } catch (err) {
      // Revert on server failure
      applyFavoriteState(!nextFavorite);
      console.error('Failed to update favorite item:', err);
      setError('Could not save favorite status. Please try again.');
    } finally {
      pendingFavoriteIdsRef.current.delete(item._id);
    }
  };

  const handleRefreshMenu = async () => {
    if (!auth.restaurantId || refreshingMenu) return;
    setRefreshingMenu(true);
    try {
      const items = await getMenuItems(auth.restaurantId);
      if (items) {
        setMenuItems(items);
        setCachedPosMenu(items, cachedPos?.details);
      }
    } catch (err) {
      console.error('Failed to refresh POS menu:', err);
    } finally {
      setRefreshingMenu(false);
    }
  };

  // Load menu items & store profile (syncs and updates cache)
  useEffect(() => {
    if (!auth.restaurantId) return;

    // Fast-path: If we already have fresh cached menu data (<3m TTL), skip redundant server round-trip
    if (cachedPos && cachedPos.items && cachedPos.items.length > 0) {
      setLoading(false);
      return;
    }

    Promise.all([
      getMenuItems(auth.restaurantId),
      getRestaurantDetails(),
    ])
      .then(([items, details]) => {
        setMenuItems(items || []);
        const resolvedName = details?.restaurantName || details?.name || auth.restaurantName;
        if (resolvedName) {
          setRestaurantName(resolvedName);
        }
        if (details?.businessCategory) {
          setBusinessCategory(details.businessCategory);
        } else if (details?.themePreset === 'rose_quartz' || details?.themePreset === 'velvet_noir') {
          setBusinessCategory('salon');
        } else if (details?.themePreset === 'carbon_crimson' || details?.themePreset === 'cyber_cyan') {
          setBusinessCategory('detailing');
        }
        setCachedPosMenu(items || [], details);
      })
      .catch((err) => {
        console.error('Failed to load menu items:', err);
        if (!cachedPos) {
          setError('Failed to load menu items. Please refresh the page.');
        }
      })
      .finally(() => setLoading(false));
  }, [auth.restaurantId]);

  // Bounded preload top recent customers (max 1,000) for instant 0ms autofill
  useEffect(() => {
    if (!auth.restaurantId) return;
    if (isCustomerCacheLoaded(auth.restaurantId)) return;

    getPreloadCustomersAction()
      .then((customers) => {
        if (Array.isArray(customers) && customers.length > 0 && auth.restaurantId) {
          initializeCustomerCache(auth.restaurantId, customers);
        }
      })
      .catch((err) => {
        // Safe failure: wrapped in try/catch, form remains fully usable
        console.error('Customer preload safe failure:', err);
      });
  }, [auth.restaurantId]);

  // Phone input change handler with autofill, cache check, and stale-response protection
  const handlePhoneChange = (inputVal: string) => {
    const clean = normalizeCustomerPhone(inputVal);
    currentPhoneRef.current = clean;
    setCustomerPhone(clean);

    // Requirement 2: If the name was autofilled and the phone then changes, clear the name.
    // Never overwrite a name the admin typed manually.
    if (isNameAutofilledRef.current) {
      setCustomerName('');
      isNameAutofilledRef.current = false;
      setIsAutofilled(false);
    }

    if (clean.length < 10) {
      activeLookupPhoneRef.current = '';
      setLookupLoading(false);
      return;
    }

    if (clean.length === 10 && auth.restaurantId) {
      // 1. In-memory cache lookup first (0ms synchronous)
      const cached = getCachedCustomer(auth.restaurantId, clean);
      if (cached) {
        if (!isNameManuallyEditedRef.current) {
          setCustomerName(cached);
          isNameAutofilledRef.current = true;
          setIsAutofilled(true);
        }
        activeLookupPhoneRef.current = '';
        setLookupLoading(false);
        return;
      }

      // 2. Fallback DB lookup (indexed on phone)
      activeLookupPhoneRef.current = clean;
      setLookupLoading(true);

      lookupCustomerByPhoneAction(clean)
        .then((result) => {
          // Cache result regardless of active typing to speed up future lookups
          if (result?.phone && result?.name && auth.restaurantId) {
            setCachedCustomer(auth.restaurantId, result.phone, result.name);
          }

          // Requirement 1: Ignore stale lookup responses: apply result only if its phone still matches current field value
          if (
            result?.name &&
            activeLookupPhoneRef.current === clean &&
            currentPhoneRef.current === clean &&
            !isNameManuallyEditedRef.current
          ) {
            setCustomerName(result.name);
            isNameAutofilledRef.current = true;
            setIsAutofilled(true);
          }
        })
        .catch((err) => {
          // Requirement 5: Safe failure; form remains usable
          console.error('Customer lookup safe failure:', err);
        })
        .finally(() => {
          if (activeLookupPhoneRef.current === clean) {
            setLookupLoading(false);
          }
        });
    }
  };

  // Name input change handler: manual edits protect name from being overwritten
  const handleNameChange = (val: string) => {
    setCustomerName(val);
    isNameAutofilledRef.current = false;
    setIsAutofilled(false);
    if (val.trim().length > 0) {
      isNameManuallyEditedRef.current = true;
    } else {
      isNameManuallyEditedRef.current = false;
    }
  };

  const vocab = getVocabulary(businessCategory);

  // Unique categories
  const categories = useMemo(() => {
    const set = new Set<string>();
    menuItems.forEach((item) => {
      if (item.category) set.add(item.category);
    });
    return Array.from(set);
  }, [menuItems]);

  // Favorite menu items (all + search-filtered)
  const favoriteItems = useMemo(() => getFavoritePosMenuItems(menuItems), [menuItems]);
  const filteredFavorites = useMemo(
    () => getFavoritePosMenuItems(menuItems, searchQuery),
    [menuItems, searchQuery]
  );

  // Filtered menu items with favorites pinned at top
  const filteredItems = useMemo(
    () => filterAndPinPosMenuItems(menuItems, searchQuery, selectedCategory),
    [menuItems, searchQuery, selectedCategory]
  );

  // Cart Calculations
  const subtotal = useMemo(() => {
    return cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  }, [cart]);

  const total = subtotal;

  const totalItemCount = useMemo(() => {
    return cart.reduce((sum, item) => sum + item.quantity, 0);
  }, [cart]);

  // Cart Handlers
  const handleAddToCart = (item: MenuItem) => {
    setCart((prev) => {
      const existing = prev.find((i) => i.menuItemId === item._id);
      if (existing) {
        return prev.map((i) =>
          i.menuItemId === item._id ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [
        ...prev,
        {
          menuItemId: item._id,
          name: item.name,
          price: item.price,
          quantity: 1,
          image: item.image,
        },
      ];
    });
  };

  const handleUpdateQuantity = (menuItemId: string, delta: number) => {
    setCart((prev) => {
      return prev
        .map((item) => {
          if (item.menuItemId === menuItemId) {
            const newQty = item.quantity + delta;
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter(Boolean) as CartItem[];
    });
  };

  const handleRemoveFromCart = (menuItemId: string) => {
    setCart((prev) => prev.filter((item) => item.menuItemId !== menuItemId));
  };

  const handleClearCart = () => {
    setCart([]);
  };

  const generateClientObjectId = () => {
    const bytes = new Uint8Array(12);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 12; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  const broadcastNewOrder = (orderId: string) => {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        const bc = new BroadcastChannel('growlic_order_channel');
        bc.postMessage({ type: 'NEW_ORDER_PLACED', orderId });
        bc.close();
      } catch (e) {
        console.error('Error broadcasting counter order:', e);
      }
    }
  };

  const persistOrderInBackground = async (
    clientOrderId: string,
    payload: any,
    optimisticOrder: any
  ) => {
    setPendingOrderIds((prev) => (prev.includes(clientOrderId) ? prev : [...prev, clientOrderId]));

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const httpRes = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
        signal: controller.signal,
      });
      const res = await httpRes.json();
      if (!httpRes.ok || !res.success || !res.order) {
        throw new Error(res.error || 'Failed to save order');
      }

      updateOrderInCache(res.order);
      setSuccessOrder((prev: any) =>
        prev && prev._id === clientOrderId ? { ...res.order, _syncStatus: 'saved' } : prev
      );
      setFailedOrders((prev) => prev.filter((f) => f.clientOrderId !== clientOrderId));
      broadcastNewOrder(res.order._id);
    } catch (err) {
      console.error('Background counter order save failed:', err);
      removeOrderFromCache(clientOrderId);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      const errMsg = isTimeout
        ? 'Request timed out. Check connection and retry.'
        : err instanceof Error
        ? err.message
        : 'Failed to save order';

      setSuccessOrder((prev: any) =>
        prev && prev._id === clientOrderId ? null : prev
      );
      setFailedOrders((prev) => [
        ...prev.filter((f) => f.clientOrderId !== clientOrderId),
        { clientOrderId, payload, optimisticOrder, error: errMsg },
      ]);
    } finally {
      clearTimeout(timeoutId);
      setPendingOrderIds((prev) => prev.filter((id) => id !== clientOrderId));
    }
  };

  const handleRetryFailedOrder = (failedEntry: {
    clientOrderId: string;
    payload: any;
    optimisticOrder: any;
  }) => {
    setFailedOrders((prev) =>
      prev.filter((f) => f.clientOrderId !== failedEntry.clientOrderId)
    );
    prependOrderToCache(failedEntry.optimisticOrder);
    setSuccessOrder({ ...failedEntry.optimisticOrder, _syncStatus: 'saving' });
    void persistOrderInBackground(
      failedEntry.clientOrderId,
      failedEntry.payload,
      failedEntry.optimisticOrder
    );
  };

  // Submit Handler — 0ms instant optimistic POS entry with background DB persistence
  const handleSubmitOrder = (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    // Validate Phone Number
    const rawPhone = normalizeCustomerPhone(customerPhone);
    if (!rawPhone) {
      setActiveMobileTab('ticket');
      setError('Customer phone number is required for counter orders.');
      return;
    }
    if (!isValidPhoneNumber(rawPhone)) {
      setActiveMobileTab('ticket');
      setError('Please provide a valid 10-15 digit phone number (e.g. 9876543210).');
      return;
    }

    // Validate Cart
    if (cart.length === 0) {
      setActiveMobileTab('menu');
      setError('Please add at least one item to the order ticket.');
      return;
    }

    setError('');

    const clientOrderId = generateClientObjectId();
    const finalName = customerName.trim() || 'Walk-in Customer';
    const cleanPhone = normalizePhoneNumber(rawPhone);
    const nowIso = new Date().toISOString();

    const payload = {
      clientOrderId,
      customerPhone: rawPhone,
      customerName: finalName,
      orderType,
      paymentMode,
      tableId: orderType === 'dine_in' ? (tableId.trim() || undefined) : undefined,
      items: cart.map((i) => ({
        menuItemId: i.menuItemId,
        quantity: i.quantity,
      })),
      notes: notes.trim() || undefined,
    };

    const optimisticOrder: any = {
      _id: clientOrderId,
      restaurantId: auth.restaurantId || '',
      customerName: finalName,
      customerPhone: cleanPhone,
      tableId: payload.tableId || '',
      orderType,
      paymentMode,
      items: cart.map((i) => ({
        menuItemId: i.menuItemId,
        name: i.name,
        price: i.price,
        quantity: i.quantity,
        image: i.image || '',
      })),
      subtotal,
      total,
      discount: 0,
      status: 'received',
      notes: payload.notes || '',
      source: 'admin_counter',
      placed_at: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // 1. Instant 0ms UI confirmation & cache update
    setSuccessOrder({ ...optimisticOrder, _syncStatus: 'saving' });
    prependOrderToCache(optimisticOrder);

    if (auth.restaurantId && rawPhone) {
      setCachedCustomer(auth.restaurantId, rawPhone, finalName);
    }

    // 2. Immediately reset form so cashier can take the next order with 0ms wait
    setCart([]);
    setCustomerPhone('');
    setCustomerName('');
    currentPhoneRef.current = '';
    activeLookupPhoneRef.current = '';
    isNameAutofilledRef.current = false;
    isNameManuallyEditedRef.current = false;
    setIsAutofilled(false);
    setLookupLoading(false);
    setNotes('');
    setTableId('');
    setActiveMobileTab('menu');

    // 3. Persist to MongoDB in background (idempotent via clientOrderId)
    void persistOrderInBackground(clientOrderId, payload, optimisticOrder);
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6 max-w-7xl mx-auto pb-28 lg:pb-6">
        <div className="flex items-center gap-3 border-b border-gray-100 pb-4">
          <Link
            href="/admin/orders?tab=counter"
            className="w-10 h-10 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="h-8 w-48 bg-gray-200 rounded animate-pulse" />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-pulse">
          <div className="lg:col-span-2 h-96 bg-white border border-gray-200 rounded-2xl p-4 flex flex-col gap-3">
            <div className="h-10 bg-gray-100 rounded-xl" />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="h-28 bg-gray-100 rounded-xl" />
              <div className="h-28 bg-gray-100 rounded-xl" />
              <div className="h-28 bg-gray-100 rounded-xl" />
            </div>
          </div>
          <div className="h-96 bg-white border border-gray-200 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-6 max-w-7xl mx-auto pb-28 lg:pb-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-center gap-3">
          <Link
            href="/admin/orders?tab=counter"
            className="w-10 h-10 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight flex items-center gap-2">
              <span>Add Walk-in Counter Order</span>
              <span className="text-[11px] font-extrabold uppercase bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-0.5 rounded-full">
                POS Entry
              </span>
            </h1>
            <p className="text-xs text-gray-500 font-medium mt-0.5">
              Take customer orders verbally at the counter, select items, and log directly into the database.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            type="button"
            disabled={refreshingMenu}
            onClick={handleRefreshMenu}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-700 hover:text-gray-900 px-3.5 py-2 bg-gray-100 hover:bg-gray-200 rounded-xl transition-all cursor-pointer disabled:opacity-50 shadow-2xs"
            title="Refresh menu items from database"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingMenu ? 'animate-spin text-red-600' : ''}`} />
            <span>Refresh Menu</span>
          </button>
          <Link
            href="/admin/orders?tab=counter"
            className="text-xs font-bold text-gray-600 hover:text-gray-900 px-4 py-2 bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors"
          >
            View Counter Orders Tab
          </Link>
        </div>
      </div>

      {/* Success Notification Alert */}
      {successOrder && (
        <div className="bg-emerald-50 border-2 border-emerald-400 rounded-2xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-extrabold text-sm text-emerald-950 flex items-center gap-2 flex-wrap">
                <span>Order #{successOrder._id.slice(-6).toUpperCase()} Placed Successfully!</span>
                {successOrder._syncStatus === 'saving' ? (
                  <span className="text-[10px] font-bold bg-emerald-200/70 text-emerald-900 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                    <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                    Saving...
                  </span>
                ) : (
                  <span className="text-[10px] font-bold bg-emerald-600 text-white px-2 py-0.5 rounded-full">
                    Saved
                  </span>
                )}
              </h4>
              <p className="text-xs text-emerald-800 font-medium mt-0.5">
                Total: ₹{successOrder.total} • Status: Received • Payment: {successOrder.paymentMode === 'credit' ? '⏳ Credit / Udhar' : successOrder.paymentMode === 'online' ? '💳 Online' : '💵 Cash'} • Customer: {successOrder.customerName} ({successOrder.customerPhone})
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <a
              href={generateWhatsAppOrderLink({
                type: 'placed',
                phone: successOrder.customerPhone,
                customerName: successOrder.customerName,
                orderId: successOrder._id,
                orderNumber: (successOrder as any).orderNumber,
                restaurantName: restaurantName || auth.restaurantName || 'Restaurant',
                total: successOrder.total,
                items: successOrder.items,
                businessCategory: businessCategory,
                appointmentDetails: (successOrder as any).appointmentDetails,
              })}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl shadow-sm flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <MessageSquare className="w-4 h-4" />
              <span>WhatsApp Receipt</span>
            </a>
            <button
              type="button"
              onClick={() => setSuccessOrder(null)}
              className="px-3 py-2 text-xs font-bold text-emerald-800 hover:text-emerald-950 hover:bg-emerald-100 rounded-xl transition-colors"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Failed Background Save Recovery Alerts */}
      {failedOrders.map((failed) => (
        <div
          key={failed.clientOrderId}
          className="bg-red-50 border-2 border-red-300 text-red-900 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-extrabold">
                Failed to save Order #{failed.clientOrderId.slice(-6).toUpperCase()} (₹{failed.optimisticOrder.total})
              </p>
              <p className="text-red-700 font-medium mt-0.5">{failed.error}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleRetryFailedOrder(failed)}
              className="px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-xl transition-colors cursor-pointer"
            >
              Retry Save
            </button>
            <button
              type="button"
              onClick={() =>
                setFailedOrders((prev) =>
                  prev.filter((f) => f.clientOrderId !== failed.clientOrderId)
                )
              }
              className="px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 rounded-xl transition-colors cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}

      {/* Error Alert */}
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-2xl p-4 flex items-center gap-2.5 shadow-xs">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Mobile / Small Screen Segmented View Switcher */}
      <div className="lg:hidden flex bg-gray-100 p-1 rounded-2xl border border-gray-200 shadow-xs">
        <button
          type="button"
          onClick={() => setActiveMobileTab('menu')}
          className={`flex-1 py-2.5 text-xs font-black rounded-xl transition-all flex items-center justify-center gap-1.5 ${
            activeMobileTab === 'menu'
              ? 'bg-white text-gray-900 shadow-sm'
              : 'text-gray-500 hover:text-gray-900'
          }`}
        >
          <ShoppingBag className="w-4 h-4 text-red-600" />
          <span>1. Items ({filteredItems.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMobileTab('ticket')}
          className={`flex-1 py-2.5 text-xs font-black rounded-xl transition-all flex items-center justify-center gap-1.5 relative ${
            activeMobileTab === 'ticket'
              ? 'bg-white text-gray-900 shadow-sm'
              : 'text-gray-500 hover:text-gray-900'
          }`}
        >
          <User className="w-4 h-4 text-red-600" />
          <span>2. Customer & Ticket</span>
          {totalItemCount > 0 && (
            <span className="bg-red-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full leading-none">
              {totalItemCount}
            </span>
          )}
        </button>
      </div>

      {/* Main Form & Menu Grid */}
      <form onSubmit={handleSubmitOrder} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Menu Picker & Items (8 Columns on desktop, toggled on mobile) */}
        <div className={`lg:col-span-7 xl:col-span-8 flex flex-col gap-4 ${
          activeMobileTab === 'menu' ? 'flex' : 'hidden lg:flex'
        }`}>
          {/* Search & Category Filter */}
          <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-xs flex flex-col gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder={`Search ${vocab.itemsNoun.toLowerCase()} or categories...`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full text-xs font-semibold pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-red-600 outline-none transition-all"
              />
            </div>

            <div className="flex gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-colors cursor-pointer ${
                  selectedCategory === 'all'
                    ? 'bg-gray-900 text-white shadow-xs'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                All Items ({menuItems.length})
              </button>
              <button
                type="button"
                onClick={() => setSelectedCategory('favorites')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                  selectedCategory === 'favorites'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                }`}
              >
                <Heart
                  className={`w-3.5 h-3.5 ${
                    selectedCategory === 'favorites'
                      ? 'fill-white text-white'
                      : 'fill-rose-500 text-rose-500'
                  }`}
                />
                <span>Favorites ({favoriteItems.length})</span>
              </button>
              {categories.map((cat) => (
                <button
                  type="button"
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-colors capitalize cursor-pointer ${
                    selectedCategory.toLowerCase() === cat.toLowerCase()
                      ? 'bg-red-600 text-white shadow-xs'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Pinned Favorites Section (always at top of All Items view) */}
          {selectedCategory === 'all' && (
            filteredFavorites.length > 0 ? (
              <div className="bg-rose-50/70 border border-rose-200 rounded-2xl p-3.5 shadow-2xs flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-lg bg-rose-100 text-rose-600 flex items-center justify-center">
                      <Heart className="w-3.5 h-3.5 fill-rose-500 text-rose-500" />
                    </span>
                    <h3 className="text-xs font-black uppercase tracking-wider text-rose-950">
                      Favorites
                    </h3>
                    <span className="text-[10px] font-black bg-rose-200/80 text-rose-900 px-2 py-0.5 rounded-full">
                      {filteredFavorites.length}
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-rose-700">
                    Pinned at top for quick add
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5 max-h-[260px] overflow-y-auto pr-1">
                  {filteredFavorites.map((item) => (
                    <CounterMenuItemCard
                      key={`fav-${item._id}`}
                      item={item}
                      inCart={cart.find((i) => i.menuItemId === item._id)}
                      onAdd={handleAddToCart}
                      onUpdateQuantity={handleUpdateQuantity}
                      onToggleFavorite={handleToggleFavorite}
                    />
                  ))}
                </div>
              </div>
            ) : !searchQuery.trim() ? (
              <div className="bg-rose-50/50 border border-dashed border-rose-200 rounded-2xl px-4 py-2.5 flex items-center gap-2 text-xs text-rose-800 font-medium">
                <Heart className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                <span>
                  <strong className="font-bold">Favorites:</strong> Click the heart icon on any dish below to pin it at the top for quick counter ordering.
                </span>
              </div>
            ) : null
          )}

          {/* Menu Items Grid */}
          {filteredItems.length === 0 ? (
            <div className="bg-white border border-gray-200 rounded-2xl p-8 text-center text-gray-500 text-xs font-medium flex flex-col items-center gap-2">
              <Heart className="w-6 h-6 text-gray-300" />
              <span>
                {selectedCategory === 'favorites' && favoriteItems.length === 0
                  ? 'No favorite items yet. Click the heart icon on any dish to pin it here.'
                  : 'No matching items found.'}
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {selectedCategory === 'all' && filteredFavorites.length > 0 && (
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-black uppercase tracking-wider text-gray-500">
                    All Menu Items ({filteredItems.length})
                  </span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 max-h-[65vh] sm:max-h-[540px] lg:max-h-[600px] overflow-y-auto pr-1">
                {filteredItems.map((item) => (
                  <CounterMenuItemCard
                    key={item._id}
                    item={item}
                    inCart={cart.find((i) => i.menuItemId === item._id)}
                    onAdd={handleAddToCart}
                    onUpdateQuantity={handleUpdateQuantity}
                    onToggleFavorite={handleToggleFavorite}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Customer Details & Order Ticket (4-5 Columns on desktop, toggled on mobile) */}
        <div className={`lg:col-span-5 xl:col-span-4 flex flex-col gap-4 lg:sticky lg:top-6 ${
          activeMobileTab === 'ticket' ? 'flex' : 'hidden lg:flex'
        }`}>
          {/* Mobile Back-to-Menu banner */}
          <div className="lg:hidden flex items-center justify-between bg-gray-50 border border-gray-200 rounded-2xl p-3 shadow-xs">
            <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700">
              <span>Ticket:</span>
              <span className="font-extrabold text-red-600">{totalItemCount} {totalItemCount === 1 ? 'item' : 'items'}</span>
              <span>•</span>
              <span className="font-extrabold text-gray-900">₹{total}</span>
            </div>
            <button
              type="button"
              onClick={() => setActiveMobileTab('menu')}
              className="px-3 py-1.5 bg-gray-900 hover:bg-gray-800 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>+ Add More Items</span>
            </button>
          </div>

          {/* Customer Input Card */}
          <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3.5">
            <h3 className="font-black text-xs uppercase tracking-wider text-gray-500 border-b border-gray-100 pb-2 flex items-center gap-1.5">
              <User className="w-3.5 h-3.5" />
              <span>Customer Details</span>
            </h3>

            {/* Customer Phone (Required) */}
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-bold text-gray-700 flex items-center justify-between">
                <span className="flex items-center gap-1">
                  <span>Customer Phone *</span>
                  <span className="text-[10px] text-gray-400 font-normal">(WhatsApp Receipt)</span>
                </span>
                {lookupLoading && (
                  <span className="text-[10px] text-red-600 font-semibold flex items-center gap-1 animate-in fade-in">
                    <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                    Checking...
                  </span>
                )}
              </label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  required
                  maxLength={10}
                  placeholder="e.g. 9876543210"
                  value={customerPhone}
                  onChange={(e) => handlePhoneChange(e.target.value)}
                  className="w-full text-xs font-bold pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-red-600 outline-none"
                />
              </div>
            </div>

            {/* Customer Name (Optional) */}
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-bold text-gray-700 flex items-center justify-between">
                <span>
                  Customer Name <span className="text-[10px] text-gray-400 font-normal">(Optional)</span>
                </span>
                {isAutofilled && (
                  <span className="text-[10px] text-emerald-600 font-bold bg-emerald-50 px-1.5 py-0.5 rounded-md border border-emerald-200 flex items-center gap-1 animate-in fade-in">
                    <Sparkles className="w-2.5 h-2.5" />
                    Autofilled
                  </span>
                )}
              </label>
              <input
                type="text"
                placeholder="Walk-in Guest"
                value={customerName}
                onChange={(e) => handleNameChange(e.target.value)}
                className="w-full text-xs font-semibold px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-red-600 outline-none"
              />
            </div>

            {/* Order Type & Payment Mode */}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <div className="flex flex-col gap-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase">Order Type</label>
                <select
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as any)}
                  className="w-full text-xs font-bold px-2.5 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-red-600 outline-none cursor-pointer"
                >
                  {businessCategory === 'salon' ? (
                    <>
                      <option value="takeaway">💇 Walk-in / In-Salon</option>
                      <option value="dine_in">📅 Scheduled Slot</option>
                      <option value="delivery">🏡 Home Service</option>
                    </>
                  ) : (
                    <>
                      <option value="takeaway">🥡 Takeaway</option>
                      <option value="dine_in">🍽️ Dine In</option>
                      <option value="delivery">🛵 Delivery</option>
                    </>
                  )}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase">Payment Mode</label>
                <select
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value as any)}
                  className={`w-full text-xs font-bold px-2.5 py-2 border rounded-xl outline-none cursor-pointer transition-colors ${
                    paymentMode === 'credit'
                      ? 'bg-amber-50 text-amber-900 border-amber-300 focus:border-amber-500'
                      : paymentMode === 'online'
                      ? 'bg-blue-50 text-blue-900 border-blue-200 focus:border-blue-500'
                      : 'bg-gray-50 border-gray-200 focus:bg-white focus:border-red-600'
                  }`}
                >
                  <option value="cash">💵 Cash</option>
                  <option value="online">💳 Online / UPI</option>
                  <option value="credit">⏳ Credit / Udhar (Pay Later)</option>
                </select>
              </div>
            </div>

            {paymentMode === 'credit' && (
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center gap-2">
                <span className="text-sm">⏳</span>
                <span className="text-[11px] font-medium leading-tight">
                  This order will be logged under <strong>Credit / Udhar (Pending Payment)</strong>. You can filter and settle it in the dashboard anytime.
                </span>
              </div>
            )}

            {orderType === 'dine_in' && (
              <div className="flex flex-col gap-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase">{vocab.tableNoun} Number</label>
                <input
                  type="text"
                  placeholder={businessCategory === 'salon' ? 'e.g. Chair 2 or Bay A' : 'e.g. 4 or T2'}
                  value={tableId}
                  onChange={(e) => setTableId(e.target.value)}
                  className="w-full text-xs font-bold px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-red-600 outline-none"
                />
              </div>
            )}

            {/* Notes */}
            <div className="flex flex-col gap-1">
              <label className="text-[10px] font-bold text-gray-500 uppercase">
                {businessCategory === 'salon' ? 'Stylist / Service Notes' : 'Kitchen / Chef Notes'}
              </label>
              <input
                type="text"
                placeholder={businessCategory === 'salon' ? 'e.g. Hair wash first, sensitive scalp...' : 'e.g. Extra spicy, no onions...'}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full text-xs font-medium px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-red-600 outline-none"
              />
            </div>
          </div>

          {/* Order Ticket & Cart */}
          <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2">
              <h3 className="font-black text-xs uppercase tracking-wider text-gray-900 flex items-center gap-1.5">
                <ShoppingBag className="w-3.5 h-3.5 text-red-600" />
                <span>Order Ticket ({cart.reduce((s, i) => s + i.quantity, 0)})</span>
              </h3>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearCart}
                  className="text-[10px] font-bold text-red-600 hover:text-red-800 transition-colors"
                >
                  Clear Ticket
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              <div className="py-8 text-center text-gray-400 text-xs font-medium flex flex-col items-center gap-2">
                {businessCategory === 'salon' ? (
                  <Sparkles className="w-8 h-8 text-gray-300" />
                ) : (
                  <UtensilsCrossed className="w-8 h-8 text-gray-300" />
                )}
                <span>No {vocab.itemsNoun.toLowerCase()} selected yet.<br />Click "+ Add" on items.</span>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-gray-100 max-h-56 overflow-y-auto pr-1">
                {cart.map((item) => (
                  <div key={item.menuItemId} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h5 className="text-xs font-bold text-gray-900 truncate">{item.name}</h5>
                      <span className="text-[11px] font-semibold text-gray-500">₹{item.price} each</span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="flex items-center bg-gray-100 rounded-lg p-0.5 border border-gray-200">
                        <button
                          type="button"
                          onClick={() => handleUpdateQuantity(item.menuItemId, -1)}
                          className="w-6 h-6 rounded flex items-center justify-center text-gray-600 hover:bg-white transition-colors"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-7 text-center font-black text-xs text-gray-900">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleUpdateQuantity(item.menuItemId, 1)}
                          className="w-6 h-6 rounded flex items-center justify-center text-gray-600 hover:bg-white transition-colors"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      <span className="font-black text-xs text-gray-900 min-w-12 text-right">
                        ₹{item.price * item.quantity}
                      </span>

                      <button
                        type="button"
                        onClick={() => handleRemoveFromCart(item.menuItemId)}
                        className="text-gray-400 hover:text-red-600 p-1 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Total Summary */}
            <div className="border-t border-gray-900 pt-3 flex flex-col gap-1.5">
              <div className="flex justify-between items-center text-xs text-gray-500 font-semibold">
                <span>Subtotal</span>
                <span>₹{subtotal}</span>
              </div>
              <div className="flex justify-between items-center text-base font-black text-gray-900">
                <span>Total Amount</span>
                <span className="text-red-600">₹{total}</span>
              </div>
            </div>

            {/* Single Submit Button */}
            <div className="mt-2">
              <button
                type="submit"
                disabled={cart.length === 0}
                className="w-full py-3.5 bg-[#C0181A] hover:bg-[#A01416] disabled:opacity-50 text-white font-black text-xs uppercase tracking-wider rounded-xl transition-all shadow-md active:scale-98 flex items-center justify-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-4 h-4 text-amber-300" />
                <span>Place Order</span>
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* Mobile Floating Bar when on Menu Tab */}
      {activeMobileTab === 'menu' && totalItemCount > 0 && (
        <div className="lg:hidden fixed bottom-4 inset-x-4 z-40 animate-in slide-in-from-bottom-4 duration-200">
          <div className="bg-gray-900 text-white rounded-2xl p-3.5 shadow-2xl border border-gray-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center shrink-0 font-black text-sm text-white">
                {totalItemCount}
              </div>
              <div className="min-w-0">
                <span className="text-[10px] text-gray-400 uppercase font-black tracking-wider block">
                  Current Ticket
                </span>
                <span className="text-sm font-black text-white truncate block">
                  ₹{total}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setActiveMobileTab('ticket');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="px-4 py-2.5 bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black text-xs rounded-xl shadow-md flex items-center gap-1.5 transition-all cursor-pointer shrink-0"
            >
              <span>Customer & Ticket</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface CounterMenuItemCardProps {
  item: MenuItem;
  inCart?: CartItem;
  onAdd: (item: MenuItem) => void;
  onUpdateQuantity: (menuItemId: string, delta: number) => void;
  onToggleFavorite: (item: MenuItem) => void;
}

/**
 * Reusable POS dish card with quick-add/quantity controls and favorite heart toggle.
 */
function CounterMenuItemCard({
  item,
  inCart,
  onAdd,
  onUpdateQuantity,
  onToggleFavorite,
}: CounterMenuItemCardProps) {
  return (
    <div
      className={`bg-white border rounded-2xl p-3 flex flex-col justify-between gap-3 shadow-xs hover:border-red-400 transition-all ${
        inCart ? 'border-red-400 ring-1 ring-red-400/30' : 'border-gray-200'
      }`}
    >
      <div>
        <div className="flex justify-between items-start gap-2">
          <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider truncate">
            {item.category}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {inCart && (
              <span className="text-[10px] font-black bg-red-100 text-red-800 px-2 py-0.5 rounded-full whitespace-nowrap">
                {inCart.quantity} in ticket
              </span>
            )}
            <button
              type="button"
              onClick={() => onToggleFavorite(item)}
              aria-label={
                item.isFavorite
                  ? `Remove ${item.name} from favorites`
                  : `Add ${item.name} to favorites`
              }
              aria-pressed={Boolean(item.isFavorite)}
              title={item.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all cursor-pointer active:scale-90 ${
                item.isFavorite
                  ? 'bg-rose-50 text-rose-600 hover:bg-rose-100'
                  : 'text-gray-300 hover:text-rose-500 hover:bg-rose-50'
              }`}
            >
              <Heart
                className={`w-4 h-4 ${
                  item.isFavorite ? 'fill-rose-500 text-rose-500' : ''
                }`}
              />
            </button>
          </div>
        </div>
        <h4 className="font-extrabold text-xs text-gray-900 mt-1 leading-snug line-clamp-2">
          {item.name}
        </h4>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-gray-100">
        <span className="font-black text-sm text-red-600">₹{item.price}</span>
        {inCart ? (
          <div className="flex items-center bg-gray-900 text-white rounded-xl p-0.5 shadow-xs">
            <button
              type="button"
              onClick={() => onUpdateQuantity(item._id, -1)}
              className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-red-600 text-gray-200 hover:text-white transition-colors cursor-pointer active:scale-90"
              title="Decrease quantity"
              aria-label={`Decrease quantity of ${item.name}`}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-7 text-center font-black text-xs text-white select-none">
              {inCart.quantity}
            </span>
            <button
              type="button"
              onClick={() => onAdd(item)}
              className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-red-600 text-gray-200 hover:text-white transition-colors cursor-pointer active:scale-90"
              title="Increase quantity"
              aria-label={`Increase quantity of ${item.name}`}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onAdd(item)}
            className="px-3 py-1.5 bg-gray-900 hover:bg-red-600 text-white text-xs font-bold rounded-xl flex items-center gap-1 transition-colors cursor-pointer shadow-xs active:scale-95"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add</span>
          </button>
        )}
      </div>
    </div>
  );
}
