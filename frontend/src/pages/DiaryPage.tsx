import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Coffee,
  Cookie,
  Copy,
  Loader2,
  Moon,
  Pencil,
  Pill,
  Pin,
  Plus,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  ApiError,
  copyDiaryDay,
  createFoodLog,
  deleteFoodLog,
  deleteSupplementStackItem,
  fetchBodyProfile,
  fetchDailyDiary,
  fetchFood,
  fetchSupplementStack,
  logSupplementStack,
  updateFoodLog,
  upsertSupplementStackItem,
} from '../api/client';
import type {
  BodyProfileOut,
  DailyDiaryOut,
  FoodDetail,
  FoodLogEntry,
  FoodLogUpdateInput,
  MealSlot,
  SupplementStackItem,
} from '../api/types';
import { BalanceSuggestionsModal } from '../components/BalanceSuggestionsModal';
import { FastingBanner } from '../components/FastingBanner';
import { FoodPickerModal } from '../components/FoodPickerModal';
import type { FoodPickerSelection } from '../components/FoodPickerModal';
import { FoodThumbnail } from '../components/FoodThumbnail';
import { FractionInput } from '../components/FractionInput';
import { MacroRings } from '../components/MacroRings';
import { MicroBreakdown } from '../components/MicroBreakdown';
import {
  computeScaledMacros,
  inferUnitOptionFromLabel,
  resolveBasisFactor,
  shiftIsoDate,
  todayIsoDate,
  unitOptionsForFood,
} from '../utils/units';

interface MealMeta {
  slot: MealSlot;
  label: string;
  icon: typeof Coffee;
}

const MEAL_SECTIONS: MealMeta[] = [
  { slot: 'breakfast', label: 'Breakfast', icon: Coffee },
  { slot: 'lunch', label: 'Lunch', icon: Sun },
  { slot: 'dinner', label: 'Dinner', icon: Moon },
  { slot: 'snack', label: 'Snacks', icon: Cookie },
];

const SUPPLEMENT_META: MealMeta = { slot: 'supplement', label: 'Supplements', icon: Pill };
const SLOT_OPTIONS: MealMeta[] = [...MEAL_SECTIONS, SUPPLEMENT_META];
const ALL_SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'supplement'];

function formatMacro(value: number): string {
  return value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, '');
}

function formatReadableDate(dateStr: string, today: string): string {
  if (dateStr === today) return 'Today';
  if (dateStr === shiftIsoDate(today, -1)) return 'Yesterday';
  if (dateStr === shiftIsoDate(today, 1)) return 'Tomorrow';
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

interface EditEntryModalProps {
  entry: FoodLogEntry | null;
  onClose: () => void;
  onSave: (logId: number, payload: FoodLogUpdateInput) => Promise<void>;
}

function EditEntryModal({ entry, onClose, onSave }: EditEntryModalProps) {
  const [mealSlot, setMealSlot] = useState<MealSlot>('breakfast');
  const [quantity, setQuantity] = useState<number>(1);
  const [unitKey, setUnitKey] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const foodId = entry?.food_id ?? null;

  const foodQuery = useQuery<FoodDetail>({
    queryKey: ['food-detail', foodId],
    queryFn: () => fetchFood(foodId!),
    enabled: entry !== null && foodId !== null,
    staleTime: 60_000,
  });

  const food = foodQuery.data ?? null;

  const unitOptions = useMemo(() => {
    return food ? unitOptionsForFood(food) : [];
  }, [food]);

  useEffect(() => {
    if (!entry) return;
    setMealSlot(entry.meal_slot);
    setQuantity(entry.quantity);
    setUnitKey('');
    setError(null);
    setSaving(false);
  }, [entry]);

  useEffect(() => {
    if (!entry || unitOptions.length === 0 || unitKey) return;
    const inferred = inferUnitOptionFromLabel(unitOptions, food, entry.unit_label);
    setUnitKey(inferred?.key ?? unitOptions[0].key);
  }, [entry, food, unitOptions, unitKey]);

  useEffect(() => {
    if (!entry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [entry, onClose]);

  if (!entry) {
    return null;
  }

  const activeUnit = unitOptions.find((opt) => opt.key === unitKey) ?? null;
  const resolved =
    food && activeUnit ? resolveBasisFactor(food, quantity, activeUnit) : null;
  const preview =
    food && resolved ? computeScaledMacros(food, resolved.basis_factor) : null;

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      const payload: FoodLogUpdateInput = { meal_slot: mealSlot };
      if (entry.food_id !== null && activeUnit && quantity > 0) {
        payload.quantity = quantity;
        payload.unit_type = activeUnit.unit_type;
        payload.portion_id = activeUnit.portion_id;
      }
      await onSave(entry.id, payload);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to update entry.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-zinc-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-entry-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex w-full flex-col overflow-hidden rounded-t-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-md sm:rounded-lg">
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
          <h2
            id="edit-entry-title"
            className="truncate pr-2 text-base font-semibold text-zinc-900 dark:text-zinc-100"
          >
            Edit Entry
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit dialog"
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-4 py-4">
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {entry.food_name_snapshot}
          </p>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="edit-meal-slot"
              className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
            >
              Meal Slot
            </label>
            <select
              id="edit-meal-slot"
              value={mealSlot}
              onChange={(e) => setMealSlot(e.target.value as MealSlot)}
              className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-500"
            >
              {SLOT_OPTIONS.map((m) => (
                <option key={m.slot} value={m.slot}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {entry.food_id === null ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300">
              The underlying food was removed. You can move this entry to another meal slot.
            </p>
          ) : foodQuery.isPending ? (
            <div className="flex items-center gap-2 py-3 text-xs text-zinc-500 dark:text-zinc-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
              <span>Loading food units…</span>
            </div>
          ) : foodQuery.isError ? (
            <p className="text-xs text-red-600 dark:text-red-400">
              Could not load unit options for this food.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-quantity"
                    className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                  >
                    Quantity
                  </label>
                  <FractionInput
                    id="edit-quantity"
                    value={quantity}
                    onChange={setQuantity}
                    showPresets
                    ariaLabel="Edit quantity"
                  />
                </div>
                <div>
                  <label
                    htmlFor="edit-unit"
                    className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                  >
                    Unit
                  </label>
                  <select
                    id="edit-unit"
                    value={activeUnit?.key ?? ''}
                    onChange={(e) => setUnitKey(e.target.value)}
                    className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-500"
                  >
                    {unitOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {preview && (
                <div className="tabular-nums flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950/70">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {Math.round(preview.calories_kcal).toLocaleString()} kcal
                  </span>
                  <span className="text-zinc-600 dark:text-zinc-400">
                    P {formatMacro(preview.protein_g)}g · C {formatMacro(preview.carbs_g)}g · F{' '}
                    {formatMacro(preview.fat_g)}g
                  </span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || (entry.food_id !== null && !foodQuery.isError && quantity <= 0)}
            onClick={() => void handleSave()}
            className="flex items-center gap-2 rounded-md bg-emerald-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>Save Changes</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface CopyYesterdayModalProps {
  isOpen: boolean;
  sourceDate: string;
  targetDate: string;
  onClose: () => void;
  onCopy: (slots?: MealSlot[]) => Promise<void>;
}

function CopyYesterdayModal({
  isOpen,
  sourceDate,
  targetDate,
  onClose,
  onCopy,
}: CopyYesterdayModalProps) {
  const [selectedSlots, setSelectedSlots] = useState<MealSlot[]>(ALL_SLOTS);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedSlots(ALL_SLOTS);
    setCopying(false);
    setError(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const toggleSlot = (slot: MealSlot) => {
    setSelectedSlots((prev) =>
      prev.includes(slot) ? prev.filter((s) => s !== slot) : [...prev, slot],
    );
  };

  const handleConfirm = async () => {
    if (selectedSlots.length === 0) return;
    setCopying(true);
    setError(null);
    try {
      await onCopy(selectedSlots.length === ALL_SLOTS.length ? undefined : selectedSlots);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to copy entries.'));
    } finally {
      setCopying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-zinc-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="copy-day-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full overflow-hidden rounded-t-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-sm sm:rounded-lg">
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
          <h2 id="copy-day-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Copy Yesterday
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close copy dialog"
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 px-4 py-4">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Copy logged entries from <span className="font-medium text-zinc-800 dark:text-zinc-200">{sourceDate}</span> to{' '}
            <span className="font-medium text-zinc-800 dark:text-zinc-200">{targetDate}</span>.
          </p>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            {SLOT_OPTIONS.map(({ slot, label, icon: Icon }) => {
              const active = selectedSlots.includes(slot);
              return (
                <button
                  key={slot}
                  type="button"
                  onClick={() => toggleSlot(slot)}
                  className={[
                    'flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium transition-colors',
                    active
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800',
                  ].join(' ')}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="flex-1 text-left">{label}</span>
                  {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={copying || selectedSlots.length === 0}
            onClick={() => void handleConfirm()}
            className="flex items-center gap-2 rounded-md bg-emerald-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {copying && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>Copy Meals</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function DiaryPage() {
  const queryClient = useQueryClient();
  const today = todayIsoDate();

  const [date, setDate] = useState<string>(today);
  const [pickerSlot, setPickerSlot] = useState<MealSlot | null>(null);
  const [pickerMode, setPickerMode] = useState<'log' | 'stack'>('log');
  const [stackOpen, setStackOpen] = useState(false);
  const [pinningFoodId, setPinningFoodId] = useState<number | null>(null);
  const [editingEntry, setEditingEntry] = useState<FoodLogEntry | null>(null);
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [copyingSlot, setCopyingSlot] = useState<MealSlot | null>(null);
  const [balanceOpen, setBalanceOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (!statusNotice) return;
    const timer = window.setTimeout(() => setStatusNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [statusNotice]);

  const diaryQuery = useQuery<DailyDiaryOut>({
    queryKey: ['diary', date],
    queryFn: () => fetchDailyDiary(date),
  });

  const supplementStackQuery = useQuery<SupplementStackItem[]>({
    queryKey: ['supplement-stack'],
    queryFn: fetchSupplementStack,
  });

  const bodyProfileQuery = useQuery<BodyProfileOut>({
    queryKey: ['body-profile'],
    queryFn: fetchBodyProfile,
    staleTime: 60_000,
  });
  const showFasting = bodyProfileQuery.data?.visible_metrics?.fasting !== false;

  const invalidateDiaryAndSummary = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['diary', date] }),
      queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['nutrition-stats'] }),
    ]);
  };

  const logStackMutation = useMutation({
    mutationFn: () => logSupplementStack({ log_date: date, skip_already_logged: true }),
    onSuccess: async (res) => {
      await invalidateDiaryAndSummary();
      if (res.logged_count === 0) {
        setStatusNotice({ kind: 'success', text: 'Daily stack already logged today.' });
      } else {
        const noun = res.logged_count === 1 ? 'supplement' : 'supplements';
        const suffix = res.skipped_count > 0 ? ` (${res.skipped_count} already logged)` : '';
        setStatusNotice({
          kind: 'success',
          text: `Logged ${res.logged_count} ${noun}${suffix}.`,
        });
      }
    },
    onError: (err) => {
      setStatusNotice({ kind: 'error', text: getErrorMessage(err, 'Failed to log daily stack.') });
    },
  });

  const removeStackItemMutation = useMutation({
    mutationFn: deleteSupplementStackItem,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['supplement-stack'] });
      setStatusNotice({ kind: 'success', text: 'Removed from daily stack.' });
    },
    onError: (err) => {
      setStatusNotice({
        kind: 'error',
        text: getErrorMessage(err, 'Failed to update daily stack.'),
      });
    },
  });

  const createMutation = useMutation({
    mutationFn: createFoodLog,
    onSuccess: async () => {
      await invalidateDiaryAndSummary();
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ logId, payload }: { logId: number; payload: FoodLogUpdateInput }) =>
      updateFoodLog(logId, payload),
    onSuccess: async () => {
      await invalidateDiaryAndSummary();
      setStatusNotice({ kind: 'success', text: 'Entry updated.' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteFoodLog,
    onMutate: async (logId: number) => {
      setPendingDeleteId(null);
      await queryClient.cancelQueries({ queryKey: ['diary', date] });
      const previous = queryClient.getQueryData<DailyDiaryOut>(['diary', date]);
      if (previous) {
        let removed: FoodLogEntry | undefined;
        for (const slot of ALL_SLOTS) {
          const found = previous.meals[slot].find((e) => e.id === logId);
          if (found) {
            removed = found;
            break;
          }
        }

        const nextMeals: Record<MealSlot, FoodLogEntry[]> = {
          breakfast: previous.meals.breakfast.filter((e) => e.id !== logId),
          lunch: previous.meals.lunch.filter((e) => e.id !== logId),
          dinner: previous.meals.dinner.filter((e) => e.id !== logId),
          snack: previous.meals.snack.filter((e) => e.id !== logId),
          supplement: (previous.meals.supplement ?? []).filter((e) => e.id !== logId),
        };

        if (removed) {
          queryClient.setQueryData<DailyDiaryOut>(['diary', date], {
            ...previous,
            entry_count: Math.max(previous.entry_count - 1, 0),
            meals: nextMeals,
            totals: {
              ...previous.totals,
              calories_kcal: Math.max(previous.totals.calories_kcal - removed.calories_kcal, 0),
              protein_g: Math.max(previous.totals.protein_g - removed.protein_g, 0),
              carbs_g: Math.max(previous.totals.carbs_g - removed.carbs_g, 0),
              fat_g: Math.max(previous.totals.fat_g - removed.fat_g, 0),
              fiber_g: Math.max(previous.totals.fiber_g - (removed.fiber_g ?? 0), 0),
              sugar_g: Math.max(previous.totals.sugar_g - (removed.sugar_g ?? 0), 0),
              added_sugar_g: Math.max(
                previous.totals.added_sugar_g - (removed.added_sugar_g ?? 0),
                0,
              ),
              saturated_fat_g: Math.max(
                previous.totals.saturated_fat_g - (removed.saturated_fat_g ?? 0),
                0,
              ),
              trans_fat_g: Math.max(previous.totals.trans_fat_g - (removed.trans_fat_g ?? 0), 0),
              cholesterol_mg: Math.max(
                previous.totals.cholesterol_mg - (removed.cholesterol_mg ?? 0),
                0,
              ),
              sodium_mg: Math.max(previous.totals.sodium_mg - (removed.sodium_mg ?? 0), 0),
            },
          });
        }
      }
      return { previous };
    },
    onError: (err, _logId, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['diary', date], context.previous);
      }
      setStatusNotice({ kind: 'error', text: getErrorMessage(err, 'Failed to delete entry.') });
    },
    onSettled: async () => {
      await invalidateDiaryAndSummary();
    },
  });

  const handlePickerSelect = async (selection: FoodPickerSelection) => {
    if (pickerMode === 'stack') {
      await upsertSupplementStackItem({
        food_id: selection.food.id,
        quantity: selection.quantity,
        unit_type: selection.unit_type,
        portion_id: selection.portion_id,
      });
      await queryClient.invalidateQueries({ queryKey: ['supplement-stack'] });
      setPickerSlot(null);
      setPickerMode('log');
      setStackOpen(true);
      setStatusNotice({ kind: 'success', text: `Pinned ${selection.food.name} to Daily Stack.` });
      return;
    }

    if (!pickerSlot) return;
    await createMutation.mutateAsync({
      log_date: date,
      meal_slot: pickerSlot,
      food_id: selection.food.id,
      quantity: selection.quantity,
      unit_type: selection.unit_type,
      portion_id: selection.portion_id,
    });
    setPickerSlot(null);
    setStatusNotice({ kind: 'success', text: `Added ${selection.food.name}.` });
  };

  const handleTogglePinSupplement = async (entry: FoodLogEntry, existing?: SupplementStackItem) => {
    if (entry.food_id === null || pinningFoodId !== null) return;
    setPinningFoodId(entry.food_id);
    try {
      if (existing) {
        await deleteSupplementStackItem(existing.id);
        await queryClient.invalidateQueries({ queryKey: ['supplement-stack'] });
        setStatusNotice({
          kind: 'success',
          text: `Unpinned ${entry.food_name_snapshot} from Daily Stack.`,
        });
      } else {
        const food = await queryClient.fetchQuery({
          queryKey: ['food-detail', entry.food_id],
          queryFn: () => fetchFood(entry.food_id!),
          staleTime: 60_000,
        });
        const unitOptions = unitOptionsForFood(food);
        const inferred = inferUnitOptionFromLabel(unitOptions, food, entry.unit_label);
        await upsertSupplementStackItem({
          food_id: entry.food_id,
          quantity: entry.quantity,
          unit_type: inferred?.unit_type ?? 'serving',
          portion_id: inferred?.portion_id ?? null,
        });
        await queryClient.invalidateQueries({ queryKey: ['supplement-stack'] });
        setStatusNotice({
          kind: 'success',
          text: `Pinned ${entry.food_name_snapshot} to Daily Stack.`,
        });
      }
    } catch (err) {
      setStatusNotice({
        kind: 'error',
        text: getErrorMessage(err, 'Could not update Daily Stack.'),
      });
    } finally {
      setPinningFoodId(null);
    }
  };

  const handleCopyYesterday = async (mealSlots?: MealSlot[]) => {
    const sourceDate = shiftIsoDate(date, -1);
    const result = await copyDiaryDay({
      source_date: sourceDate,
      target_date: date,
      meal_slots: mealSlots,
    });
    await invalidateDiaryAndSummary();
    if (result.copied_count === 0) {
      setStatusNotice({ kind: 'error', text: 'No entries found on yesterday to copy.' });
    } else {
      const noun = result.copied_count === 1 ? 'entry' : 'entries';
      setStatusNotice({ kind: 'success', text: `Copied ${result.copied_count} ${noun}.` });
    }
  };

  const handleCopySlotYesterday = async (slot: MealSlot, label: string) => {
    if (copyingSlot !== null) return;
    setCopyingSlot(slot);
    try {
      const result = await copyDiaryDay({
        source_date: shiftIsoDate(date, -1),
        target_date: date,
        meal_slots: [slot],
      });
      await invalidateDiaryAndSummary();
      if (result.copied_count === 0) {
        setStatusNotice({
          kind: 'error',
          text: `No ${label} entries found on yesterday to copy.`,
        });
      } else {
        const noun = result.copied_count === 1 ? 'entry' : 'entries';
        setStatusNotice({
          kind: 'success',
          text: `Copied ${result.copied_count} ${noun} to ${label}.`,
        });
      }
    } catch (err) {
      setStatusNotice({
        kind: 'error',
        text: getErrorMessage(err, `Failed to copy ${label.toLowerCase()} from yesterday.`),
      });
    } finally {
      setCopyingSlot(null);
    }
  };

  const handleDateInput = (next: string) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(next)) {
      setDate(next);
      setPendingDeleteId(null);
    }
  };

  const diary = diaryQuery.data;
  const yesterday = shiftIsoDate(date, -1);
  const stackItems = supplementStackQuery.data ?? [];
  const stackByFoodId = useMemo(() => {
    const map = new Map<number, SupplementStackItem>();
    for (const item of stackItems) {
      map.set(item.food_id, item);
    }
    return map;
  }, [stackItems]);
  const supplementEntries = diary?.meals.supplement ?? [];
  const loggedSupplementFoodIds = useMemo(() => {
    const ids = new Set<number>();
    for (const entry of supplementEntries) {
      if (entry.food_id !== null) ids.add(entry.food_id);
    }
    return ids;
  }, [supplementEntries]);
  const unloggedStackCount = stackItems.filter(
    (item) => !loggedSupplementFoodIds.has(item.food_id),
  ).length;
  const supplementCalories = supplementEntries.reduce((sum, e) => sum + e.calories_kcal, 0);
  const pickerLabel =
    SLOT_OPTIONS.find((m) => m.slot === pickerSlot)?.label ?? 'Diary';
  const pickerTitle =
    pickerMode === 'stack'
      ? 'Add to Daily Stack'
      : pickerSlot === 'supplement'
        ? 'Add Supplement'
        : `Add to ${pickerLabel}`;
  const pickerSubmitLabel =
    pickerMode === 'stack'
      ? 'Save to Daily Stack'
      : pickerSlot === 'supplement'
        ? 'Add to Supplements'
        : `Add to ${pickerLabel}`;
  const defaultMealSlot: MealSlot = useMemo(() => {
    if (!diary) return 'snack';
    const order: MealSlot[] = ['lunch', 'dinner', 'snack', 'breakfast'];
    for (const slot of order) {
      if ((diary.meals[slot] ?? []).length === 0) {
        return slot;
      }
    }
    return 'snack';
  }, [diary]);

  return (
    <div className="space-y-5">
      {/* Header & Date Navigation */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Diary
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {formatReadableDate(date, today)} · {date}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {date !== today && (
            <button
              type="button"
              onClick={() => {
                setDate(today);
                setPendingDeleteId(null);
              }}
              className="rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              Today
            </button>
          )}

          <div className="flex items-center rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => {
                setDate((d) => shiftIsoDate(d, -1));
                setPendingDeleteId(null);
              }}
              aria-label="Previous day"
              className="p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <label className="relative flex cursor-pointer items-center gap-1.5 border-x border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-800 dark:border-zinc-800 dark:text-zinc-200">
              <Calendar className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
              <input
                type="date"
                value={date}
                onChange={(e) => handleDateInput(e.target.value)}
                aria-label="Select diary date"
                className="tabular-nums bg-transparent text-xs font-medium text-zinc-900 dark:text-zinc-100"
              />
            </label>

            <button
              type="button"
              onClick={() => {
                setDate((d) => shiftIsoDate(d, 1));
                setPendingDeleteId(null);
              }}
              aria-label="Next day"
              className="p-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Feedback Banner */}
      {statusNotice && (
        <div
          role={statusNotice.kind === 'error' ? 'alert' : 'status'}
          className={[
            'flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs font-medium',
            statusNotice.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300',
          ].join(' ')}
        >
          <span>{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            aria-label="Dismiss message"
            className="opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Loading / Error State */}
      {diaryQuery.isPending ? (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white py-16 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
          <span>Loading diary…</span>
        </div>
      ) : diaryQuery.isError || !diary ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{getErrorMessage(diaryQuery.error, 'Could not load daily diary.')}</span>
          </div>
          <button
            type="button"
            onClick={() => void diaryQuery.refetch()}
            className="shrink-0 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:bg-zinc-900 dark:text-red-300"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Summary Card */}
          <section className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Daily Summary
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBalanceOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Balance Day</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCopyModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Yesterday</span>
                </button>
              </div>
            </div>

            <MacroRings totals={diary.totals} goals={diary.goals} />
          </section>

          {/* Optional Fasting Banner */}
          {showFasting && <FastingBanner date={date} />}

          {/* Expandable Micronutrients */}
          <MicroBreakdown
            micronutrients={diary.micronutrients}
            totalEntries={diary.entry_count}
            driBasis={diary.dri_basis}
            driLabel={diary.dri_label}
          />

          {/* Meal Sections */}
          <div className="space-y-4">
            {MEAL_SECTIONS.map(({ slot, label, icon: Icon }) => {
              const entries = diary.meals[slot] ?? [];
              const isNetCarbs = diary.goals.carb_mode === 'net';
              const mealCalories = entries.reduce((sum, e) => sum + e.calories_kcal, 0);
              const mealProtein = entries.reduce((sum, e) => sum + e.protein_g, 0);
              const mealCarbs = entries.reduce(
                (sum, e) => sum + (isNetCarbs ? e.net_carbs_g : e.carbs_g),
                0,
              );
              const mealFat = entries.reduce((sum, e) => sum + e.fat_g, 0);

              return (
                <section
                  key={slot}
                  className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
                >
                  {/* Meal Header */}
                  <div className="flex items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/40">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {label}
                        </h3>
                        <p className="tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                          {entries.length > 0 ? (
                            <>
                              {Math.round(mealCalories).toLocaleString()} kcal · P{' '}
                              {formatMacro(mealProtein)}g · {isNetCarbs ? 'NC' : 'C'}{' '}
                              {formatMacro(mealCarbs)}g · F {formatMacro(mealFat)}g
                            </>
                          ) : (
                            '0 kcal'
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={copyingSlot !== null}
                        onClick={() => void handleCopySlotYesterday(slot, label)}
                        title={`Copy ${label} from yesterday`}
                        aria-label={`Copy ${label} from yesterday`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                      >
                        {copyingSlot === slot ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span className="hidden sm:inline">Copy Yesterday</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setPickerMode('log');
                          setPickerSlot(slot);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Food</span>
                      </button>
                    </div>
                  </div>

                  {/* Meal Entries */}
                  {entries.length === 0 ? (
                    <div className="px-4 py-5 text-center text-xs text-zinc-400 dark:text-zinc-500">
                      No foods logged for {label.toLowerCase()}.
                    </div>
                  ) : (
                    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                      {entries.map((entry) => {
                        const confirmingDelete = pendingDeleteId === entry.id;
                        return (
                          <li
                            key={entry.id}
                            className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                          >
                            {entry.image_url && (
                              <FoodThumbnail
                                imageUrl={entry.image_url}
                                alt={entry.food_name_snapshot}
                                size="sm"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                                {entry.food_name_snapshot}
                              </p>
                              <p className="tabular-nums text-xs text-zinc-500 dark:text-zinc-400">
                                {entry.unit_label}
                                {entry.resolved_grams !== null &&
                                  !entry.unit_label.endsWith(' g') && (
                                    <span> ({Math.round(entry.resolved_grams)} g)</span>
                                  )}
                                <span className="mx-1.5 text-zinc-300 dark:text-zinc-700">·</span>
                                P {formatMacro(entry.protein_g)} ·{' '}
                                {isNetCarbs
                                  ? `NC ${formatMacro(entry.net_carbs_g)}`
                                  : `C ${formatMacro(entry.carbs_g)}`}{' '}
                                · F {formatMacro(entry.fat_g)}
                              </p>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <span className="tabular-nums text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {Math.round(entry.calories_kcal).toLocaleString()}
                              </span>

                              {confirmingDelete ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => deleteMutation.mutate(entry.id)}
                                    className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-red-700"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteId(null)}
                                    className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingEntry(entry)}
                                    aria-label={`Edit ${entry.food_name_snapshot}`}
                                    className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteId(entry.id)}
                                    aria-label={`Delete ${entry.food_name_snapshot}`}
                                    className="rounded-md p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })}

            {/* Supplements Section */}
            {supplementEntries.length === 0 && stackItems.length === 0 ? (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                    <Pill className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Supplements
                    </h3>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Track daily vitamins &amp; minerals
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPickerMode('log');
                    setPickerSlot('supplement');
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Supplement</span>
                </button>
              </section>
            ) : (
              <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/40">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                      <Pill className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        Supplements
                      </h3>
                      <p className="tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                        {supplementEntries.length} logged
                        {supplementCalories > 0 && (
                          <span> · {Math.round(supplementCalories).toLocaleString()} kcal</span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {stackItems.length > 0 &&
                      (unloggedStackCount > 0 ? (
                        <button
                          type="button"
                          disabled={logStackMutation.isPending}
                          onClick={() => logStackMutation.mutate()}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {logStackMutation.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                          <span>Log Daily Stack ({unloggedStackCount})</span>
                        </button>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300">
                          <Check className="h-3 w-3" />
                          <span>Stack Logged</span>
                        </span>
                      ))}

                    <button
                      type="button"
                      onClick={() => setStackOpen((prev) => !prev)}
                      aria-expanded={stackOpen}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <Pin className="h-3 w-3" />
                      <span>Daily Stack ({stackItems.length})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setPickerMode('log');
                        setPickerSlot('supplement');
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                </div>

                {/* Collapsible Daily Stack Panel */}
                {stackOpen && (
                  <div className="border-b border-zinc-200 bg-zinc-50/50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/50">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Pinned daily stack items
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setPickerMode('stack');
                          setPickerSlot('supplement');
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      >
                        <Plus className="h-3 w-3" />
                        <span>Add to Stack</span>
                      </button>
                    </div>

                    {stackItems.length === 0 ? (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Pin supplements you take daily for one-tap logging.
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {stackItems.map((item) => (
                          <li
                            key={item.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                                {item.food_name}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1">
                                <span className="tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {item.unit_label}
                                </span>
                                {item.top_nutrients.map((nut) => (
                                  <span
                                    key={nut}
                                    className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-px text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400"
                                  >
                                    {nut}
                                  </span>
                                ))}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={removeStackItemMutation.isPending}
                              onClick={() => removeStackItemMutation.mutate(item.id)}
                              aria-label={`Remove ${item.food_name} from daily stack`}
                              className="rounded-md p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Logged Supplement Entries */}
                {supplementEntries.length === 0 ? (
                  <div className="px-4 py-4 text-center text-xs text-zinc-400 dark:text-zinc-500">
                    No supplements logged yet today.
                  </div>
                ) : (
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {supplementEntries.map((entry) => {
                      const confirmingDelete = pendingDeleteId === entry.id;
                      const pinnedItem =
                        entry.food_id !== null ? stackByFoodId.get(entry.food_id) : undefined;
                      const microCount = Object.keys(entry.micronutrients ?? {}).length;
                      const isPinning = entry.food_id !== null && pinningFoodId === entry.food_id;

                      return (
                        <li
                          key={entry.id}
                          className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                        >
                          {entry.image_url && (
                            <FoodThumbnail
                              imageUrl={entry.image_url}
                              alt={entry.food_name_snapshot}
                              size="sm"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                              {entry.food_name_snapshot}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                              <span className="tabular-nums">{entry.unit_label}</span>
                              {microCount > 0 && (
                                <span className="tabular-nums rounded border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300">
                                  {microCount} {microCount === 1 ? 'nutrient' : 'nutrients'}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            {entry.calories_kcal > 0 && (
                              <span className="tabular-nums text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {Math.round(entry.calories_kcal).toLocaleString()}
                              </span>
                            )}

                            {confirmingDelete ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => deleteMutation.mutate(entry.id)}
                                  className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-red-700"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteId(null)}
                                  className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-0.5">
                                {entry.food_id !== null && (
                                  <button
                                    type="button"
                                    disabled={isPinning}
                                    onClick={() =>
                                      void handleTogglePinSupplement(entry, pinnedItem)
                                    }
                                    title={
                                      pinnedItem
                                        ? 'Unpin from Daily Stack'
                                        : 'Pin to Daily Stack'
                                    }
                                    aria-label={
                                      pinnedItem
                                        ? `Unpin ${entry.food_name_snapshot} from daily stack`
                                        : `Pin ${entry.food_name_snapshot} to daily stack`
                                    }
                                    className={[
                                      'rounded-md p-1.5 transition-colors disabled:opacity-50',
                                      pinnedItem
                                        ? 'text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/50'
                                        : 'text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                                    ].join(' ')}
                                  >
                                    {isPinning ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Pin className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setEditingEntry(entry)}
                                  aria-label={`Edit ${entry.food_name_snapshot}`}
                                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteId(entry.id)}
                                  aria-label={`Delete ${entry.food_name_snapshot}`}
                                  className="rounded-md p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}
          </div>
        </>
      )}

      {/* Food Picker Modal */}
      <FoodPickerModal
        isOpen={pickerSlot !== null}
        onClose={() => {
          setPickerSlot(null);
          setPickerMode('log');
        }}
        title={pickerTitle}
        submitLabel={pickerSubmitLabel}
        onSelect={handlePickerSelect}
      />

      {/* Edit Entry Modal */}
      <EditEntryModal
        entry={editingEntry}
        onClose={() => setEditingEntry(null)}
        onSave={async (logId, payload) => {
          await updateMutation.mutateAsync({ logId, payload });
        }}
      />

      {/* Copy Yesterday Modal */}
      <CopyYesterdayModal
        isOpen={copyModalOpen}
        sourceDate={yesterday}
        targetDate={date}
        onClose={() => setCopyModalOpen(false)}
        onCopy={handleCopyYesterday}
      />

      {/* Balance Day Suggestions Modal */}
      <BalanceSuggestionsModal
        isOpen={balanceOpen}
        onClose={() => setBalanceOpen(false)}
        date={date}
        defaultMealSlot={defaultMealSlot}
      />
    </div>
  );
}
