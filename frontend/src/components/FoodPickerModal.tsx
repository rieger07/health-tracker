import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, Loader2, Plus, Search, X } from 'lucide-react';
import { ApiError, fetchFood, searchFoods } from '../api/client';
import type { FoodDetail, FoodSummary, UnitType } from '../api/types';
import {
  computeScaledMacros,
  formatEntryUnitLabel,
  resolveBasisFactor,
  sourceBadgeMeta,
  unitOptionsForFood,
} from '../utils/units';
import { CustomFoodModal } from './CustomFoodModal';
import { FractionInput } from './FractionInput';

export interface FoodPickerSelection {
  food: FoodDetail;
  quantity: number;
  unit_type: UnitType;
  portion_id: number | null;
  resolved_grams: number | null;
  basis_factor: number;
  unit_label: string;
}

export interface FoodPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  submitLabel?: string;
  onSelect: (selection: FoodPickerSelection) => void | Promise<void>;
}

function formatMacro(val: number): string {
  return val >= 100 ? Math.round(val).toString() : val.toFixed(1).replace(/\.0$/, '');
}

function foodBasisSummary(food: FoodSummary): string {
  if (food.basis_unit === 'g') {
    return `${Math.round(food.basis_amount)} g`;
  }
  if (food.serving_description && food.serving_description.trim()) {
    return food.serving_description.trim();
  }
  if (food.serving_size_g && food.serving_size_g > 0) {
    return `${Math.round(food.serving_size_g)} g serving`;
  }
  return food.basis_amount === 1 ? '1 serving' : `${food.basis_amount} servings`;
}

export function FoodPickerModal({
  isOpen,
  onClose,
  title = 'Add Food',
  submitLabel = 'Add to Diary',
  onSelect,
}: FoodPickerModalProps) {
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedFoodId, setSelectedFoodId] = useState<number | null>(null);
  const [selectedFoodDetail, setSelectedFoodDetail] = useState<FoodDetail | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [unitKey, setUnitKey] = useState<string>('');
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setDebouncedQuery('');
    setSelectedFoodId(null);
    setSelectedFoodDetail(null);
    setQuantity(1);
    setUnitKey('');
    setCustomModalOpen(false);
    setSubmitting(false);
    setSubmitError(null);

    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || customModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, customModalOpen, onClose]);

  const searchQuery = useQuery<FoodSummary[]>({
    queryKey: ['food-search', debouncedQuery],
    queryFn: () => searchFoods({ q: debouncedQuery || undefined, limit: 25 }),
    enabled: isOpen && selectedFoodId === null,
    staleTime: 15_000,
  });

  const detailQuery = useQuery<FoodDetail>({
    queryKey: ['food-detail', selectedFoodId],
    queryFn: () => fetchFood(selectedFoodId!),
    enabled: isOpen && selectedFoodId !== null && selectedFoodDetail === null,
    staleTime: 60_000,
  });

  const activeFood = selectedFoodDetail ?? (selectedFoodId !== null ? detailQuery.data ?? null : null);

  const unitOptions = useMemo(() => {
    return activeFood ? unitOptionsForFood(activeFood) : [];
  }, [activeFood]);

  useEffect(() => {
    if (unitOptions.length === 0) {
      setUnitKey('');
      return;
    }
    if (!unitOptions.some((opt) => opt.key === unitKey)) {
      setUnitKey(unitOptions[0].key);
    }
  }, [unitOptions, unitKey]);

  const activeUnit = useMemo(() => {
    return unitOptions.find((opt) => opt.key === unitKey) ?? unitOptions[0] ?? null;
  }, [unitOptions, unitKey]);

  const resolved = useMemo(() => {
    if (!activeFood || !activeUnit) {
      return { basis_factor: 0, resolved_grams: null };
    }
    return resolveBasisFactor(activeFood, quantity, activeUnit);
  }, [activeFood, quantity, activeUnit]);

  const previewMacros = useMemo(() => {
    if (!activeFood) return null;
    return computeScaledMacros(activeFood, resolved.basis_factor);
  }, [activeFood, resolved.basis_factor]);

  if (!isOpen) {
    return null;
  }

  const handleSelectSummary = (summary: FoodSummary) => {
    setSelectedFoodDetail(null);
    setSelectedFoodId(summary.id);
    setQuantity(1);
    setUnitKey('');
    setSubmitError(null);
  };

  const handleBackToSearch = () => {
    setSelectedFoodId(null);
    setSelectedFoodDetail(null);
    setSubmitError(null);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);
  };

  const handleCustomFoodCreated = (food: FoodDetail) => {
    setCustomModalOpen(false);
    void queryClient.invalidateQueries({ queryKey: ['food-search'] });
    queryClient.setQueryData(['food-detail', food.id], food);
    setSelectedFoodId(food.id);
    setSelectedFoodDetail(food);
    setQuantity(1);
    setUnitKey('');
    setSubmitError(null);
  };

  const handleConfirm = async () => {
    if (!activeFood || !activeUnit || quantity <= 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSelect({
        food: activeFood,
        quantity,
        unit_type: activeUnit.unit_type,
        portion_id: activeUnit.portion_id,
        resolved_grams: resolved.resolved_grams,
        basis_factor: resolved.basis_factor,
        unit_label: formatEntryUnitLabel(quantity, activeUnit, activeFood),
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.detail);
      } else if (err instanceof Error) {
        setSubmitError(err.message);
      } else {
        setSubmitError('Failed to save food selection.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-40 flex items-end justify-center bg-zinc-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="food-picker-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-lg sm:rounded-lg">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
            <div className="flex min-w-0 items-center gap-2">
              {selectedFoodId !== null && (
                <button
                  type="button"
                  onClick={handleBackToSearch}
                  aria-label="Back to search results"
                  className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
              )}
              <h2
                id="food-picker-title"
                className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-100"
              >
                {selectedFoodId !== null && activeFood ? activeFood.name : title}
              </h2>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close food picker"
              className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Search View */}
          {selectedFoodId === null ? (
            <>
              <div className="space-y-2.5 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search foods, brands, or recipes…"
                    className="w-full rounded-md border border-zinc-300 bg-white py-2 pr-3 pl-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    {debouncedQuery ? `Results for "${debouncedQuery}"` : 'Recent foods'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCustomModalOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-600/30 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Create Custom Food</span>
                  </button>
                </div>
              </div>

              <div className="min-h-[260px] flex-1 overflow-y-auto">
                {searchQuery.isPending ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500 dark:text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                    <span>Searching foods…</span>
                  </div>
                ) : searchQuery.isError ? (
                  <div className="m-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>Could not load foods. Please try again.</span>
                  </div>
                ) : (searchQuery.data ?? []).length === 0 ? (
                  <div className="px-4 py-12 text-center">
                    <p className="text-sm text-zinc-600 dark:text-zinc-300">
                      {debouncedQuery
                        ? 'No matching foods found.'
                        : 'No recent foods yet. Search above or create a custom food.'}
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {(searchQuery.data ?? []).map((food) => {
                      const badge = sourceBadgeMeta(food.source);
                      return (
                        <li key={food.id}>
                          <button
                            type="button"
                            onClick={() => handleSelectSummary(food)}
                            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                                  {food.name}
                                </span>
                                <span
                                  className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}
                                >
                                  {badge.label}
                                </span>
                              </div>
                              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                                {[food.brand, foodBasisSummary(food)].filter(Boolean).join(' · ')}
                              </p>
                            </div>
                            <div className="tabular-nums shrink-0 text-right">
                              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {Math.round(food.calories_kcal)} kcal
                              </p>
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                P {formatMacro(food.protein_g)} · C {formatMacro(food.carbs_g)} · F{' '}
                                {formatMacro(food.fat_g)}
                              </p>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          ) : (
            /* Configure Quantity & Unit View */
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
                {detailQuery.isPending && !activeFood ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500 dark:text-zinc-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                    <span>Loading nutrition details…</span>
                  </div>
                ) : detailQuery.isError && !activeFood ? (
                  <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>Could not load food details.</span>
                  </div>
                ) : activeFood ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      {(() => {
                        const badge = sourceBadgeMeta(activeFood.source);
                        return (
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        );
                      })()}
                      {activeFood.brand && (
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">
                          {activeFood.brand}
                        </span>
                      )}
                      <span className="text-xs text-zinc-400 dark:text-zinc-500">
                        Basis: {foodBasisSummary(activeFood)}
                      </span>
                    </div>

                    {submitError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{submitError}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="picker-quantity"
                          className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                        >
                          Quantity
                        </label>
                        <FractionInput
                          id="picker-quantity"
                          value={quantity}
                          onChange={setQuantity}
                          showPresets
                          ariaLabel="Quantity"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="picker-unit"
                          className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                        >
                          Unit
                        </label>
                        <select
                          id="picker-unit"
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
                        {resolved.resolved_grams !== null && (
                          <p className="tabular-nums mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                            ≈ {Math.round(resolved.resolved_grams)} g total
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Live Scaled Macro Preview */}
                    {previewMacros && (
                      <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/70">
                        <div className="mb-2.5 flex items-baseline justify-between">
                          <span className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                            Nutrition Preview
                          </span>
                          <span className="tabular-nums text-lg font-bold text-zinc-900 dark:text-zinc-100">
                            {Math.round(previewMacros.calories_kcal).toLocaleString()} kcal
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-md border border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Protein</p>
                            <p className="tabular-nums text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatMacro(previewMacros.protein_g)} g
                            </p>
                          </div>
                          <div className="rounded-md border border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Carbs</p>
                            <p className="tabular-nums text-sm font-semibold text-sky-700 dark:text-sky-400">
                              {formatMacro(previewMacros.carbs_g)} g
                            </p>
                          </div>
                          <div className="rounded-md border border-zinc-200 bg-white px-2 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Fat</p>
                            <p className="tabular-nums text-sm font-semibold text-amber-600 dark:text-amber-400">
                              {formatMacro(previewMacros.fat_g)} g
                            </p>
                          </div>
                        </div>
                        <div className="tabular-nums mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span>Fiber: {formatMacro(previewMacros.fiber_g)} g</span>
                          <span>Sugar: {formatMacro(previewMacros.sugar_g)} g</span>
                          <span>Sodium: {Math.round(previewMacros.sodium_mg)} mg</span>
                        </div>
                      </div>
                    )}
                  </>
                ) : null}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                <button
                  type="button"
                  onClick={handleBackToSearch}
                  className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirm()}
                  disabled={!activeFood || !activeUnit || quantity <= 0 || submitting}
                  className="flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{submitLabel}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <CustomFoodModal
        isOpen={customModalOpen}
        onClose={() => setCustomModalOpen(false)}
        onCreated={handleCustomFoodCreated}
      />
    </>
  );
}
