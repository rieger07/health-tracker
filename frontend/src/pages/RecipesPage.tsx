import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  ChefHat,
  Eye,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  UtensilsCrossed,
} from 'lucide-react';
import { ApiError, createFoodLog, deleteRecipe, fetchRecipes } from '../api/client';
import type { MealSlot, RecipeSummary } from '../api/types';
import { formatQuantity } from '../utils/fractions';
import { todayIsoDate } from '../utils/units';

const MEAL_SLOTS: Array<{ value: MealSlot; label: string }> = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snack', label: 'Snack' },
];

function fmt(val: number, decimals = 0): string {
  if (!Number.isFinite(val)) return '0';
  return decimals > 0 ? val.toFixed(decimals).replace(/\.0$/, '') : String(Math.round(val));
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function RecipesPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'mine' | 'shared'>('all');
  const [mealByRecipe, setMealByRecipe] = useState<Record<number, MealSlot>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loggingRecipeId, setLoggingRecipeId] = useState<number | null>(null);

  const recipesQuery = useQuery<RecipeSummary[]>({
    queryKey: ['recipes'],
    queryFn: fetchRecipes,
  });

  const deleteMutation = useMutation({
    mutationFn: (recipeId: number) => deleteRecipe(recipeId),
    onSuccess: () => {
      setConfirmDeleteId(null);
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['recipes'] });
    },
    onError: (err) => {
      setActionError(getErrorMessage(err, 'Failed to delete recipe.'));
    },
  });

  const hasSharedRecipes = useMemo(
    () => (recipesQuery.data ?? []).some((recipe) => recipe.is_owner === false),
    [recipesQuery.data],
  );

  const filteredRecipes = useMemo(() => {
    const all = recipesQuery.data ?? [];
    const q = search.trim().toLowerCase();
    return all.filter((recipe) => {
      if (hasSharedRecipes) {
        if (scopeFilter === 'mine' && recipe.is_owner === false) return false;
        if (scopeFilter === 'shared' && recipe.is_owner !== false) return false;
      }
      if (q && !recipe.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [recipesQuery.data, search, scopeFilter, hasSharedRecipes]);

  const handleQuickLog = async (recipe: RecipeSummary) => {
    const slot = mealByRecipe[recipe.id] ?? 'lunch';
    const today = todayIsoDate();
    setLoggingRecipeId(recipe.id);
    setActionError(null);
    setStatusMessage(null);

    try {
      await createFoodLog({
        log_date: today,
        meal_slot: slot,
        food_id: recipe.food_id,
        quantity: 1,
        unit_type: 'serving',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['diary', today] }),
        queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      ]);
      const mealLabel = MEAL_SLOTS.find((m) => m.value === slot)?.label ?? slot;
      setStatusMessage(`Logged 1 serving of "${recipe.name}" to ${mealLabel}.`);
    } catch (err) {
      setActionError(getErrorMessage(err, 'Failed to log recipe serving.'));
    } finally {
      setLoggingRecipeId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Recipes
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Save multi-ingredient meals and log servings with one tap.
          </p>
        </div>

        <Link
          to="/recipes/new"
          className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700"
        >
          <Plus className="h-4 w-4" />
          <span>New Recipe</span>
        </Link>
      </div>

      {/* Search */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter recipes by name…"
            aria-label="Filter recipes"
            className="w-full rounded-md border border-zinc-300 bg-white py-2 pr-3 pl-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-emerald-500"
          />
        </div>

        {hasSharedRecipes && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by ownership">
            {(
              [
                { value: 'all', label: 'All' },
                { value: 'mine', label: 'My Recipes' },
                { value: 'shared', label: 'Shared With Me' },
              ] as const
            ).map((pill) => (
              <button
                key={pill.value}
                type="button"
                onClick={() => setScopeFilter(pill.value)}
                className={[
                  'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  scopeFilter === pill.value
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800',
                ].join(' ')}
              >
                {pill.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {statusMessage && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {statusMessage}
          </span>
          <Link to="/" className="font-medium underline underline-offset-2">
            View Diary
          </Link>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {recipesQuery.isPending && (
        <div className="flex items-center justify-center rounded-lg border border-zinc-200 bg-white p-10 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
          <span>Loading recipes…</span>
        </div>
      )}

      {recipesQuery.isError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{getErrorMessage(recipesQuery.error, 'Failed to load recipes.')}</span>
        </div>
      )}

      {!recipesQuery.isPending && !recipesQuery.isError && filteredRecipes.length === 0 && (
        <div className="rounded-lg border border-dashed border-zinc-300 bg-white p-10 text-center dark:border-zinc-700 dark:bg-zinc-900">
          <ChefHat className="mx-auto mb-2 h-8 w-8 text-zinc-400" />
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {search.trim() ? 'No recipes match your filter' : 'No recipes yet'}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {search.trim()
              ? 'Try another search term or create a new recipe.'
              : 'Combine ingredients to calculate exact per-serving macros and micronutrients.'}
          </p>
          {!search.trim() && (
            <Link
              to="/recipes/new"
              className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              <span>Create First Recipe</span>
            </Link>
          )}
        </div>
      )}

      {filteredRecipes.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {filteredRecipes.map((recipe) => {
            const slot = mealByRecipe[recipe.id] ?? 'lunch';
            const isDeleting = deleteMutation.isPending && deleteMutation.variables === recipe.id;
            const isLogging = loggingRecipeId === recipe.id;
            const isShared = recipe.is_owner === false;

            return (
              <div
                key={recipe.id}
                className="flex flex-col justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        to={`/recipes/${recipe.id}`}
                        className="block truncate text-base font-semibold text-zinc-900 hover:text-emerald-700 dark:text-zinc-100 dark:hover:text-emerald-400"
                      >
                        {recipe.name}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                        <span>
                          <span className="tabular-nums">{formatQuantity(recipe.servings_yield)}</span>{' '}
                          {recipe.servings_yield === 1 ? 'serving' : 'servings'} ·{' '}
                          <span className="tabular-nums">{recipe.ingredient_count}</span>{' '}
                          {recipe.ingredient_count === 1 ? 'ingredient' : 'ingredients'}
                        </span>
                        {isShared && (
                          <span className="rounded-sm border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                            {recipe.owner_name ? `Shared by ${recipe.owner_name}` : 'Shared'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {isShared ? (
                        <Link
                          to={`/recipes/${recipe.id}`}
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>View</span>
                        </Link>
                      ) : (
                        <>
                          <Link
                            to={`/recipes/${recipe.id}`}
                            aria-label={`Edit ${recipe.name}`}
                            title="Edit recipe"
                            className="flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Link>
                          {confirmDeleteId === recipe.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => deleteMutation.mutate(recipe.id)}
                                disabled={isDeleting}
                                className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60"
                              >
                                {isDeleting ? '…' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(recipe.id)}
                              aria-label={`Delete ${recipe.name}`}
                              title="Delete recipe"
                              className="flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Per-serving macros */}
                  <div className="grid grid-cols-4 gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-center dark:border-zinc-800 dark:bg-zinc-950">
                    <div>
                      <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                        Cal
                      </p>
                      <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {fmt(recipe.per_serving.calories_kcal)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                        P
                      </p>
                      <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {fmt(recipe.per_serving.protein_g, 1)}g
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                        C
                      </p>
                      <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {fmt(recipe.per_serving.carbs_g, 1)}g
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                        F
                      </p>
                      <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {fmt(recipe.per_serving.fat_g, 1)}g
                      </p>
                    </div>
                  </div>
                </div>

                {/* Quick Log 1 Serving */}
                <div className="flex items-center gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <select
                    value={slot}
                    onChange={(e) =>
                      setMealByRecipe((prev) => ({
                        ...prev,
                        [recipe.id]: e.target.value as MealSlot,
                      }))
                    }
                    aria-label={`Meal slot for ${recipe.name}`}
                    className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 focus:border-emerald-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {MEAL_SLOTS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleQuickLog(recipe)}
                    disabled={isLogging}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                  >
                    {isLogging ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UtensilsCrossed className="h-3.5 w-3.5" />
                    )}
                    <span>Log 1 Serving</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
