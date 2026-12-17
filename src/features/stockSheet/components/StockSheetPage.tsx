'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useSelector } from 'react-redux';
import { RootState } from '@/redux/store';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Share2,
  FileSpreadsheet,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
  X,
  AlertCircle,
  CheckCircle2,
  RotateCcw,
  AlertTriangle,
  Search,
  Bell,
  PackagePlus,
  Pencil,
  Calendar,
} from 'lucide-react';
import {
  getStockSheetAction,
  addStockDeliveryAction,
  batchUpdateStockDayUsageAction,
  updateStockRowDateAction,
  deleteStockRowAction,
  syncCarryOverAction,
  updateStockItemThresholdAction,
  updateStockItemCategoryAction,
} from '@/actions/stockSheet';
import { getRestaurantDetails } from '@/actions/auth';
import { IStockSheetRow, STOCK_CATEGORIES, StockCategory } from '../types';
import {
  calculateRowUsageAndBalance,
  computeItemHealthSummaries,
  formatDateInputDDMMYYYY,
  formatMonthLabel,
  formatQuantityWithUnit,
  formatReceiptDate,
  getCurrentIstDateStr,
  getCurrentIstMonthKey,
  getDayCellDisplay,
  getDayCellStatus,
  getDaysInMonth,
  getNextMonthKey,
  getPreviousMonthKey,
  groupItemsByCategory,
  inferStockCategoryFromName,
  normalizeStockCategory,
  parseDateMonthYearToIso,
  roundQty,
} from '../helpers';
import {
  downloadStockSheetExcel,
  downloadStockSheetImage,
  shareStockSheet,
} from '../exportHelpers';
import {
  clearMonthOutbox,
  getOutboxEntryKey,
  isSnapshotFresh,
  normalizeCacheScope,
  readMonthOutbox,
  readMonthSnapshot,
  reconcileRowsWithOutbox,
  removeOutboxEntries,
  removeOutboxForRow,
  rollbackOutboxOnRows,
  StockSheetMonthSnapshot,
  upsertOutboxEntries,
  writeMonthSnapshot,
} from '../localCache';

const QUICK_UNITS = ['packet', 'kg', 'g', 'litre', 'ml', 'bottle', 'pcs', 'box'];

const CATEGORY_BADGE_STYLES: Record<StockCategory, string> = {
  Veg: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Meat: 'bg-rose-50 text-rose-800 border-rose-200',
  Chicken: 'bg-orange-50 text-orange-800 border-orange-200',
  Sauces: 'bg-red-50 text-red-800 border-red-200',
  Packaging: 'bg-sky-50 text-sky-800 border-sky-200',
  Spices: 'bg-amber-50 text-amber-800 border-amber-200',
  Other: 'bg-slate-100 text-slate-700 border-slate-200',
};

const CATEGORY_BAND_STYLES: Record<StockCategory, string> = {
  Veg: 'bg-emerald-50/90 text-emerald-950 border-emerald-300',
  Meat: 'bg-rose-50/90 text-rose-950 border-rose-300',
  Chicken: 'bg-orange-50/90 text-orange-950 border-orange-300',
  Sauces: 'bg-red-50/90 text-red-950 border-red-300',
  Packaging: 'bg-sky-50/90 text-sky-950 border-sky-300',
  Spices: 'bg-amber-50/90 text-amber-950 border-amber-300',
  Other: 'bg-slate-100 text-slate-800 border-slate-300',
};

export default function StockSheetPage() {
  const auth = useSelector((state: RootState) => state.auth);
  const todayStr = useMemo(() => getCurrentIstDateStr(), []);
  const currentMonthKey = useMemo(() => getCurrentIstMonthKey(), []);

  const [monthKey, setMonthKey] = useState<string>(currentMonthKey);
  const [daysInMonth, setDaysInMonth] = useState<number>(() => getDaysInMonth(currentMonthKey));
  const [rows, setRows] = useState<IStockSheetRow[]>([]);
  const [hasPreviousMonthRows, setHasPreviousMonthRows] = useState<boolean>(false);
  const [restaurantName, setRestaurantName] = useState<string>(auth.restaurantName || 'Growlic');

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [toast, setToast] = useState<string>('');

  const cacheScope = useMemo(() => {
    if (auth.restaurantId) return normalizeCacheScope(auth.restaurantId);
    if (typeof window !== 'undefined') {
      return normalizeCacheScope(window.localStorage.getItem('admin_restaurant_id'));
    }
    return 'default';
  }, [auth.restaurantId]);

  // Inline day cell editing state + persistent outbox & debounced batch save queue
  const [editingCell, setEditingCell] = useState<{ rowId: string; day: number } | null>(null);
  const [cellDraft, setCellDraft] = useState<string>('');
  const [savingCellKeys, setSavingCellKeys] = useState<Set<string>>(() => new Set());
  const [unsavedKeys, setUnsavedKeys] = useState<Set<string>>(() => new Set());
  const [syncFailure, setSyncFailure] = useState<{
    monthKey: string;
    message: string;
    isAuthError: boolean;
    isValidationError: boolean;
  } | null>(null);
  const [popupDismissed, setPopupDismissed] = useState<boolean>(false);
  const [retryingSave, setRetryingSave] = useState<boolean>(false);

  const cellInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const skipBlurCellKeyRef = useRef<string | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const monthDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasInitialLoadedRef = useRef<boolean>(false);
  const loadSeqRef = useRef<number>(0);
  const activeMonthRef = useRef<string>(monthKey);
  const cacheScopeRef = useRef<string>(cacheScope);
  const isFlushingRef = useRef<boolean>(false);
  const flushQueuedRef = useRef<boolean>(false);
  const monthCacheRef = useRef<Map<string, StockSheetMonthSnapshot>>(new Map());

  // Add New Delivery / Restock Modal
  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [isRestockMode, setIsRestockMode] = useState<boolean>(false);
  const [newItemName, setNewItemName] = useState<string>('');
  const [newCategory, setNewCategory] = useState<StockCategory>('Veg');
  const categoryTouchedRef = useRef<boolean>(false);
  const [newQty, setNewQty] = useState<string>('');
  const [newUnit, setNewUnit] = useState<string>('packet');
  const [newDate, setNewDate] = useState<string>(todayStr);
  const [newDateText, setNewDateText] = useState<string>(() => formatDateInputDDMMYYYY(todayStr));
  const [newThreshold, setNewThreshold] = useState<string>('');
  const [addingRow, setAddingRow] = useState<boolean>(false);
  const modalNativeDateRef = useRef<HTMLInputElement>(null);

  // Search & Filter + Inline Threshold / Date Edit
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | StockCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'refill' | 'healthy'>('all');
  const [editingThresholdKey, setEditingThresholdKey] = useState<string | null>(null);
  const [thresholdDraft, setThresholdDraft] = useState<string>('');
  const [editingDateRowId, setEditingDateRowId] = useState<string | null>(null);

  // Export & Carry-over loading flags
  const [exportingImage, setExportingImage] = useState<boolean>(false);
  const [sharing, setSharing] = useState<boolean>(false);
  const [syncingCarryOver, setSyncingCarryOver] = useState<boolean>(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? '' : curr));
    }, 3000);
  }, []);

  useEffect(() => {
    activeMonthRef.current = monthKey;
  }, [monthKey]);

  useEffect(() => {
    cacheScopeRef.current = cacheScope;
  }, [cacheScope]);

  const syncUnsavedState = useCallback((scope: string, targetMonth: string) => {
    const outbox = readMonthOutbox(scope, targetMonth);
    setUnsavedKeys(new Set(outbox.map((e) => getOutboxEntryKey(e.rowId, e.day))));
    return outbox;
  }, []);

  useEffect(() => {
    if (auth.restaurantName) {
      setRestaurantName(auth.restaurantName);
      return;
    }
    getRestaurantDetails()
      .then((details) => {
        if (details?.restaurantName || details?.name) {
          setRestaurantName(details.restaurantName || details.name);
        }
      })
      .catch(() => { });
  }, [auth.restaurantName]);

  const flushPendingUsageUpdates = useCallback(
    async (
      targetMonth: string = activeMonthRef.current,
      isManualRetry: boolean = false
    ): Promise<boolean> => {
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }

      const scope = cacheScopeRef.current;
      const entries = readMonthOutbox(scope, targetMonth);
      if (entries.length === 0) {
        setUnsavedKeys(new Set());
        setSyncFailure((curr) => (curr?.monthKey === targetMonth ? null : curr));
        return true;
      }

      if (isFlushingRef.current) {
        flushQueuedRef.current = true;
        return false;
      }

      isFlushingRef.current = true;
      if (isManualRetry) setRetryingSave(true);

      const dispatchedKeys = entries.map((e) => ({
        key: getOutboxEntryKey(e.rowId, e.day),
        updatedAt: e.updatedAt,
      }));
      const dispatchedKeyStrings = dispatchedKeys.map((d) => d.key);

      setSavingCellKeys((prev) => {
        const next = new Set(prev);
        dispatchedKeyStrings.forEach((k) => next.add(k));
        return next;
      });

      try {
        const updatedRows = await batchUpdateStockDayUsageAction(
          entries.map(({ rowId, day, value }) => ({ rowId, day, value }))
        );
        const remaining = removeOutboxEntries(scope, targetMonth, dispatchedKeys);
        const remainingSet = new Set(remaining.map((e) => getOutboxEntryKey(e.rowId, e.day)));
        const updatedMap = new Map(updatedRows.map((r: IStockSheetRow) => [r._id, r]));

        if (activeMonthRef.current === targetMonth) {
          setUnsavedKeys(remainingSet);
          setRows((prev) =>
            prev.map((r) => {
              const srv = updatedMap.get(r._id) as IStockSheetRow | undefined;
              if (!srv) return r;
              // Preserve any newer local edits made while this batch was in flight
              const { rows: [merged] } = reconcileRowsWithOutbox(
                [{ ...r, dailyUsage: srv.dailyUsage, updatedAt: srv.updatedAt }],
                remaining
              );
              return merged;
            })
          );
        }

        // Persist clean server snapshot into memory + localStorage cache
        const existingSnap =
          monthCacheRef.current.get(targetMonth) || readMonthSnapshot(scope, targetMonth);
        if (existingSnap) {
          const nextSnap = writeMonthSnapshot(scope, {
            monthKey: existingSnap.monthKey,
            daysInMonth: existingSnap.daysInMonth,
            hasPreviousMonthRows: existingSnap.hasPreviousMonthRows,
            rows: existingSnap.rows.map((r) => {
              const srv = updatedMap.get(r._id) as IStockSheetRow | undefined;
              return srv ? { ...r, dailyUsage: srv.dailyUsage, updatedAt: srv.updatedAt } : r;
            }),
          });
          monthCacheRef.current.set(targetMonth, nextSnap);
        }

        if (remaining.length === 0) {
          setSyncFailure((curr) => (curr?.monthKey === targetMonth ? null : curr));
          setPopupDismissed(false);
          if (isManualRetry) {
            showToast('Saved all pending stock changes');
          }
        }
        setError('');
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network or server error while saving';
        const isAuthError = /unauthorized|session|token/i.test(msg);
        const isValidationError = /exceeds remaining balance|invalid|between 1 and|not found/i.test(
          msg
        );
        setSyncFailure({
          monthKey: targetMonth,
          message: msg,
          isAuthError,
          isValidationError,
        });
        setPopupDismissed(false);
        return false;
      } finally {
        isFlushingRef.current = false;
        if (isManualRetry) setRetryingSave(false);
        setSavingCellKeys((prev) => {
          const next = new Set(prev);
          dispatchedKeyStrings.forEach((k) => next.delete(k));
          return next;
        });
        if (flushQueuedRef.current) {
          flushQueuedRef.current = false;
          const left = readMonthOutbox(cacheScopeRef.current, targetMonth);
          if (left.length > 0) {
            flushTimerRef.current = setTimeout(() => {
              void flushPendingUsageUpdates(targetMonth);
            }, 250);
          }
        }
      }
    },
    [showToast]
  );

  const handleDiscardUnsaved = () => {
    const scope = cacheScopeRef.current;
    const targetMonth = syncFailure?.monthKey || activeMonthRef.current;
    const outbox = readMonthOutbox(scope, targetMonth);
    if (outbox.length > 0 && activeMonthRef.current === targetMonth) {
      setRows((prev) => rollbackOutboxOnRows(prev, outbox));
    }
    clearMonthOutbox(scope, targetMonth);
    if (activeMonthRef.current === targetMonth) {
      setUnsavedKeys(new Set());
    }
    setSyncFailure(null);
    setPopupDismissed(false);
    setError('');
    showToast('Discarded unsaved local edits');
  };

  // Keep current month's in-memory + localStorage snapshot synced with confirmed changes
  useEffect(() => {
    const existingCache = monthCacheRef.current.get(monthKey);
    if (existingCache) {
      const updatedSnap: StockSheetMonthSnapshot = {
        ...existingCache,
        daysInMonth,
        rows,
        hasPreviousMonthRows,
      };
      monthCacheRef.current.set(monthKey, updatedSnap);
    }
  }, [monthKey, daysInMonth, rows, hasPreviousMonthRows]);

  // Auto-flush on tab hide, close, unmount, or network reconnect ('online')
  useEffect(() => {
    const handleVisibilityOrHide = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingUsageUpdates();
      }
    };
    const handlePageHide = () => {
      void flushPendingUsageUpdates();
    };
    const handleOnline = () => {
      const outbox = readMonthOutbox(cacheScopeRef.current, activeMonthRef.current);
      if (outbox.length > 0) {
        void flushPendingUsageUpdates(activeMonthRef.current);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrHide);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrHide);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('online', handleOnline);
      void flushPendingUsageUpdates();
    };
  }, [flushPendingUsageUpdates]);

  const loadMonth = useCallback(
    async (
      targetMonth: string,
      options: { forceRefresh?: boolean; backgroundSync?: boolean } = {}
    ) => {
      const { forceRefresh = false, backgroundSync = false } = options;
      const seq = ++loadSeqRef.current;
      const scope = cacheScopeRef.current;
      setError('');
      setEditingCell(null);

      const outbox = syncUnsavedState(scope, targetMonth);
      const cached = monthCacheRef.current.get(targetMonth) || readMonthSnapshot(scope, targetMonth);
      let renderedLocalSnapshot = false;

      if (!forceRefresh && cached) {
        monthCacheRef.current.set(targetMonth, cached);
        const { rows: mergedCached } = reconcileRowsWithOutbox(cached.rows, outbox);
        setDaysInMonth(cached.daysInMonth);
        setRows(mergedCached);
        setHasPreviousMonthRows(cached.hasPreviousMonthRows);
        setLoading(false);
        renderedLocalSnapshot = true;

        if (!backgroundSync && isSnapshotFresh(cached, 30_000)) {
          if (outbox.length > 0) {
            void flushPendingUsageUpdates(targetMonth);
          }
          return;
        }
      } else {
        setLoading(true);
      }

      try {
        const data = await getStockSheetAction(targetMonth);
        if (seq !== loadSeqRef.current) return;

        const nextDays = data.daysInMonth || getDaysInMonth(targetMonth);
        const serverRows: IStockSheetRow[] = data.rows || [];
        const nextHasPrev = Boolean(data.hasPreviousMonthRows);

        const cleanSnapshot = writeMonthSnapshot(scope, {
          monthKey: targetMonth,
          daysInMonth: nextDays,
          rows: serverRows,
          hasPreviousMonthRows: nextHasPrev,
        });
        monthCacheRef.current.set(targetMonth, cleanSnapshot);

        const latestOutbox = readMonthOutbox(scope, targetMonth);
        const { rows: reconciled, orphanedKeys } = reconcileRowsWithOutbox(
          serverRows,
          latestOutbox
        );
        if (orphanedKeys.length > 0) {
          removeOutboxEntries(scope, targetMonth, orphanedKeys);
        }

        const activeOutbox = syncUnsavedState(scope, targetMonth);
        setDaysInMonth(nextDays);
        setRows(reconciled);
        setHasPreviousMonthRows(nextHasPrev);

        if (activeOutbox.length > 0) {
          void flushPendingUsageUpdates(targetMonth);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        console.error('Failed to load stock sheet:', err);
        if (!renderedLocalSnapshot) {
          setError(err instanceof Error ? err.message : 'Failed to load stock sheet');
        } else if (outbox.length === 0) {
          showToast('Showing saved offline snapshot');
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [flushPendingUsageUpdates, showToast, syncUnsavedState]
  );

  useEffect(() => {
    if (monthDebounceRef.current) {
      clearTimeout(monthDebounceRef.current);
      monthDebounceRef.current = null;
    }

    const scope = cacheScopeRef.current;
    const cached = monthCacheRef.current.get(monthKey) || readMonthSnapshot(scope, monthKey);
    const isInitial = !hasInitialLoadedRef.current;
    const run = async () => {
      await flushPendingUsageUpdates(activeMonthRef.current);
      await loadMonth(monthKey, { backgroundSync: isInitial });
    };

    if (isInitial || isSnapshotFresh(cached, 30_000)) {
      hasInitialLoadedRef.current = true;
      void run();
      return;
    }

    // Debounce rapid month-switching clicks so only the settled month is fetched
    setLoading(true);
    monthDebounceRef.current = setTimeout(() => {
      monthDebounceRef.current = null;
      void run();
    }, 200);

    return () => {
      if (monthDebounceRef.current) {
        clearTimeout(monthDebounceRef.current);
        monthDebounceRef.current = null;
      }
    };
  }, [monthKey, cacheScope, flushPendingUsageUpdates, loadMonth]);

  const monthDays = useMemo(
    () => Array.from({ length: daysInMonth }, (_, i) => i + 1),
    [daysInMonth]
  );

  const existingItemNames = useMemo(() => {
    const set = new Set<string>();
    rows.forEach((r) => {
      if (r.itemName) set.add(r.itemName);
    });
    return Array.from(set);
  }, [rows]);

  // Live rows reflect the active cell draft immediately as the user types
  const liveRows = useMemo(() => {
    if (!editingCell) return rows;
    const rawText = cellDraft.trim();
    let draftVal: number | null | undefined = undefined;
    if (rawText === '') {
      draftVal = null;
    } else if (rawText === '-') {
      draftVal = 0;
    } else {
      const num = Number(rawText);
      if (!Number.isNaN(num) && num >= 0) {
        draftVal = roundQty(num);
      }
    }
    if (draftVal === undefined) return rows;

    return rows.map((r) => {
      if (r._id !== editingCell.rowId) return r;
      const simulated = { ...(r.dailyUsage || {}) };
      if (draftVal === null) {
        delete simulated[String(editingCell.day)];
      } else {
        simulated[String(editingCell.day)] = draftVal;
      }
      const { totalUsed } = calculateRowUsageAndBalance({
        openingQuantity: r.openingQuantity,
        dailyUsage: simulated,
      });
      if (totalUsed > roundQty(r.openingQuantity)) {
        return r;
      }
      return { ...r, dailyUsage: simulated };
    });
  }, [rows, editingCell, cellDraft]);

  const itemHealthSummaries = useMemo(
    () => computeItemHealthSummaries(liveRows, monthKey, todayStr),
    [liveRows, monthKey, todayStr]
  );

  const refillAlertItems = useMemo(
    () => itemHealthSummaries.filter((s) => s.status === 'out' || s.status === 'low'),
    [itemHealthSummaries]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<StockCategory, number> = {
      Veg: 0,
      Meat: 0,
      Chicken: 0,
      Sauces: 0,
      Packaging: 0,
      Spices: 0,
      Other: 0,
    };
    itemHealthSummaries.forEach((s) => {
      counts[normalizeStockCategory(s.category)] += 1;
    });
    return counts;
  }, [itemHealthSummaries]);

  const filteredSummaries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return itemHealthSummaries.filter((s) => {
      if (categoryFilter !== 'all' && normalizeStockCategory(s.category) !== categoryFilter) {
        return false;
      }
      if (q && !s.itemName.toLowerCase().includes(q)) return false;
      if (statusFilter === 'refill') return s.status === 'out' || s.status === 'low';
      if (statusFilter === 'healthy') return s.status === 'healthy';
      return true;
    });
  }, [itemHealthSummaries, categoryFilter, searchQuery, statusFilter]);

  const groupedSummaries = useMemo(
    () => groupItemsByCategory(filteredSummaries),
    [filteredSummaries]
  );

  const visibleRowIds = useMemo(() => {
    if (!searchQuery.trim() && statusFilter === 'all' && categoryFilter === 'all') return null;
    const ids = new Set<string>();
    filteredSummaries.forEach((s) => s.batches.forEach((b) => ids.add(b.rowId)));
    return ids;
  }, [filteredSummaries, searchQuery, statusFilter, categoryFilter]);

  const visibleRows = useMemo(() => {
    if (!visibleRowIds) return liveRows;
    return liveRows.filter((r) => visibleRowIds.has(r._id));
  }, [liveRows, visibleRowIds]);

  const groupedVisibleRows = useMemo(() => groupItemsByCategory(visibleRows), [visibleRows]);

  const orderedVisibleRows = useMemo(
    () => groupedVisibleRows.flatMap((g) => g.items),
    [groupedVisibleRows]
  );

  const orderedRowIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    orderedVisibleRows.forEach((r, idx) => map.set(r._id, idx));
    return map;
  }, [orderedVisibleRows]);

  const activeEditingContext = useMemo(() => {
    if (!editingCell) return null;
    const row = rows.find((r) => r._id === editingCell.rowId);
    if (!row) return null;
    const { totalUsed } = calculateRowUsageAndBalance(row);
    const currentDayVal = row.dailyUsage?.[String(editingCell.day)] ?? 0;
    const maxAllowed = roundQty(Math.max(0, row.openingQuantity - (totalUsed - currentDayVal)));
    return {
      row,
      day: editingCell.day,
      maxAllowed,
    };
  }, [editingCell, rows]);

  const defaultModalDate = useMemo(() => {
    if (todayStr.startsWith(monthKey)) return todayStr;
    return `${monthKey}-01`;
  }, [monthKey, todayStr]);

  const openAddModal = () => {
    setIsRestockMode(false);
    setNewItemName('');
    setNewCategory(categoryFilter !== 'all' ? categoryFilter : 'Veg');
    categoryTouchedRef.current = categoryFilter !== 'all';
    setNewQty('');
    setNewUnit('packet');
    setNewDate(defaultModalDate);
    setNewDateText(formatDateInputDDMMYYYY(defaultModalDate));
    setNewThreshold('');
    setError('');
    setShowAddModal(true);
  };

  const openRestockModal = (
    itemName: string,
    unit: string,
    existingThreshold?: number | null,
    existingCategory?: StockCategory
  ) => {
    setIsRestockMode(true);
    setNewItemName(itemName);
    setNewCategory(
      existingCategory || inferStockCategoryFromName(itemName) || 'Other'
    );
    categoryTouchedRef.current = true;
    setNewQty('');
    setNewUnit(unit || 'packet');
    setNewDate(defaultModalDate);
    setNewDateText(formatDateInputDDMMYYYY(defaultModalDate));
    setNewThreshold(
      existingThreshold !== undefined && existingThreshold !== null
        ? String(existingThreshold)
        : ''
    );
    setError('');
    setShowAddModal(true);
  };

  const handleAddDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingRow) return;

    const qtyNum = Number(newQty);
    if (!newItemName.trim()) {
      setError('Please enter an item name.');
      return;
    }
    if (Number.isNaN(qtyNum) || qtyNum <= 0) {
      setError('Please enter a valid quantity greater than 0.');
      return;
    }
    const parsedIsoDate = parseDateMonthYearToIso(newDateText) || newDate;
    if (!parsedIsoDate || !/^\d{4}-\d{2}-\d{2}$/.test(parsedIsoDate)) {
      setError('Please enter a valid receipt date in dd/mm/yyyy format (e.g. 6/12/2026).');
      return;
    }

    const parsedThreshold =
      newThreshold.trim() !== '' && !Number.isNaN(Number(newThreshold))
        ? Math.max(0, Number(newThreshold))
        : null;

    setAddingRow(true);
    setError('');
    try {
      await flushPendingUsageUpdates(monthKey);
      const saved = await addStockDeliveryAction({
        monthKey,
        itemName: newItemName.trim(),
        category: newCategory,
        openingQuantity: qtyNum,
        unit: newUnit.trim(),
        receivedDate: parsedIsoDate,
        lowStockThreshold: parsedThreshold,
      });
      let wasMerged = false;
      setRows((prev) => {
        const exists = prev.some((r) => r._id === saved._id);
        wasMerged = exists;
        const nextRows = exists
          ? prev.map((r) => (r._id === saved._id ? saved : r))
          : [...prev, saved];
        writeMonthSnapshot(cacheScopeRef.current, {
          monthKey,
          daysInMonth,
          rows: nextRows,
          hasPreviousMonthRows,
        });
        return nextRows;
      });
      setShowAddModal(false);
      showToast(
        wasMerged
          ? `Added +${formatQuantityWithUnit(qtyNum, saved.unit)} to ${saved.itemName} (${formatReceiptDate(parsedIsoDate)})`
          : `Added ${saved.itemName}: ${formatQuantityWithUnit(saved.openingQuantity, saved.unit)} (${formatReceiptDate(saved.receivedDate)})`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add delivery row');
    } finally {
      setAddingRow(false);
    }
  };

  const handleSaveThreshold = async (itemName: string, unit: string) => {
    const raw = thresholdDraft.trim();
    const parsed = raw === '' ? null : Number(raw);
    if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
      setError('Alert threshold must be 0 or greater.');
      return;
    }

    setEditingThresholdKey(null);
    const cleanVal = parsed === null ? null : roundQty(parsed);
    const lowerName = itemName.trim().toLowerCase();
    const lowerUnit = (unit || '').trim().toLowerCase();

    const matchingRows = rows.filter(
      (r) =>
        r.itemName.trim().toLowerCase() === lowerName &&
        (r.unit || '').trim().toLowerCase() === lowerUnit
    );
    const isUnchanged =
      matchingRows.length > 0 &&
      matchingRows.every((r) => (r.lowStockThreshold ?? null) === cleanVal);
    if (isUnchanged) return;

    const prevRows = rows;
    setRows((prev) =>
      prev.map((r) =>
        r.itemName.trim().toLowerCase() === lowerName &&
          (r.unit || '').trim().toLowerCase() === lowerUnit
          ? { ...r, lowStockThreshold: cleanVal }
          : r
      )
    );

    try {
      await updateStockItemThresholdAction(monthKey, itemName, cleanVal, unit);
      writeMonthSnapshot(cacheScopeRef.current, {
        monthKey,
        daysInMonth,
        rows: prevRows.map((r) =>
          r.itemName.trim().toLowerCase() === lowerName &&
            (r.unit || '').trim().toLowerCase() === lowerUnit
            ? { ...r, lowStockThreshold: cleanVal }
            : r
        ),
        hasPreviousMonthRows,
        fetchedAt: Date.now(),
      });
      showToast(
        cleanVal === null
          ? `Cleared alert threshold for ${itemName}`
          : `Alert set for ${itemName} when below ${formatQuantityWithUnit(cleanVal, unit)}`
      );
    } catch (err) {
      setRows(prevRows);
      setError(err instanceof Error ? err.message : 'Failed to update threshold');
    }
  };

  const handleChangeItemCategory = async (
    itemName: string,
    unit: string,
    nextCategory: StockCategory
  ) => {
    const lowerName = itemName.trim().toLowerCase();
    const lowerUnit = (unit || '').trim().toLowerCase();
    const prevRows = rows;
    const nextRows = prevRows.map((r) =>
      r.itemName.trim().toLowerCase() === lowerName &&
      (r.unit || '').trim().toLowerCase() === lowerUnit
        ? { ...r, category: nextCategory }
        : r
    );
    setRows(nextRows);

    try {
      await updateStockItemCategoryAction(monthKey, itemName, nextCategory, unit);
      writeMonthSnapshot(cacheScopeRef.current, {
        monthKey,
        daysInMonth,
        rows: nextRows,
        hasPreviousMonthRows,
      });
      showToast(`Tagged ${itemName} as ${nextCategory}`);
    } catch (err) {
      setRows(prevRows);
      setError(err instanceof Error ? err.message : 'Failed to update tag');
    }
  };

  const startEditCell = (row: IStockSheetRow, day: number) => {
    const raw = row.dailyUsage?.[String(day)];
    setEditingCell({ rowId: row._id, day });
    setCellDraft(raw === 0 ? '-' : raw !== undefined && raw !== null ? String(raw) : '');
    setError('');
  };

  const handleUpdateRowDate = async (rowId: string, rawInput: string) => {
    setEditingDateRowId(null);
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    const nextDate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? trimmed
      : parseDateMonthYearToIso(trimmed);
    if (!nextDate) {
      setError('Enter date in dd/mm/yyyy format (e.g. 6/12/2026 or 6/12/26).');
      return;
    }
    const prevRows = rows;
    setRows((prev) =>
      prev.map((r) => (r._id === rowId ? { ...r, receivedDate: nextDate } : r))
    );
    try {
      await flushPendingUsageUpdates(monthKey);
      const updated = await updateStockRowDateAction(rowId, nextDate);
      const nextRows = prevRows.map((r) => (r._id === rowId ? updated : r));
      setRows(nextRows);
      const snap = writeMonthSnapshot(cacheScopeRef.current, {
        monthKey,
        daysInMonth,
        rows: nextRows,
        hasPreviousMonthRows,
      });
      monthCacheRef.current.set(monthKey, snap);
      showToast(`Updated receipt date to ${formatReceiptDate(updated.receivedDate)}`);
    } catch (err) {
      setRows(prevRows);
      setError(err instanceof Error ? err.message : 'Failed to update receipt date');
    }
  };

  const commitCellEdit = async (
    overrideDraft?: string,
    targetCell?: { rowId: string; day: number },
    skipNextBlur: boolean = false
  ) => {
    const cell = targetCell || editingCell;
    if (!cell) return;
    const { rowId, day } = cell;
    const cellKey = `${rowId}:${day}`;
    if (skipNextBlur) {
      skipBlurCellKeyRef.current = cellKey;
    }
    const inputEl = cellInputRefs.current[cellKey];
    const rawText = (
      overrideDraft !== undefined
        ? overrideDraft
        : inputEl
          ? inputEl.value
          : cellDraft
    ).trim();

    const row = rows.find((r) => r._id === rowId);
    setEditingCell((curr) => (curr && curr.rowId === rowId && curr.day === day ? null : curr));
    if (!row) return;

    let parsedValue: number | null = null;
    if (rawText === '') {
      parsedValue = null;
    } else if (rawText === '-') {
      parsedValue = 0;
    } else {
      const num = Number(rawText);
      if (Number.isNaN(num) || num < 0) {
        setError('Enter a positive number, "-" (for 0), or leave blank.');
        return;
      }
      parsedValue = roundQty(num);
    }

    // No-op if unchanged
    const prevVal = row.dailyUsage?.[String(day)] ?? null;
    if (prevVal === parsedValue) return;

    // Client-side balance guard
    const simulatedUsage = { ...(row.dailyUsage || {}) };
    if (parsedValue === null) {
      delete simulatedUsage[String(day)];
    } else {
      simulatedUsage[String(day)] = parsedValue;
    }
    const { totalUsed } = calculateRowUsageAndBalance({
      openingQuantity: row.openingQuantity,
      dailyUsage: simulatedUsage,
    });

    if (totalUsed > roundQty(row.openingQuantity)) {
      const otherUsed = roundQty(totalUsed - (parsedValue ?? 0));
      const maxAllowed = roundQty(Math.max(0, row.openingQuantity - otherUsed));
      setError(
        `Cannot exceed balance for ${row.itemName} (${formatReceiptDate(row.receivedDate)}). Max allowed on day ${day} is ${formatQuantityWithUnit(maxAllowed, row.unit)}.`
      );
      return;
    }

    // Optimistic update + immediate persistent localStorage outbox + 450ms debounced batch save
    const nextOutbox = upsertOutboxEntries(cacheScopeRef.current, monthKey, [
      {
        rowId,
        day,
        value: parsedValue,
        prevVal,
        itemName: row.itemName,
      },
    ]);
    setUnsavedKeys(new Set(nextOutbox.map((e) => getOutboxEntryKey(e.rowId, e.day))));
    if (syncFailure?.monthKey === monthKey) {
      setSyncFailure(null);
    }

    setRows((prev) =>
      prev.map((r) => {
        if (r._id !== rowId) return r;
        const nextUsage = { ...(r.dailyUsage || {}) };
        if (parsedValue === null) {
          delete nextUsage[String(day)];
        } else {
          nextUsage[String(day)] = parsedValue;
        }
        return { ...r, dailyUsage: nextUsage };
      })
    );
    setError('');

    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
    }
    flushTimerRef.current = setTimeout(() => {
      void flushPendingUsageUpdates(monthKey);
    }, 450);
  };

  const handleDeleteRow = async (row: IStockSheetRow) => {
    if (!window.confirm(`Remove row "${row.itemName} (${formatReceiptDate(row.receivedDate)})"?`)) {
      return;
    }
    const remaining = removeOutboxForRow(cacheScopeRef.current, monthKey, row._id);
    setUnsavedKeys(new Set(remaining.map((e) => getOutboxEntryKey(e.rowId, e.day))));
    const prevRows = rows;
    setRows((prev) => prev.filter((r) => r._id !== row._id));
    try {
      await deleteStockRowAction(row._id);
      const nextRows = prevRows.filter((r) => r._id !== row._id);
      const snap = writeMonthSnapshot(cacheScopeRef.current, {
        monthKey,
        daysInMonth,
        rows: nextRows,
        hasPreviousMonthRows,
      });
      monthCacheRef.current.set(monthKey, snap);
      showToast(`Removed ${row.itemName}`);
    } catch (err) {
      setRows(prevRows);
      setError(err instanceof Error ? err.message : 'Failed to delete row');
    }
  };

  const handleCarryOverSync = async () => {
    if (syncingCarryOver) return;
    setSyncingCarryOver(true);
    setError('');
    try {
      await flushPendingUsageUpdates(monthKey);
      const updatedRows = await syncCarryOverAction(monthKey);
      setRows(updatedRows);
      const snap = writeMonthSnapshot(cacheScopeRef.current, {
        monthKey,
        daysInMonth,
        rows: updatedRows,
        hasPreviousMonthRows,
      });
      monthCacheRef.current.set(monthKey, snap);
      showToast('Synced remaining stock from previous month');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to carry over previous month stock');
    } finally {
      setSyncingCarryOver(false);
    }
  };

  const getExportRows = () =>
    categoryFilter === 'all' && !searchQuery.trim() && statusFilter === 'all'
      ? rows
      : orderedVisibleRows;

  const handleExportExcel = () => {
    downloadStockSheetExcel({ monthKey, daysInMonth, rows: getExportRows(), restaurantName });
    showToast('Excel sheet downloaded');
  };

  const handleExportImage = async () => {
    if (exportingImage) return;
    setExportingImage(true);
    try {
      await downloadStockSheetImage({ monthKey, daysInMonth, rows: getExportRows(), restaurantName });
      showToast('Image downloaded');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export image');
    } finally {
      setExportingImage(false);
    }
  };

  const handleShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const mode = await shareStockSheet({ monthKey, daysInMonth, rows: getExportRows(), restaurantName });
      showToast(mode === 'shared' ? 'Shared Stock Sheet' : 'Summary copied & image downloaded');
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Failed to share stock sheet');
      }
    } finally {
      setSharing(false);
    }
  };

  const todayDayNum = todayStr.startsWith(monthKey) ? Number(todayStr.slice(8, 10)) : null;

  return (
    <div className="flex flex-col gap-5 w-full pb-12">
      {/* Top Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white border border-[#E2E6EA] rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight">
              Stock Sheet
            </h1>
            <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200">
              Register Log
            </span>
          </div>
          <p className="text-xs text-gray-500 font-medium">
            Tap any day cell to log daily usage (<code className="font-mono">-</code> for 0). Each delivery creates a new row.
          </p>
        </div>

        {/* Month Selector + Actions */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full lg:w-auto">
          {/* Month Switcher */}
          <div className="flex items-center justify-between sm:justify-start bg-gray-100 border border-gray-200 rounded-xl p-1 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setMonthKey((m) => getPreviousMonthKey(m))}
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-gray-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer touch-manipulation shrink-0"
              title="Previous month"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="month"
              value={monthKey}
              onChange={(e) => {
                if (e.target.value) setMonthKey(e.target.value);
              }}
              className="bg-transparent text-xs font-extrabold text-gray-900 px-2 py-1 outline-none cursor-pointer text-center min-w-0 flex-1 sm:flex-initial"
              aria-label="Select month"
            />
            <button
              type="button"
              onClick={() => setMonthKey((m) => getNextMonthKey(m))}
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-gray-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer touch-manipulation shrink-0"
              title="Next month"
              aria-label="Next month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            {hasPreviousMonthRows && (
              <button
                type="button"
                onClick={handleCarryOverSync}
                disabled={syncingCarryOver}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors cursor-pointer disabled:opacity-50 touch-manipulation"
                title="Carry over remaining balances from previous month"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${syncingCarryOver ? 'animate-spin' : ''}`} />
                <span>Carry Over</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition-colors cursor-pointer touch-manipulation"
              title="Export as Excel (.xls)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>

            <button
              type="button"
              onClick={handleExportImage}
              disabled={exportingImage}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-xl transition-colors cursor-pointer disabled:opacity-50 touch-manipulation"
              title="Export as PNG Image"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>{exportingImage ? 'Rendering...' : 'Image'}</span>
            </button>

            <button
              type="button"
              onClick={handleShare}
              disabled={sharing}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl transition-colors cursor-pointer disabled:opacity-50 touch-manipulation"
              title="Share Stock Sheet"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>{sharing ? 'Sharing...' : 'Share'}</span>
            </button>

            <button
              type="button"
              onClick={openAddModal}
              className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 sm:py-2 text-xs font-extrabold text-white bg-[#C0181A] hover:bg-[#A01416] rounded-xl shadow-xs transition-all cursor-pointer active:scale-95 touch-manipulation"
            >
              <Plus className="w-4 h-4" />
              <span>New Delivery</span>
            </button>
          </div>
        </div>
      </div>

      {/* Feedback Alerts */}
      {toast && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-bold px-4 py-2.5 rounded-xl flex items-center gap-2 shadow-2xs">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-xs font-semibold px-4 py-3 rounded-xl flex items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError('')}
            className="p-1 text-red-500 hover:text-red-800 rounded"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {unsavedKeys.size > 0 && (!syncFailure || popupDismissed) && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 text-xs font-semibold px-4 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              {unsavedKeys.size} local {unsavedKeys.size === 1 ? 'change' : 'changes'} waiting to
              sync
              {syncFailure ? ` (${syncFailure.message})` : '...'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={retryingSave}
              onClick={() => void flushPendingUsageUpdates(monthKey, true)}
              className="inline-flex items-center gap-1 px-3 py-1 bg-amber-900 hover:bg-black text-white font-bold rounded-lg transition-colors cursor-pointer disabled:opacity-50 touch-manipulation"
            >
              <RefreshCw className={`w-3 h-3 ${retryingSave ? 'animate-spin' : ''}`} />
              <span>{retryingSave ? 'Saving...' : 'Retry Save'}</span>
            </button>
            {syncFailure && (
              <button
                type="button"
                onClick={handleDiscardUnsaved}
                className="px-2.5 py-1 text-amber-900 hover:bg-amber-100 border border-amber-300 font-bold rounded-lg transition-colors cursor-pointer touch-manipulation"
              >
                Discard
              </button>
            )}
          </div>
        </div>
      )}

      {/* Refill Needed Alert Strip */}
      {!loading && refillAlertItems.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 shadow-2xs flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs font-black text-amber-950 uppercase tracking-wide">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Refill Needed ({refillAlertItems.length})</span>
          </div>
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
            {refillAlertItems.map((item) => (
              <div
                key={`alert-${item.key}`}
                className={`flex sm:inline-flex items-center justify-between sm:justify-start gap-2 px-3 py-1.5 rounded-xl border text-xs ${item.status === 'out'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-white border-amber-200 text-amber-950'
                  }`}
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="font-extrabold truncate">{item.itemName}:</span>
                  <span className="font-semibold">
                    {item.totalBalance <= 0
                      ? 'Out of stock'
                      : `${formatQuantityWithUnit(item.totalBalance, item.unit)} left`}
                    {item.estimatedDaysLeft !== null && item.totalBalance > 0
                      ? ` (~${item.estimatedDaysLeft}d)`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    openRestockModal(
                      item.itemName,
                      item.unit,
                      item.lowStockThreshold,
                      item.category
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#C0181A] hover:bg-[#A01416] text-white font-bold text-[11px] rounded-lg transition-colors cursor-pointer shrink-0 touch-manipulation"
                >
                  <Plus className="w-3 h-3" />
                  <span>Restock</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Category Tag Segregation Tabs + Search & Status Filter */}
      {!loading && rows.length > 0 && (
        <div className="flex flex-col gap-2.5">
          {/* Category Segregation Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`px-3 py-1.5 text-xs font-extrabold rounded-xl whitespace-nowrap border transition-colors cursor-pointer touch-manipulation ${
                categoryFilter === 'all'
                  ? 'bg-[#C0181A] text-white border-[#C0181A]'
                  : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              All Categories ({itemHealthSummaries.length})
            </button>
            {STOCK_CATEGORIES.filter((cat) => cat !== 'Other' || categoryCounts.Other > 0).map(
              (cat) => {
                const count = categoryCounts[cat];
                const isActive = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap border transition-colors cursor-pointer touch-manipulation ${
                      isActive
                        ? 'bg-gray-900 text-white border-gray-900'
                        : `${CATEGORY_BADGE_STYLES[cat]} hover:opacity-85`
                    }`}
                  >
                    {cat} ({count})
                  </button>
                );
              }
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative w-full sm:flex-1 sm:max-w-sm">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search stock item (e.g. Sezwan)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full text-xs font-semibold pl-8 pr-3 py-2 bg-white border border-gray-200 rounded-xl focus:border-[#C0181A] outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-colors cursor-pointer touch-manipulation ${statusFilter === 'all'
                  ? 'bg-gray-900 text-white'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'
                  }`}
              >
                All ({itemHealthSummaries.length})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('refill')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-colors cursor-pointer touch-manipulation ${statusFilter === 'refill'
                  ? 'bg-amber-600 text-white'
                  : 'bg-white border border-gray-200 text-amber-800 hover:bg-amber-50'
                  }`}
              >
                Refill Needed ({refillAlertItems.length})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('healthy')}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap transition-colors cursor-pointer touch-manipulation ${statusFilter === 'healthy'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-white border border-gray-200 text-emerald-800 hover:bg-emerald-50'
                  }`}
              >
                In Stock ({itemHealthSummaries.length - refillAlertItems.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ruled Notebook Register Sheet */}
      <div className="bg-[#FFFDF9] border border-slate-700 rounded-xl shadow-sm overflow-hidden">
        <div className="px-3 sm:px-4 py-2.5 bg-[#F5F2EB] border-b border-slate-700 flex flex-wrap items-center justify-between gap-2 min-h-[44px] text-xs">
          {activeEditingContext ? (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-black text-slate-900">
                  {activeEditingContext.row.itemName}
                </span>
                <span className="text-slate-600 font-semibold">
                  ({formatReceiptDate(activeEditingContext.row.receivedDate)}) • Date {activeEditingContext.day}
                </span>
                <span className="text-[11px] bg-emerald-100 text-emerald-900 border border-emerald-200 px-2 py-0.5 rounded-full font-bold">
                  Stock left max: {formatQuantityWithUnit(activeEditingContext.maxAllowed, activeEditingContext.row.unit)}
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {['-', '1', '2', '3', '5'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      void commitCellEdit(preset, undefined, true);
                      cellInputRefs.current[`${activeEditingContext.row._id}:${activeEditingContext.day}`]?.blur();
                    }}
                    className="px-2.5 py-1.5 sm:px-2 sm:py-0.5 rounded-md bg-white border border-slate-300 hover:border-[#C0181A] hover:bg-rose-50 text-slate-900 text-[11px] font-black transition-colors cursor-pointer touch-manipulation"
                  >
                    {preset === '-' ? '- (0)' : preset}
                  </button>
                ))}
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    void commitCellEdit('', undefined, true);
                    cellInputRefs.current[`${activeEditingContext.row._id}:${activeEditingContext.day}`]?.blur();
                  }}
                  className="px-2.5 py-1.5 sm:px-2 sm:py-0.5 rounded-md bg-white border border-slate-300 hover:bg-slate-100 text-slate-600 text-[11px] font-bold transition-colors cursor-pointer touch-manipulation"
                >
                  Clear
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="font-extrabold text-slate-900 tracking-wide uppercase">
                {formatMonthLabel(monthKey)}
              </span>
              <span className="text-[11px] font-semibold text-slate-600">
                {rows.length} {rows.length === 1 ? 'entry' : 'entries'} • {daysInMonth} days •{' '}
                <span className="hidden sm:inline">Click any date cell to type usage (- for 0)</span>
                <span className="sm:hidden">Swipe days ↔ &amp; tap cell</span>
              </span>
            </>
          )}
        </div>

        {loading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs font-semibold text-slate-500">
            <RefreshCw className="w-4 h-4 animate-spin text-[#C0181A]" />
            <span>Loading {formatMonthLabel(monthKey)} stock sheet...</span>
          </div>
        ) : (
          <div className="overflow-x-auto relative">
            <table className="w-max min-w-full border-collapse text-xs text-slate-900">
              <thead>
                {/* Row 1: ITEM | QUANTITY | Date (single Date heading over Date column + day columns 1..31) */}
                <tr className="bg-[#F2EFE7]">
                  <th
                    rowSpan={2}
                    className="sticky left-0 z-20 bg-[#F2EFE7] w-[96px] min-w-[96px] max-w-[96px] sm:w-[140px] sm:min-w-[140px] sm:max-w-[140px] px-2 sm:px-3 py-2 text-left text-[11px] sm:text-xs font-black tracking-wide border-b border-r border-slate-700 align-middle"
                  >
                    ITEM
                  </th>
                  <th
                    rowSpan={2}
                    className="sticky left-[96px] sm:left-[140px] z-20 bg-[#F2EFE7] w-[76px] min-w-[76px] max-w-[76px] sm:w-[108px] sm:min-w-[108px] sm:max-w-[108px] px-2 sm:px-3 py-2 text-left text-[10px] sm:text-xs font-black tracking-wide border-b border-r border-slate-700 align-middle"
                  >
                    QUANTITY
                  </th>
                  <th
                    colSpan={1 + daysInMonth}
                    className="bg-[#F2EFE7] px-2 sm:px-3 py-1.5 text-left text-[11px] sm:text-xs font-black tracking-wide border-b border-slate-500"
                  >
                    <span className="sticky left-[180px] sm:left-[260px] inline-block">Date</span>
                  </th>
                </tr>

                {/* Row 2: empty receipt-date subheader + day numbers 1..daysInMonth */}
                <tr className="bg-[#F7F4ED]">
                  <th className="sticky left-[172px] sm:left-[248px] z-20 bg-[#F7F4ED] w-[64px] min-w-[64px] max-w-[64px] sm:w-[78px] sm:min-w-[78px] sm:max-w-[78px] h-8 border-b border-r-2 border-slate-700 shadow-[4px_0_8px_-4px_rgba(15,23,42,0.18)]" />
                  {monthDays.map((day) => {
                    const isToday = todayDayNum === day;
                    return (
                      <th
                        key={day}
                        className={`w-11 min-w-[44px] sm:w-10 sm:min-w-[40px] h-8 text-center font-bold border-b border-r border-slate-400 ${isToday ? 'bg-amber-100/80 text-amber-950' : 'text-slate-700'
                          }`}
                      >
                        {day}
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody>
                {orderedVisibleRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={3 + daysInMonth}
                      className="px-6 py-10 text-center text-xs text-slate-500 font-medium border-b border-slate-300"
                    >
                      {rows.length === 0 ? (
                        <>
                          No deliveries recorded for {formatMonthLabel(monthKey)} yet. Click{' '}
                          <strong className="text-slate-800">+ New Delivery</strong> to add the first row.
                        </>
                      ) : (
                        'No items match the current category, search, or filter.'
                      )}
                    </td>
                  </tr>
                ) : (
                  groupedVisibleRows.map((group) => (
                    <React.Fragment key={`cat-group-${group.category}`}>
                      {/* Full-width Category Section Header inside Register (preserves exact columns) */}
                      <tr>
                        <td
                          colSpan={3 + daysInMonth}
                          className={`px-2.5 sm:px-3 py-1.5 text-[11px] font-black uppercase tracking-wider border-b ${CATEGORY_BAND_STYLES[group.category]}`}
                        >
                          <span className="sticky left-2.5 sm:left-3 inline-flex items-center gap-2">
                            <span>{group.category}</span>
                            <span className="text-[10px] font-bold opacity-75">
                              ({group.items.length} {group.items.length === 1 ? 'item' : 'items'})
                            </span>
                          </span>
                        </td>
                      </tr>
                      {group.items.map((row) => {
                        const visualRowIdx = orderedRowIndexMap.get(row._id) ?? 0;
                        const rowBg = visualRowIdx % 2 === 1 ? 'bg-[#FAF7F0]' : 'bg-[#FFFDF9]';
                        return (
                          <tr key={row._id} className={`${rowBg} group`}>
                        {/* Frozen ITEM */}
                        <td
                          className={`sticky left-0 z-10 ${rowBg} w-[96px] min-w-[96px] max-w-[96px] sm:w-[140px] sm:min-w-[140px] sm:max-w-[140px] px-2 sm:px-3 py-2 font-bold text-[11px] sm:text-xs text-slate-900 border-b border-r border-slate-400`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate" title={row.itemName}>
                              {row.itemName}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteRow(row)}
                              className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 p-0.5 sm:p-1 text-slate-400 hover:text-red-600 rounded transition-opacity cursor-pointer shrink-0 touch-manipulation"
                              title="Remove row"
                              aria-label={`Remove ${row.itemName}`}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </td>

                        {/* Frozen QUANTITY (shows live remaining balance, and original added qty below when used) */}
                        <td
                          className={`sticky left-[96px] sm:left-[140px] z-10 ${rowBg} w-[76px] min-w-[76px] max-w-[76px] sm:w-[108px] sm:min-w-[108px] sm:max-w-[108px] px-2 sm:px-3 py-1.5 font-medium text-[11px] sm:text-xs text-slate-800 border-b border-r border-slate-400 whitespace-nowrap`}
                        >
                          {(() => {
                            const { totalUsed, balance } = calculateRowUsageAndBalance(row);
                            return (
                              <div className="flex flex-col leading-tight min-w-0">
                                <span
                                  className={`font-bold truncate ${balance <= 0
                                    ? 'text-red-600'
                                    : totalUsed > 0
                                      ? 'text-emerald-800'
                                      : 'text-slate-900'
                                    }`}
                                >
                                  {formatQuantityWithUnit(balance, row.unit)}
                                </span>
                                {totalUsed > 0 && (
                                  <span className="text-[9px] sm:text-[10px] text-slate-400 font-medium truncate">
                                    of {formatQuantityWithUnit(row.openingQuantity, row.unit)}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </td>

                        {/* Frozen Date (d/m/yy) */}
                        <td
                          className={`sticky left-[172px] sm:left-[248px] z-10 ${rowBg} w-[64px] min-w-[64px] max-w-[64px] sm:w-[78px] sm:min-w-[78px] sm:max-w-[78px] px-1 sm:px-1.5 py-2 text-center font-medium text-[11px] sm:text-xs text-slate-800 border-b border-r-2 border-slate-700 shadow-[4px_0_8px_-4px_rgba(15,23,42,0.18)] whitespace-nowrap`}
                        >
                          {editingDateRowId === row._id ? (
                            <input
                              type="text"
                              defaultValue={formatDateInputDDMMYYYY(row.receivedDate)}
                              placeholder="dd/mm/yyyy"
                              autoFocus
                              onBlur={(e) => void handleUpdateRowDate(row._id, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  void handleUpdateRowDate(
                                    row._id,
                                    (e.target as HTMLInputElement).value
                                  );
                                } else if (e.key === 'Escape') {
                                  setEditingDateRowId(null);
                                }
                              }}
                              className="w-[58px] sm:w-[70px] text-center text-[10px] font-semibold border border-[#C0181A] rounded px-0.5 py-0.5 bg-white outline-none"
                            />
                          ) : (
                            <div className="inline-flex items-center justify-center gap-0.5 sm:gap-1">
                              <span
                                title={
                                  row.deliveries && row.deliveries.length > 1
                                    ? `Stock-in log: ${row.deliveries
                                      .map(
                                        (d) =>
                                          `${formatReceiptDate(d.receivedDate)} (+${formatQuantityWithUnit(d.quantity, row.unit)})`
                                      )
                                      .join(', ')}`
                                    : formatReceiptDate(row.receivedDate)
                                }
                              >
                                {formatReceiptDate(row.receivedDate)}
                              </span>
                              {row.deliveries && row.deliveries.length > 1 && (
                                <span className="text-[9px] font-black px-1 rounded bg-amber-100 text-amber-900">
                                  +{row.deliveries.length - 1}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => setEditingDateRowId(row._id)}
                                className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 text-slate-400 hover:text-slate-700 cursor-pointer touch-manipulation"
                                title="Edit receipt date"
                                aria-label={`Edit receipt date for ${row.itemName}`}
                              >
                                <Pencil className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          )}
                        </td>

                        {/* Day cells 1..daysInMonth (direct Excel-like inputs) */}
                        {monthDays.map((day) => {
                          const status = getDayCellStatus(
                            row.monthKey,
                            day,
                            row.receivedDate,
                            todayStr
                          );
                          const display = getDayCellDisplay(row, day);
                          const cellKey = `${row._id}:${day}`;
                          const isEditing =
                            editingCell?.rowId === row._id && editingCell?.day === day;
                          const isSaving = savingCellKeys.has(cellKey);
                          const isUnsaved = unsavedKeys.has(cellKey);
                          const isToday = todayDayNum === day;
                          const isUsedCell = Boolean(display && display !== '-');

                          return (
                            <td
                              key={day}
                              className={`w-11 min-w-[44px] sm:w-10 sm:min-w-[40px] h-10 sm:h-9 p-0 text-center border-b border-r border-slate-300 transition-colors ${isEditing
                                ? 'ring-2 ring-inset ring-[#C0181A] bg-white'
                                : isUnsaved
                                  ? 'ring-1 ring-inset ring-amber-500 bg-amber-50/80'
                                  : isUsedCell
                                    ? 'bg-[#FFE4E6]'
                                    : isToday
                                      ? 'bg-amber-50/70'
                                      : status !== 'editable'
                                        ? 'bg-slate-100/50'
                                        : 'hover:bg-amber-50/50'
                                }`}
                            >
                              <input
                                ref={(el) => {
                                  cellInputRefs.current[cellKey] = el;
                                }}
                                type="text"
                                inputMode="decimal"
                                value={isEditing ? cellDraft : display}
                                onFocus={(e) => {
                                  startEditCell(row, day);
                                  e.currentTarget.select();
                                }}
                                onChange={(e) => setCellDraft(e.target.value)}
                                onBlur={() => {
                                  if (skipBlurCellKeyRef.current === cellKey) {
                                    skipBlurCellKeyRef.current = null;
                                    return;
                                  }
                                  void commitCellEdit(undefined, { rowId: row._id, day });
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === 'ArrowRight') {
                                    e.preventDefault();
                                    void commitCellEdit(undefined, { rowId: row._id, day }, true);
                                    const nextDay = day + 1;
                                    if (nextDay <= daysInMonth) {
                                      cellInputRefs.current[`${row._id}:${nextDay}`]?.focus();
                                    } else {
                                      e.currentTarget.blur();
                                    }
                                  } else if (e.key === 'ArrowLeft') {
                                    e.preventDefault();
                                    void commitCellEdit(undefined, { rowId: row._id, day }, true);
                                    const prevDay = day - 1;
                                    if (prevDay >= 1) {
                                      cellInputRefs.current[`${row._id}:${prevDay}`]?.focus();
                                    }
                                  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    void commitCellEdit(undefined, { rowId: row._id, day }, true);
                                    const currentIdx = orderedRowIndexMap.get(row._id) ?? -1;
                                    const targetRow =
                                      orderedVisibleRows[
                                        currentIdx + (e.key === 'ArrowDown' ? 1 : -1)
                                      ];
                                    if (targetRow) {
                                      cellInputRefs.current[`${targetRow._id}:${day}`]?.focus();
                                    }
                                  } else if (e.key === 'Escape') {
                                    skipBlurCellKeyRef.current = cellKey;
                                    setEditingCell(null);
                                    e.currentTarget.blur();
                                  }
                                }}
                                aria-label={`${row.itemName} day ${day} usage`}
                                title={
                                  isUsedCell
                                    ? `Used ${formatQuantityWithUnit(Number(display), row.unit)} of ${row.itemName} on day ${day}`
                                    : `Click to enter ${row.itemName} usage on day ${day} (- for 0)`
                                }
                                className={`w-full h-full text-center text-xs bg-transparent outline-none cursor-cell ${isEditing
                                  ? 'font-bold text-slate-900'
                                  : isUsedCell
                                    ? 'font-black text-[#9F1215]'
                                    : display === '-'
                                      ? 'font-semibold text-slate-400'
                                      : 'text-slate-900'
                                  } ${isSaving ? 'opacity-50' : ''}`}
                              />
                            </td>
                          );
                        })}
                      </tr>
                        );
                      })}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Balance Summary & Stock Health BELOW the sheet (never a column inside the sheet) */}
      <div className="bg-white border border-[#E2E6EA] rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
          <div>
            <h2 className="text-sm font-black text-gray-900 uppercase tracking-wider">
              Balance Summary & Refill Tracker
            </h2>
            <p className="text-[11px] text-gray-500 font-medium">
              Combined stock across deliveries, daily run-rate, and refill forecast ({formatMonthLabel(monthKey)})
            </p>
          </div>
          <span className="text-xs font-bold text-gray-500">
            {filteredSummaries.length} {filteredSummaries.length === 1 ? 'item' : 'items'} •{' '}
            {visibleRows.length} {visibleRows.length === 1 ? 'row' : 'rows'}
          </span>
        </div>

        {filteredSummaries.length === 0 ? (
          <p className="text-xs text-gray-400 font-medium py-2">
            Balances will appear here once deliveries are added.
          </p>
        ) : (
          <div className="flex flex-col gap-5">
            {groupedSummaries.map((catGroup) => (
              <div key={`summary-cat-${catGroup.category}`} className="flex flex-col gap-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-lg border ${CATEGORY_BADGE_STYLES[catGroup.category]}`}
                  >
                    {catGroup.category}
                  </span>
                  <span className="text-[11px] font-semibold text-gray-400">
                    {catGroup.items.length} {catGroup.items.length === 1 ? 'item' : 'items'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {catGroup.items.map((item) => {
                    const isEditingThreshold = editingThresholdKey === item.key;
                    return (
                      <div
                        key={`item-sum-${item.key}`}
                        className={`border rounded-2xl p-4 flex flex-col gap-3 bg-[#FAFBFC] ${item.status === 'out'
                          ? 'border-red-300 bg-red-50/40'
                          : item.status === 'low'
                            ? 'border-amber-300 bg-amber-50/30'
                            : 'border-gray-200'
                          }`}
                      >
                        {/* Card Header */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h3 className="font-black text-sm text-gray-900 truncate">
                                {item.itemName}
                              </h3>
                              <select
                                value={item.category}
                                onChange={(e) =>
                                  void handleChangeItemCategory(
                                    item.itemName,
                                    item.unit,
                                    e.target.value as StockCategory
                                  )
                                }
                                aria-label={`Category tag for ${item.itemName}`}
                                title="Change category tag"
                                className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border outline-none cursor-pointer ${CATEGORY_BADGE_STYLES[item.category]}`}
                              >
                                {STOCK_CATEGORIES.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                              <span
                                className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full ${item.status === 'out'
                                  ? 'bg-red-100 text-red-800'
                                  : item.status === 'low'
                                    ? 'bg-amber-100 text-amber-900'
                                    : 'bg-emerald-100 text-emerald-800'
                                  }`}
                              >
                                {item.status === 'out'
                                  ? 'Out of Stock'
                                  : item.status === 'low'
                                    ? 'Refill Soon'
                                    : 'Healthy'}
                              </span>
                            </div>

                            <p className="text-[11px] text-gray-500 font-medium mt-1">
                              {item.avgDailyUsage > 0 ? (
                                <>
                                  Avg <strong>{formatQuantityWithUnit(item.avgDailyUsage, item.unit)}</strong>/day
                                  {item.estimatedDaysLeft !== null && (
                                    <>
                                      {' '}•{' '}
                                      <strong>~{item.estimatedDaysLeft} days</strong> left
                                      {item.estimatedRefillDate ? ` (Refill by ${item.estimatedRefillDate})` : ''}
                                    </>
                                  )}
                                </>
                              ) : (
                                'No usage logged yet this month'
                              )}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              openRestockModal(
                                item.itemName,
                                item.unit,
                                item.lowStockThreshold,
                                item.category
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-gray-900 hover:bg-[#C0181A] text-white text-[11px] font-bold rounded-xl transition-colors cursor-pointer shrink-0"
                            title={`Add new delivery row for ${item.itemName}`}
                          >
                            <PackagePlus className="w-3.5 h-3.5" />
                            <span>Restock</span>
                          </button>
                        </div>

                  {/* Totals Strip */}
                  <div className="grid grid-cols-3 gap-2 bg-white border border-gray-200 rounded-xl p-2.5 text-center">
                    <div>
                      <span className="text-[10px] font-bold text-gray-400 uppercase block">
                        Received
                      </span>
                      <span className="text-xs font-extrabold text-gray-900">
                        {formatQuantityWithUnit(item.totalReceived, item.unit)}
                      </span>
                    </div>
                    <div className="border-x border-gray-100">
                      <span className="text-[10px] font-bold text-gray-400 uppercase block">
                        Total Used
                      </span>
                      <span className="text-xs font-extrabold text-gray-900">
                        {formatQuantityWithUnit(item.totalUsed, item.unit)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-gray-400 uppercase block">
                        Balance
                      </span>
                      <span
                        className={`text-xs font-black ${item.totalBalance <= 0
                          ? 'text-red-600'
                          : item.status === 'low'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                          }`}
                      >
                        {formatQuantityWithUnit(item.totalBalance, item.unit)}
                      </span>
                    </div>
                  </div>

                  {/* Delivery Log History */}
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                      Stock-In Log ({item.deliveryLog.length})
                    </span>
                    <div className="flex flex-col gap-1">
                      {item.deliveryLog.map((d) => (
                        <div
                          key={d.key}
                          className="flex items-center justify-between text-[11px] bg-white border border-gray-100 rounded-lg px-2.5 py-1.5"
                        >
                          <span className="font-bold text-gray-900">{d.formattedDate}</span>
                          <span className="font-bold text-emerald-700">
                            +{formatQuantityWithUnit(d.quantity, item.unit)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Low-stock Alert Threshold Control */}
                  <div className="flex items-center justify-between pt-1 border-t border-gray-200/70 text-[11px]">
                    {isEditingThreshold ? (
                      <div className="flex flex-wrap items-center gap-1.5 w-full">
                        <span className="text-gray-600 font-semibold">Alert below:</span>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          autoFocus
                          value={thresholdDraft}
                          onChange={(e) => setThresholdDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleSaveThreshold(item.itemName, item.unit);
                            } else if (e.key === 'Escape') {
                              setEditingThresholdKey(null);
                            }
                          }}
                          placeholder="e.g. 5"
                          className="w-20 px-2 py-1 text-xs font-bold bg-white border border-gray-300 rounded-lg outline-none focus:border-[#C0181A]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveThreshold(item.itemName, item.unit)}
                          className="px-2.5 py-1 bg-gray-900 text-white font-bold rounded-lg cursor-pointer touch-manipulation"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingThresholdKey(null)}
                          className="px-2 py-1 text-gray-500 hover:text-gray-800 font-semibold cursor-pointer touch-manipulation"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="text-gray-500 font-medium inline-flex items-center gap-1">
                          <Bell className="w-3 h-3 text-gray-400" />
                          {item.lowStockThreshold !== null
                            ? `Alert below ${formatQuantityWithUnit(item.lowStockThreshold, item.unit)}`
                            : 'No custom alert (auto ≤ 3d runway)'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingThresholdKey(item.key);
                            setThresholdDraft(
                              item.lowStockThreshold !== null ? String(item.lowStockThreshold) : ''
                            );
                          }}
                          className="text-gray-600 hover:text-[#C0181A] font-bold underline cursor-pointer"
                        >
                          {item.lowStockThreshold !== null ? 'Edit alert' : 'Set alert'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* New Delivery / Restock Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl border border-gray-200 shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-black text-gray-900">
                  {isRestockMode ? `Restock ${newItemName}` : 'New Stock Delivery'}
                </h3>
                <p className="text-[11px] text-gray-500 font-medium">
                  Adds into the same item row if already in this month, and logs the arrival date.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddDelivery} className="flex flex-col gap-3.5">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-bold text-gray-700">ITEM *</label>
                <input
                  type="text"
                  list="stock-item-suggestions"
                  placeholder="e.g. Sezwan"
                  value={newItemName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewItemName(val);
                    if (!categoryTouchedRef.current) {
                      const existingMatch = itemHealthSummaries.find(
                        (s) => s.itemName.trim().toLowerCase() === val.trim().toLowerCase()
                      );
                      if (existingMatch && existingMatch.category !== 'Other') {
                        setNewCategory(existingMatch.category);
                      } else {
                        const guessed = inferStockCategoryFromName(val);
                        if (guessed) setNewCategory(guessed);
                      }
                    }
                  }}
                  required
                  autoFocus={!isRestockMode}
                  className="w-full text-sm font-semibold px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-[#C0181A] outline-none"
                />
                <datalist id="stock-item-suggestions">
                  {existingItemNames.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>

              {/* Category Tag Selector Pills */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-bold text-gray-700">CATEGORY TAG *</label>
                <div className="flex flex-wrap gap-1.5">
                  {STOCK_CATEGORIES.map((cat) => {
                    const selected = newCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          categoryTouchedRef.current = true;
                          setNewCategory(cat);
                        }}
                        className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-all cursor-pointer touch-manipulation ${
                          selected
                            ? 'bg-gray-900 text-white border-gray-900 shadow-2xs'
                            : `${CATEGORY_BADGE_STYLES[cat]} hover:opacity-85`
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-gray-700">QUANTITY *</label>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    placeholder="e.g. 5"
                    value={newQty}
                    onChange={(e) => setNewQty(e.target.value)}
                    required
                    autoFocus={isRestockMode}
                    className="w-full text-sm font-semibold px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-[#C0181A] outline-none"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-gray-700">UNIT</label>
                  <input
                    type="text"
                    placeholder="e.g. packet"
                    value={newUnit}
                    onChange={(e) => setNewUnit(e.target.value)}
                    className="w-full text-sm font-semibold px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-[#C0181A] outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {QUICK_UNITS.map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setNewUnit(u)}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer ${newUnit === u
                      ? 'bg-gray-900 text-white border-gray-900'
                      : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
                      }`}
                  >
                    {u}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-gray-700">
                    Date Received *{' '}
                    <span className="text-[11px] font-normal text-gray-400">(dd/mm/yyyy)</span>
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type="text"
                      placeholder="dd/mm/yyyy"
                      value={newDateText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewDateText(val);
                        const parsed = parseDateMonthYearToIso(val);
                        if (parsed) setNewDate(parsed);
                      }}
                      required
                      className="w-full text-sm font-semibold pl-3 pr-9 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-[#C0181A] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const el = modalNativeDateRef.current as (HTMLInputElement & { showPicker?: () => void }) | null;
                        if (el?.showPicker) {
                          el.showPicker();
                        } else {
                          el?.click();
                        }
                      }}
                      className="absolute right-2.5 p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
                      title="Pick date from calendar"
                      aria-label="Pick date from calendar"
                    >
                      <Calendar className="w-4 h-4" />
                    </button>
                    <input
                      ref={modalNativeDateRef}
                      type="date"
                      value={newDate}
                      max={`${monthKey}-${String(daysInMonth).padStart(2, '0')}`}
                      onChange={(e) => {
                        if (e.target.value) {
                          setNewDate(e.target.value);
                          setNewDateText(formatDateInputDDMMYYYY(e.target.value));
                        }
                      }}
                      tabIndex={-1}
                      aria-hidden="true"
                      className="sr-only"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-gray-700">
                    Alert Below{' '}
                    <span className="text-[11px] font-normal text-gray-400">(Optional)</span>
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    placeholder="e.g. 3"
                    value={newThreshold}
                    onChange={(e) => setNewThreshold(e.target.value)}
                    className="w-full text-sm font-semibold px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:border-[#C0181A] outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-bold text-gray-600 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addingRow}
                  className="px-5 py-2.5 text-xs font-extrabold text-white bg-[#C0181A] hover:bg-[#A01416] rounded-xl shadow-xs transition-all cursor-pointer disabled:opacity-50"
                >
                  {addingRow ? 'Saving...' : isRestockMode ? 'Add Restock Row' : 'Add Delivery Row'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Persistent Offline / Failed Sync Retry Popup */}
      {syncFailure && !popupDismissed && unsavedKeys.size > 0 && (
        <div
          role="alertdialog"
          aria-live="assertive"
          aria-label="Failed to save stock sheet changes"
          className="fixed bottom-4 inset-x-3 sm:left-auto sm:right-5 sm:w-full sm:max-w-md z-50 bg-white border-2 border-red-300 rounded-2xl shadow-2xl p-4 flex flex-col gap-3"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-red-100 text-red-700 flex items-center justify-center shrink-0 mt-0.5">
                <AlertCircle className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h4 className="text-xs font-black text-gray-900">
                  Couldn&apos;t save {unsavedKeys.size}{' '}
                  {unsavedKeys.size === 1 ? 'change' : 'changes'} to server
                </h4>
                <p className="text-[11px] text-gray-600 font-medium mt-0.5 break-words">
                  {syncFailure.isAuthError
                    ? 'Your session expired. Log in again — your edits remain safely saved on this device.'
                    : syncFailure.message}
                </p>
                {!syncFailure.isAuthError && (
                  <p className="text-[10px] text-emerald-700 font-bold mt-1">
                    {syncFailure.isValidationError
                      ? 'Saved locally. Adjust the conflicting cell or discard.'
                      : 'Safely cached on this device — will auto-retry when back online.'}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPopupDismissed(true)}
              className="p-1 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100 cursor-pointer shrink-0"
              aria-label="Minimize retry popup"
              title="Minimize"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={handleDiscardUnsaved}
              disabled={retryingSave}
              className="px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-100 border border-gray-200 rounded-xl transition-colors cursor-pointer disabled:opacity-50 touch-manipulation"
            >
              Discard Unsaved
            </button>
            <button
              type="button"
              onClick={() => void flushPendingUsageUpdates(syncFailure.monthKey, true)}
              disabled={retryingSave}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-extrabold text-white bg-[#C0181A] hover:bg-[#A01416] rounded-xl shadow-xs transition-colors cursor-pointer disabled:opacity-50 touch-manipulation"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retryingSave ? 'animate-spin' : ''}`} />
              <span>{retryingSave ? 'Retrying...' : 'Retry Save'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
