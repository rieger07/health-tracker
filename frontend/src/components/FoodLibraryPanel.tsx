import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Loader2,
  PenLine,
  ScanBarcode,
  Search,
  Trash2,
} from 'lucide-react';
import { ApiError, deleteFood, fetchFoodLibrary, fetchGoals } from '../api/client';
import type {
  FoodLibraryCounts,
  FoodLibraryOut,
  FoodLibraryScope,
  FoodLibrarySort,
  FoodSummary,
} from '../api/types';
import { useAuth } from '../context/AuthContext';
import { sourceBadgeMeta } from '../utils/units';
import { FoodThumbnail } from './FoodThumbnail';

export interface FoodLibraryPanelProps {
  onInspectFood: (foodId: number) => void;
  onEditFood: (foodId: number) => void;
}

const PAGE_SIZE = 30;

const SCOPE_OPTIONS: Array<{ value: FoodLibraryScope; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine' },
  { value: 'shared', label: 'Shared with Me' },
  { value: 'scanned', label: 'Scanned' },
];

const SORT_OPTIONS: Array<{ value: FoodLibrarySort; label: string }> = [
  { value: 'updated', label: 'Recently Updated' },
  { value: 'created', label: 'Newest Added' },
  { value: 'name', label: 'Name A–Z' },
];

const EMPTY_COUNTS: FoodLibraryCounts = {
  all: 0,
  mine: 0,
  shared: 0,
  scanned: 0,
};

function fmt(val: number, decimals = 0): string {
  if (!Number.isFinite(val)) return '0';
  return decimals > 0 ? val.toFixed(decimals).replace(/\.0$/, '') : String(Math.round(val));
}

function formatShortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function FoodLibraryPanel({ onInspectFood, onEditFood }: FoodLibraryPanelProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [scope, setScope] = useState<FoodLibraryScope>('all');
  const [sort, setSort] = useState<FoodLibrarySort>('updated');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [accumulatedItems, setAccumulatedItems] = useState<FoodSummary[]>([]);
  const [confirmArchiveId, setConfirmArchiveId] = useState<number | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setOffset(0);
    setAccumulatedItems([]);
    setConfirmArchiveId(null);
  }, [scope, sort, debouncedQuery]);

  const goalsQuery = useQuery({
    queryKey: ['goals'],
    queryFn: fetchGoals,
    staleTime: 60_000,
  });
  const isNetCarbsMode = goalsQuery.data?.carb_mode === 'net';

  const libraryQuery = useQuery<FoodLibraryOut>({
    queryKey: ['food-library', scope, sort, debouncedQuery, offset],
    queryFn: () =>
      fetchFoodLibrary({
        scope,
        sort,
        q: debouncedQuery || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
  });

  useEffect(() => {
    const data = libraryQuery.data;
    if (!data) return;

    if (offset === 0) {
      setAccumulatedItems(data.items);
      return;
    }

    setAccumulatedItems((prev) => {
      const seen = new Set(prev.map((item) => item.id));
      const next = [...prev];
      for (const item of data.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          next.push(item);
        }
      }
      return next;
    });
  }, [libraryQuery.data, offset]);

  const archiveMutation = useMutation({
    mutationFn: (foodId: number) => deleteFood(foodId),
    onSuccess: (_res, foodId) => {
      setConfirmArchiveId(null);
      setArchiveError(null);
      setAccumulatedItems((prev) => prev.filter((item) => item.id !== foodId));
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['food-library'] }),
        queryClient.invalidateQueries({ queryKey: ['food-search'] }),
        queryClient.invalidateQueries({ queryKey: ['foods'] }),
      ]);
    },
    onError: (err) => {
      setArchiveError(getErrorMessage(err, 'Failed to archive food.'));
    },
  });

  const counts = libraryQuery.data?.counts ?? EMPTY_COUNTS;
  const total = libraryQuery.data?.total ?? 0;
  const canLoadMore = accumulatedItems.length < total;
  const isInitialLoading = libraryQuery.isPending && offset === 0;
  const isLoadingMore = libraryQuery.isFetching && offset > 0;

  return (
    <div className="space-y-4">
      {/* Scope Filter Pills */}
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label="Filter food library by scope"
      >
        {SCOPE_OPTIONS.map((opt) => {
          const isActive = scope === opt.value;
          const count = counts[opt.value];
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => setScope(opt.value)}
              className={[
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                isActive
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800',
              ].join(' ')}
            >
              <span>{opt.label}</span>
              <span
                className={[
                  'rounded-full px-1.5 py-px text-[10px] tabular-nums',
                  isActive
                    ? 'bg-emerald-600/15 text-emerald-800 dark:bg-emerald-400/20 dark:text-emerald-200'
                    : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
                ].join(' ')}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search & Sort */}
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by name, brand, or barcode…"
            aria-label="Search food library"
            className="w-full rounded-md border border-zinc-300 bg-white py-2 pr-3 pl-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-emerald-500"
          />
        </div>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as FoodLibrarySort)}
          aria-label="Sort food library"
          className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
        >
          {SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {archiveError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{archiveError}</span>
        </div>
      )}

      {libraryQuery.isError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{getErrorMessage(libraryQuery.error, 'Failed to load food library.')}</span>
        </div>
      )}

      {isInitialLoading && (
        <div className="flex items-center justify-center rounded-lg border border-zinc-200 bg-white p-10 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
          <span>Loading saved foods…</span>
        </div>
      )}

      {!isInitialLoading && !libraryQuery.isError && accumulatedItems.length === 0 && (
        <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-10 text-center dark:border-zinc-700 dark:bg-zinc-900">
          <ScanBarcode className="mx-auto mb-2 h-8 w-8 text-zinc-400" />
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {debouncedQuery ? 'No foods match your search' : 'No foods in this view yet'}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {debouncedQuery
              ? 'Try a different name, brand, or barcode.'
              : 'Custom foods, scanned labels, shared items, and Open Food Facts lookups appear here.'}
          </p>
        </div>
      )}

      {accumulatedItems.length > 0 && (
        <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white shadow-xs dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {accumulatedItems.map((food) => {
            const badge = sourceBadgeMeta(food.source);
            const isShared = Boolean(food.owner_name && food.owner_user_id !== user?.id);
            const canArchive =
              food.owner_user_id === user?.id ||
              (food.owner_user_id === null && user?.is_admin === true);
            const isArchiving =
              archiveMutation.isPending && archiveMutation.variables === food.id;
            const updatedLabel = formatShortDate(food.updated_at);
            const carbVal =
              isNetCarbsMode && food.fiber_g !== null && food.fiber_g !== undefined
                ? Math.max(0, food.carbs_g - food.fiber_g)
                : food.carbs_g;

            return (
              <div
                key={food.id}
                className="flex flex-col justify-between gap-3 p-3.5 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  {food.image_url && (
                    <FoodThumbnail imageUrl={food.image_url} alt={food.name} size="md" kind="food" />
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onInspectFood(food.id)}
                        className="truncate text-left text-sm font-semibold text-zinc-900 hover:text-emerald-700 dark:text-zinc-100 dark:hover:text-emerald-400"
                      >
                        {food.name}
                      </button>
                      <span
                        className={`rounded-sm border px-1.5 py-px text-[10px] font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      {isShared && (
                        <span className="rounded-sm border border-sky-200 bg-sky-50 px-1.5 py-px text-[10px] font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                          Shared · {food.owner_name}
                        </span>
                      )}
                      {food.barcode && (
                        <span className="rounded-sm border border-zinc-200 bg-zinc-50 px-1.5 py-px text-[10px] font-medium tabular-nums text-zinc-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
                          {food.barcode}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                      {food.brand && <span>{food.brand}</span>}
                      <span>
                        per {food.basis_amount} {food.basis_unit}
                      </span>
                      {updatedLabel && <span>Updated {updatedLabel}</span>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {fmt(food.calories_kcal)} kcal
                      </span>
                      <span>P {fmt(food.protein_g, 1)}g</span>
                      <span>
                        {isNetCarbsMode ? 'NC' : 'C'} {fmt(carbVal, 1)}g
                      </span>
                      <span>F {fmt(food.fat_g, 1)}g</span>
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onInspectFood(food.id)}
                    className="rounded-md border border-emerald-600/40 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                  >
                    Open / Log
                  </button>

                  <button
                    type="button"
                    onClick={() => onEditFood(food.id)}
                    aria-label={`Edit ${food.name}`}
                    title="Edit nutrition facts"
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <PenLine className="h-3.5 w-3.5" />
                  </button>

                  {canArchive &&
                    (confirmArchiveId === food.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => archiveMutation.mutate(food.id)}
                          disabled={isArchiving}
                          className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60"
                        >
                          {isArchiving ? '…' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmArchiveId(null)}
                          className="rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmArchiveId(food.id)}
                        aria-label={`Archive ${food.name}`}
                        title="Archive food"
                        className="flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {canLoadMore && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
            disabled={isLoadingMore}
            className="inline-flex items-center gap-2 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {isLoadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>
              Load More ({accumulatedItems.length} / {total})
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
