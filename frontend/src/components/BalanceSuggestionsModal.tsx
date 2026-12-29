import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChefHat,
  Check,
  Loader2,
  Plus,
  Sparkles,
  Timer,
  Wand2,
  X,
} from 'lucide-react';
import {
  ApiError,
  createFood,
  createFoodLog,
  createRecipe,
  fetchAiMealSuggestions,
  fetchDailySuggestions,
  fetchFastingSummary,
} from '../api/client';
import type {
  AiMealIdea,
  AiMealIdeaItem,
  DailySuggestionsOut,
  FastingSummary,
  FoodSuggestionItem,
  MealSlot,
  SuggestionFocus,
  UnitType,
} from '../api/types';
import { useAuth } from '../context/AuthContext';
import { sourceBadgeMeta } from '../utils/units';
import { FoodThumbnail } from './FoodThumbnail';

export interface BalanceSuggestionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  defaultMealSlot: MealSlot;
}

type ModalMode = 'picks' | 'ai';

type MatchedAiMealIdeaItem = AiMealIdeaItem & {
  matched_food_id: number;
  recommended_quantity: number;
  unit_type: UnitType;
};

const FOCUS_OPTIONS: Array<{ value: SuggestionFocus; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'protein', label: 'Protein' },
  { value: 'fiber', label: 'Fiber' },
  { value: 'carbs', label: 'Carbs' },
  { value: 'balanced', label: 'Balanced' },
];

const MEAL_OPTIONS: Array<{ value: MealSlot; label: string }> = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snack', label: 'Snack' },
];

function formatMacro(val: number): string {
  return val >= 100 ? Math.round(val).toString() : val.toFixed(1).replace(/\.0$/, '');
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

function isMatchedAiItem(ing: AiMealIdeaItem): ing is MatchedAiMealIdeaItem {
  return (
    ing.matched_food_id !== null &&
    ing.recommended_quantity != null &&
    ing.recommended_quantity > 0 &&
    ing.unit_type != null
  );
}

function mealSlotCategory(slot: MealSlot): string {
  return MEAL_OPTIONS.find((opt) => opt.value === slot)?.label ?? 'Dinner';
}

function reasonPillClass(reason: string): string {
  const lower = reason.toLowerCase();
  if (lower.includes('protein') || lower.includes('lean') || lower.includes('low fat')) {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-300';
  }
  if (lower.includes('fiber') || lower.includes('carb') || lower.includes('micronutrient')) {
    return 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-300';
  }
  return 'border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300';
}

function shortMicroName(name: string): string {
  return name.replace(/^Vitamin\s+/i, 'Vit ');
}

function remainingPillClass(value: number, isLimit: boolean): string {
  if (value <= 0) {
    if (isLimit) {
      return 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300';
    }
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300';
  }
  if (isLimit && value <= 15) {
    return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300';
  }
  return 'border-zinc-200 bg-zinc-50 text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200';
}

export function BalanceSuggestionsModal({
  isOpen,
  onClose,
  date,
  defaultMealSlot,
}: BalanceSuggestionsModalProps) {
  const queryClient = useQueryClient();
  const { config } = useAuth();

  const [focus, setFocus] = useState<SuggestionFocus>('auto');
  const [mealSlot, setMealSlot] = useState<MealSlot>(defaultMealSlot);
  const [mode, setMode] = useState<ModalMode>('picks');

  const [loggingFoodId, setLoggingFoodId] = useState<number | null>(null);
  const [loggedIds, setLoggedIds] = useState<Record<number, boolean>>({});
  const [logError, setLogError] = useState<string | null>(null);

  const [preferences, setPreferences] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiIdeas, setAiIdeas] = useState<AiMealIdea[] | null>(null);

  const [busyAiKey, setBusyAiKey] = useState<string | null>(null);
  const [loggedAiItems, setLoggedAiItems] = useState<Record<string, boolean>>({});
  const [allLoggedIdeas, setAllLoggedIdeas] = useState<Record<number, boolean>>({});
  const [quickLoggedIdeas, setQuickLoggedIdeas] = useState<Record<number, boolean>>({});
  const [savedRecipeIds, setSavedRecipeIds] = useState<Record<number, number>>({});

  const resetAiActionState = () => {
    setBusyAiKey(null);
    setLoggedAiItems({});
    setAllLoggedIdeas({});
    setQuickLoggedIdeas({});
    setSavedRecipeIds({});
  };

  useEffect(() => {
    if (!isOpen) return;
    setMealSlot(defaultMealSlot);
    setMode('picks');
    setLoggingFoodId(null);
    setLoggedIds({});
    setLogError(null);
    setAiError(null);
    resetAiActionState();
  }, [isOpen, defaultMealSlot]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const suggestionsQuery = useQuery<DailySuggestionsOut>({
    queryKey: ['diary-suggestions', date, focus],
    queryFn: () => fetchDailySuggestions({ date, focus, limit: 12 }),
    enabled: isOpen,
    staleTime: 15_000,
  });

  const fastingQuery = useQuery<FastingSummary>({
    queryKey: ['fasting'],
    queryFn: () => fetchFastingSummary(30),
    enabled: isOpen,
    staleTime: 30_000,
  });

  const data = suggestionsQuery.data;
  const activeFast = fastingQuery.data?.active_fast ?? null;
  const geminiEnabled = Boolean(data?.gemini_enabled ?? config?.gemini_enabled);
  const isNetCarbs = data?.carb_mode === 'net';

  const formatElapsedHours = (hours: number): string => {
    const totalMinutes = Math.max(0, Math.round(hours * 60));
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${h}h ${m}m`;
  };

  if (!isOpen) {
    return null;
  }

  const invalidateAfterLog = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['diary', date] }),
      queryClient.invalidateQueries({ queryKey: ['diary-suggestions', date] }),
      queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
    ]);
  };

  const handleLogSuggestion = async (item: FoodSuggestionItem) => {
    if (loggingFoodId !== null || busyAiKey !== null) return;
    setLoggingFoodId(item.food_id);
    setLogError(null);
    try {
      await createFoodLog({
        log_date: date,
        meal_slot: mealSlot,
        food_id: item.food_id,
        quantity: item.recommended_quantity,
        unit_type: item.unit_type,
        portion_id: item.portion_id,
      });
      setLoggedIds((prev) => ({ ...prev, [item.food_id]: true }));
      await invalidateAfterLog();
    } catch (err) {
      setLogError(getErrorMessage(err, `Could not log ${item.name}.`));
    } finally {
      setLoggingFoodId(null);
    }
  };

  const handleGenerateAiIdeas = async () => {
    if (aiLoading) return;
    setAiLoading(true);
    setAiError(null);
    setLogError(null);
    try {
      const result = await fetchAiMealSuggestions({
        date,
        focus,
        preferences: preferences.trim() || null,
      });
      setAiIdeas(result.ideas);
      resetAiActionState();
    } catch (err) {
      setAiError(getErrorMessage(err, 'Could not generate AI meal ideas.'));
    } finally {
      setAiLoading(false);
    }
  };

  const handleLogAiIngredient = async (
    ideaIdx: number,
    ingIdx: number,
    ing: MatchedAiMealIdeaItem,
  ) => {
    const key = `ing-${ideaIdx}-${ingIdx}`;
    if (busyAiKey !== null || loggingFoodId !== null) return;
    setBusyAiKey(key);
    setLogError(null);
    try {
      await createFoodLog({
        log_date: date,
        meal_slot: mealSlot,
        food_id: ing.matched_food_id,
        quantity: ing.recommended_quantity,
        unit_type: ing.unit_type,
        portion_id: ing.portion_id ?? null,
      });
      setLoggedAiItems((prev) => ({ ...prev, [`${ideaIdx}-${ingIdx}`]: true }));
      await invalidateAfterLog();
    } catch (err) {
      setLogError(getErrorMessage(err, `Could not log ${ing.matched_food_name ?? ing.name}.`));
    } finally {
      setBusyAiKey(null);
    }
  };

  const handleLogAllIngredients = async (
    ideaIdx: number,
    matchedEntries: Array<{ ingIdx: number; item: MatchedAiMealIdeaItem }>,
  ) => {
    if (matchedEntries.length === 0 || busyAiKey !== null || loggingFoodId !== null) return;
    setBusyAiKey(`all-${ideaIdx}`);
    setLogError(null);
    const newlyLogged: Record<string, boolean> = {};
    try {
      for (const { ingIdx, item } of matchedEntries) {
        await createFoodLog({
          log_date: date,
          meal_slot: mealSlot,
          food_id: item.matched_food_id,
          quantity: item.recommended_quantity,
          unit_type: item.unit_type,
          portion_id: item.portion_id ?? null,
        });
        newlyLogged[`${ideaIdx}-${ingIdx}`] = true;
      }
      setLoggedAiItems((prev) => ({ ...prev, ...newlyLogged }));
      setAllLoggedIdeas((prev) => ({ ...prev, [ideaIdx]: true }));
      await invalidateAfterLog();
    } catch (err) {
      if (Object.keys(newlyLogged).length > 0) {
        setLoggedAiItems((prev) => ({ ...prev, ...newlyLogged }));
        await invalidateAfterLog();
      }
      setLogError(getErrorMessage(err, 'Could not log all ingredients.'));
    } finally {
      setBusyAiKey(null);
    }
  };

  const handleQuickLogDish = async (ideaIdx: number, idea: AiMealIdea) => {
    if (busyAiKey !== null || loggingFoodId !== null) return;
    setBusyAiKey(`quick-${ideaIdx}`);
    setLogError(null);
    try {
      const fiber = Math.max(0, idea.estimated_fiber_g);
      const carbs = Math.max(
        0,
        isNetCarbs ? idea.estimated_carbs_g + fiber : idea.estimated_carbs_g,
      );
      const created = await createFood({
        name: idea.title,
        source: 'custom',
        basis_unit: 'serving',
        basis_amount: 1,
        serving_description: '1 serving',
        calories_kcal: Math.max(0, idea.estimated_calories_kcal),
        protein_g: Math.max(0, idea.estimated_protein_g),
        carbs_g: carbs,
        fat_g: Math.max(0, idea.estimated_fat_g),
        fiber_g: fiber,
      });
      await createFoodLog({
        log_date: date,
        meal_slot: mealSlot,
        food_id: created.id,
        quantity: 1,
        unit_type: 'serving',
        portion_id: null,
      });
      setQuickLoggedIdeas((prev) => ({ ...prev, [ideaIdx]: true }));
      await Promise.all([
        invalidateAfterLog(),
        queryClient.invalidateQueries({ queryKey: ['food-search'] }),
      ]);
    } catch (err) {
      setLogError(getErrorMessage(err, `Could not quick-log ${idea.title}.`));
    } finally {
      setBusyAiKey(null);
    }
  };

  const handleSaveAsRecipe = async (
    ideaIdx: number,
    idea: AiMealIdea,
    matchedEntries: Array<{ ingIdx: number; item: MatchedAiMealIdeaItem }>,
  ) => {
    if (matchedEntries.length === 0 || busyAiKey !== null || loggingFoodId !== null) return;
    setBusyAiKey(`recipe-${ideaIdx}`);
    setLogError(null);
    try {
      const created = await createRecipe({
        name: idea.title,
        category: mealSlotCategory(idea.meal_slot),
        servings_yield: 1,
        instructions: idea.summary,
        ingredients: matchedEntries.map(({ item }) => ({
          ingredient_food_id: item.matched_food_id,
          quantity: item.recommended_quantity,
          unit_type: item.unit_type,
          portion_id: item.portion_id ?? null,
        })),
      });
      setSavedRecipeIds((prev) => ({ ...prev, [ideaIdx]: created.id }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recipes'] }),
        queryClient.invalidateQueries({ queryKey: ['food-search'] }),
      ]);
    } catch (err) {
      setLogError(getErrorMessage(err, `Could not save ${idea.title} as a recipe.`));
    } finally {
      setBusyAiKey(null);
    }
  };

  const remainingMetrics = data
    ? [
        {
          key: 'kcal',
          label: 'Kcal',
          value: Math.round(data.remaining.calories_kcal),
          unit: '',
          isLimit: true,
        },
        {
          key: 'protein',
          label: 'Protein',
          value: data.remaining.protein_g,
          unit: 'g',
          isLimit: false,
        },
        {
          key: 'carbs',
          label: isNetCarbs ? 'Net Carbs' : 'Carbs',
          value: data.remaining.carbs_g,
          unit: 'g',
          isLimit: true,
        },
        {
          key: 'fat',
          label: 'Fat',
          value: data.remaining.fat_g,
          unit: 'g',
          isLimit: true,
        },
        {
          key: 'fiber',
          label: 'Fiber',
          value: data.remaining.fiber_g,
          unit: 'g',
          isLimit: false,
        },
      ]
    : [];

  const anyActionBusy = busyAiKey !== null || loggingFoodId !== null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-zinc-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="balance-suggestions-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-2xl sm:rounded-lg">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2
              id="balance-suggestions-title"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              Balance Your Day
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <span>Log to:</span>
              <select
                value={mealSlot}
                onChange={(e) => setMealSlot(e.target.value as MealSlot)}
                aria-label="Target meal slot"
                className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs font-medium text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-500"
              >
                {MEAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close suggestions"
              className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Summary & Controls */}
        <div className="space-y-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          {activeFast && (
            <div className="flex items-start gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
              <Timer className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
              <span className="tabular-nums">
                Active fast in progress ({formatElapsedHours(activeFast.elapsed_hours)} /{' '}
                {activeFast.target_hours}h) — use these ideas when you&apos;re ready to break your
                fast.
              </span>
            </div>
          )}

          {/* Remaining Targets Strip */}
          {data && (
            <div className="flex flex-wrap gap-1.5">
              {remainingMetrics.map((metric) => {
                const formatted =
                  metric.key === 'kcal'
                    ? `${Math.abs(metric.value).toLocaleString()}`
                    : `${formatMacro(Math.abs(metric.value))}${metric.unit}`;
                const suffix =
                  metric.value < 0
                    ? ' over'
                    : metric.value === 0
                      ? ' met'
                      : ' left';

                return (
                  <span
                    key={metric.key}
                    className={`tabular-nums inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium ${remainingPillClass(metric.value, metric.isLimit)}`}
                  >
                    <span className="opacity-75">{metric.label}:</span>
                    <span className="font-semibold">
                      {metric.value === 0 && !metric.isLimit ? 'Met' : `${formatted}${suffix}`}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

          {/* Highlights & Low Micronutrients */}
          {data && (data.highlights.length > 0 || data.low_micronutrients.length > 0) && (
            <div className="space-y-1.5">
              {data.highlights.length > 0 && (
                <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
                  {data.highlights.map((text, idx) => (
                    <li key={idx} className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                      <span>{text}</span>
                    </li>
                  ))}
                </ul>
              )}
              {data.low_micronutrients.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Low today:
                  </span>
                  {data.low_micronutrients.map((micro) => (
                    <span
                      key={micro.key}
                      className="tabular-nums rounded border border-amber-200 bg-amber-50/70 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300"
                    >
                      {shortMicroName(micro.name)} {Math.round(micro.percent_dv)}%
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Focus Pills */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Suggestion focus"
            >
              {FOCUS_OPTIONS.map((opt) => {
                const active = focus === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFocus(opt.value)}
                    className={[
                      'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-600'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {geminiEnabled && (
              <div
                className="inline-flex rounded-md border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-950"
                role="tablist"
                aria-label="Suggestion mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'picks'}
                  onClick={() => setMode('picks')}
                  className={[
                    'rounded-sm px-2.5 py-1 text-xs font-medium transition-colors',
                    mode === 'picks'
                      ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                  ].join(' ')}
                >
                  Smart Picks
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'ai'}
                  onClick={() => setMode('ai')}
                  className={[
                    'inline-flex items-center gap-1 rounded-sm px-2.5 py-1 text-xs font-medium transition-colors',
                    mode === 'ai'
                      ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                  ].join(' ')}
                >
                  <Wand2 className="h-3 w-3" />
                  <span>AI Meal Ideas</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="min-h-[260px] flex-1 overflow-y-auto px-4 py-3">
          {logError && (
            <div
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{logError}</span>
            </div>
          )}

          {mode === 'picks' || !geminiEnabled ? (
            suggestionsQuery.isPending ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500 dark:text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                <span>Finding foods to balance your day…</span>
              </div>
            ) : suggestionsQuery.isError ? (
              <div className="flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{getErrorMessage(suggestionsQuery.error, 'Could not load suggestions.')}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void suggestionsQuery.refetch()}
                  className="shrink-0 rounded border border-red-300 bg-white px-2 py-1 font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:bg-zinc-900 dark:text-red-300"
                >
                  Retry
                </button>
              </div>
            ) : (data?.suggestions ?? []).length === 0 ? (
              <p className="py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No food suggestions available right now. Try switching focus or adding foods.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {(data?.suggestions ?? []).map((item) => {
                  const badge = sourceBadgeMeta(item.source);
                  const isLogging = loggingFoodId === item.food_id;
                  const wasLogged = Boolean(loggedIds[item.food_id]);

                  return (
                    <li
                      key={item.food_id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950/50"
                    >
                      {item.image_url && (
                        <FoodThumbnail
                          imageUrl={item.image_url}
                          alt={item.name}
                          size="sm"
                          kind={item.source === 'recipe' ? 'recipe' : 'food'}
                          className="mt-0.5"
                        />
                      )}

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="line-clamp-2 break-words text-sm font-medium leading-snug text-zinc-900 dark:text-zinc-100">
                          {item.name}
                        </p>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          {item.owner_name ? (
                            <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/60 dark:text-indigo-300">
                              Shared · {item.owner_name}
                            </span>
                          ) : item.in_user_library && item.source === 'recipe' ? (
                            <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300">
                              Your recipe
                            </span>
                          ) : null}
                          {item.reasons.map((reason, idx) => (
                            <span
                              key={idx}
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${reasonPillClass(reason)}`}
                            >
                              {reason}
                            </span>
                          ))}
                        </div>

                        <p className="tabular-nums text-xs text-zinc-500 dark:text-zinc-400">
                          <span className="font-medium text-zinc-700 dark:text-zinc-300">
                            {item.unit_label}
                          </span>
                          <span className="mx-1.5 text-zinc-300 dark:text-zinc-700">·</span>
                          {Math.round(item.calories_kcal)} kcal · P {formatMacro(item.protein_g)} ·{' '}
                          {isNetCarbs
                            ? `NC ${formatMacro(item.net_carbs_g)}`
                            : `C ${formatMacro(item.carbs_g)}`}{' '}
                          · F {formatMacro(item.fat_g)} · Fiber {formatMacro(item.fiber_g)}g
                        </p>
                      </div>

                      <div className="shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleLogSuggestion(item)}
                          disabled={anyActionBusy}
                          className={[
                            'inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                            wasLogged
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                              : 'border-emerald-600/30 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950',
                          ].join(' ')}
                        >
                          {isLogging ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : wasLogged ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          <span>{wasLogged ? 'Logged' : 'Log'}</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            /* AI Meal Ideas Mode */
            <div className="space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={preferences}
                  onChange={(e) => setPreferences(e.target.value)}
                  maxLength={300}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleGenerateAiIdeas();
                    }
                  }}
                  placeholder='Optional preferences (e.g., "quick lunch, no dairy, use chicken")'
                  aria-label="Meal preferences"
                  className="flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => void handleGenerateAiIdeas()}
                  disabled={aiLoading}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {aiLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Wand2 className="h-4 w-4" />
                  )}
                  <span>{aiLoading ? 'Generating…' : 'Generate Meal Ideas'}</span>
                </button>
              </div>

              {aiError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{aiError}</span>
                </div>
              )}

              {!aiIdeas && !aiLoading ? (
                <div className="rounded-lg border border-dashed border-zinc-300 px-4 py-10 text-center text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                  Generate tailored meal ideas based on your remaining macros, low micronutrients,
                  and saved foods.
                </div>
              ) : aiIdeas && aiIdeas.length === 0 ? (
                <p className="py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  No meal ideas returned. Try adjusting your preferences.
                </p>
              ) : (
                <div className="space-y-3">
                  {(aiIdeas ?? []).map((idea, ideaIdx) => {
                    const matchedEntries: Array<{ ingIdx: number; item: MatchedAiMealIdeaItem }> =
                      [];
                    idea.items.forEach((ing, ingIdx) => {
                      if (isMatchedAiItem(ing)) {
                        matchedEntries.push({ ingIdx, item: ing });
                      }
                    });

                    const allBusy = busyAiKey === `all-${ideaIdx}`;
                    const quickBusy = busyAiKey === `quick-${ideaIdx}`;
                    const recipeBusy = busyAiKey === `recipe-${ideaIdx}`;
                    const allLogged = Boolean(allLoggedIdeas[ideaIdx]);
                    const quickLogged = Boolean(quickLoggedIdeas[ideaIdx]);
                    const savedRecipeId = savedRecipeIds[ideaIdx];

                    return (
                      <article
                        key={ideaIdx}
                        className="space-y-2.5 rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            {idea.title}
                          </h3>
                          <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium capitalize text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                            {idea.meal_slot}
                          </span>
                        </div>

                        <p className="text-xs text-zinc-600 dark:text-zinc-300">{idea.summary}</p>
                        <p className="text-xs text-emerald-700 dark:text-emerald-400">
                          {idea.why_it_fits}
                        </p>

                        <div className="tabular-nums flex flex-wrap gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                            {Math.round(idea.estimated_calories_kcal)} kcal
                          </span>
                          <span>P {formatMacro(idea.estimated_protein_g)}g</span>
                          <span>
                            {isNetCarbs ? 'NC' : 'C'} {formatMacro(idea.estimated_carbs_g)}g
                          </span>
                          <span>F {formatMacro(idea.estimated_fat_g)}g</span>
                          <span>Fiber {formatMacro(idea.estimated_fiber_g)}g</span>
                        </div>

                        {idea.items.length > 0 && (
                          <ul className="space-y-2 border-t border-zinc-200 pt-2 dark:border-zinc-800">
                            {idea.items.map((ing, ingIdx) => {
                              const matched = isMatchedAiItem(ing) ? ing : null;
                              const isLogging = busyAiKey === `ing-${ideaIdx}-${ingIdx}`;
                              const wasLogged = Boolean(loggedAiItems[`${ideaIdx}-${ingIdx}`]);

                              return (
                                <li
                                  key={ingIdx}
                                  className="flex items-start justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0 flex-1">
                                    <p className="text-zinc-800 dark:text-zinc-200">
                                      {ing.name}{' '}
                                      <span className="text-zinc-400 dark:text-zinc-500">
                                        ({ing.amount})
                                      </span>
                                    </p>
                                    {matched && (
                                      <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                                        Matched: {matched.matched_food_name ?? matched.name}
                                        {matched.unit_label ? ` · ${matched.unit_label}` : ''}
                                      </p>
                                    )}
                                  </div>
                                  {matched && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleLogAiIngredient(ideaIdx, ingIdx, matched)
                                      }
                                      disabled={anyActionBusy}
                                      className={[
                                        'inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-60',
                                        wasLogged
                                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                                          : 'border-emerald-600/30 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300',
                                      ].join(' ')}
                                    >
                                      {isLogging ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : wasLogged ? (
                                        <Check className="h-3 w-3" />
                                      ) : (
                                        <Plus className="h-3 w-3" />
                                      )}
                                      <span>{wasLogged ? 'Logged' : 'Log'}</span>
                                    </button>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}

                        {/* Card-Level Actions */}
                        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                          {matchedEntries.length >= 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleLogAllIngredients(ideaIdx, matchedEntries)
                              }
                              disabled={anyActionBusy}
                              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {allBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : allLogged ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <Plus className="h-3.5 w-3.5" />
                              )}
                              <span>{allLogged ? 'Logged All' : 'Log All Ingredients'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleQuickLogDish(ideaIdx, idea)}
                            disabled={anyActionBusy}
                            className={[
                              'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                              quickLogged
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                                : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                            ].join(' ')}
                          >
                            {quickBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : quickLogged ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            <span>{quickLogged ? 'Logged' : 'Quick Log Dish'}</span>
                          </button>

                          {matchedEntries.length >= 1 &&
                            (savedRecipeId ? (
                              <Link
                                to={`/recipes/${savedRecipeId}`}
                                onClick={onClose}
                                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>Saved · View</span>
                              </Link>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSaveAsRecipe(ideaIdx, idea, matchedEntries)
                                }
                                disabled={anyActionBusy}
                                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                              >
                                {recipeBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <ChefHat className="h-3.5 w-3.5" />
                                )}
                                <span>Save as Recipe</span>
                              </button>
                            ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
