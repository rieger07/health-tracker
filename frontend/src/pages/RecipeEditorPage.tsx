import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Plus,
  Save,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  ApiError,
  createFoodLog,
  createRecipe,
  deleteFoodImage,
  fetchFood,
  fetchRecipe,
  updateRecipe,
  uploadFoodImage,
} from '../api/client';
import type { FoodDetail, MealSlot, RecipeDetail, UnitType } from '../api/types';
import { FoodPickerModal } from '../components/FoodPickerModal';
import { FoodThumbnail } from '../components/FoodThumbnail';
import { FractionInput } from '../components/FractionInput';
import { ImageUploadControl } from '../components/ImageUploadControl';
import { formatQuantity } from '../utils/fractions';
import { resizeImageForUpload } from '../utils/imageResize';
import { computeScaledMacros, todayIsoDate } from '../utils/units';

interface DraftIngredient {
  clientId: string;
  ingredient_food_id: number;
  food_name: string;
  food_brand: string | null;
  quantity: number;
  unit_type: UnitType;
  portion_id: number | null;
  unit_label: string;
  resolved_grams: number | null;
  basis_factor: number;
  fallbackMacros: {
    calories_kcal: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
  };
  foodDetail?: FoodDetail;
}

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

let clientIdSeq = 1;
function nextClientId(): string {
  const id = `ing-${clientIdSeq}`;
  clientIdSeq += 1;
  return id;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

const RECIPE_CATEGORY_PRESETS = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Mains',
  'Sides',
  'Snacks',
  'Desserts',
  'Soups & Stews',
  'Salads',
  'Sauces & Dressings',
  'Drinks',
  'Meal Prep',
];

const MAX_RECIPE_TAGS = 10;

function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 32);
}

export function RecipeEditorPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const parsedId = id ? Number(id) : null;
  const isEditing = parsedId !== null && Number.isInteger(parsedId) && parsedId > 0;

  const [loading, setLoading] = useState(isEditing);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [pendingPhotoFile, setPendingPhotoFile] = useState<File | null>(null);
  const [servingsYield, setServingsYield] = useState<number>(4);
  const [totalCookedWeightG, setTotalCookedWeightG] = useState<string>('');
  const [instructions, setInstructions] = useState('');
  const [ingredients, setIngredients] = useState<DraftIngredient[]>([]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedRecipe, setSavedRecipe] = useState<RecipeDetail | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const [microsExpanded, setMicrosExpanded] = useState(false);
  const [logMealSlot, setLogMealSlot] = useState<MealSlot>('dinner');
  const [loggingServing, setLoggingServing] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [logSuccess, setLogSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!isEditing || parsedId === null) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const recipe = await fetchRecipe(parsedId);
        if (cancelled) return;

        setName(recipe.name);
        setCategory(recipe.category ?? '');
        setTags(recipe.tags ?? []);
        setPendingPhotoFile(null);
        setServingsYield(recipe.servings_yield);
        setTotalCookedWeightG(
          recipe.total_cooked_weight_g !== null && recipe.total_cooked_weight_g !== undefined
            ? String(recipe.total_cooked_weight_g)
            : '',
        );
        setInstructions(recipe.instructions ?? '');
        setSavedRecipe(recipe);

        const initialIngredients: DraftIngredient[] = recipe.ingredients.map((item) => ({
          clientId: nextClientId(),
          ingredient_food_id: item.ingredient_food_id,
          food_name: item.ingredient_name,
          food_brand: item.ingredient_brand,
          quantity: item.quantity,
          unit_type: item.unit_type,
          portion_id: item.portion_id,
          unit_label: item.unit_label,
          resolved_grams: item.resolved_grams,
          basis_factor: item.basis_factor,
          fallbackMacros: {
            calories_kcal: item.calories_kcal,
            protein_g: item.protein_g,
            carbs_g: item.carbs_g,
            fat_g: item.fat_g,
          },
        }));
        setIngredients(initialIngredients);

        // Fetch full FoodDetail records in the background for live macro previews.
        const uniqueFoodIds = Array.from(
          new Set(recipe.ingredients.map((item) => item.ingredient_food_id)),
        );
        const detailEntries = await Promise.all(
          uniqueFoodIds.map(async (foodId) => {
            try {
              const detail = await fetchFood(foodId);
              return [foodId, detail] as const;
            } catch {
              return null;
            }
          }),
        );
        if (cancelled) return;

        const detailMap = new Map<number, FoodDetail>();
        for (const entry of detailEntries) {
          if (entry) detailMap.set(entry[0], entry[1]);
        }
        setIngredients((prev) =>
          prev.map((row) => ({
            ...row,
            foodDetail: detailMap.get(row.ingredient_food_id) ?? row.foodDetail,
          })),
        );
      } catch (err) {
        if (!cancelled) {
          setLoadError(getErrorMessage(err, 'Failed to load recipe.'));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isEditing, parsedId]);

  const computedIngredients = useMemo(() => {
    return ingredients.map((item) => {
      const macros = item.foodDetail
        ? computeScaledMacros(item.foodDetail, item.basis_factor)
        : item.fallbackMacros;
      return { item, macros };
    });
  }, [ingredients]);

  const totals = useMemo(() => {
    return computedIngredients.reduce(
      (acc, row) => ({
        calories_kcal: acc.calories_kcal + row.macros.calories_kcal,
        protein_g: acc.protein_g + row.macros.protein_g,
        carbs_g: acc.carbs_g + row.macros.carbs_g,
        fat_g: acc.fat_g + row.macros.fat_g,
      }),
      { calories_kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 },
    );
  }, [computedIngredients]);

  const safeYield = Number.isFinite(servingsYield) && servingsYield > 0 ? servingsYield : 1;

  const perServing = useMemo(
    () => ({
      calories_kcal: totals.calories_kcal / safeYield,
      protein_g: totals.protein_g / safeYield,
      carbs_g: totals.carbs_g / safeYield,
      fat_g: totals.fat_g / safeYield,
    }),
    [totals, safeYield],
  );

  const handleAddIngredient = (selection: {
    food: FoodDetail;
    quantity: number;
    unit_type: UnitType;
    portion_id: number | null;
    resolved_grams: number | null;
    basis_factor: number;
    unit_label: string;
  }) => {
    const scaled = computeScaledMacros(selection.food, selection.basis_factor);
    setIngredients((prev) => [
      ...prev,
      {
        clientId: nextClientId(),
        ingredient_food_id: selection.food.id,
        food_name: selection.food.name,
        food_brand: selection.food.brand,
        quantity: selection.quantity,
        unit_type: selection.unit_type,
        portion_id: selection.portion_id,
        unit_label: selection.unit_label,
        resolved_grams: selection.resolved_grams,
        basis_factor: selection.basis_factor,
        fallbackMacros: {
          calories_kcal: scaled.calories_kcal,
          protein_g: scaled.protein_g,
          carbs_g: scaled.carbs_g,
          fat_g: scaled.fat_g,
        },
        foodDetail: selection.food,
      },
    ]);
    setPickerOpen(false);
    setSaveMessage(null);
  };

  const moveIngredient = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    setIngredients((prev) => {
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, moved);
      return copy;
    });
    setSaveMessage(null);
  };

  const removeIngredient = (clientId: string) => {
    setIngredients((prev) => prev.filter((item) => item.clientId !== clientId));
    setSaveMessage(null);
  };

  const addTag = (raw: string) => {
    const normalized = normalizeTag(raw);
    if (!normalized) return;
    setTags((prev) => {
      if (prev.length >= MAX_RECIPE_TAGS || prev.includes(normalized)) return prev;
      return [...prev, normalized];
    });
    setTagInput('');
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(tagInput);
    } else if (e.key === 'Backspace' && !tagInput && tags.length > 0) {
      setTags((prev) => prev.slice(0, -1));
    }
  };

  const removeTag = (tagToRemove: string) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  const handleUploadRecipePhoto = async (blob: Blob) => {
    if (!savedRecipe) return;
    const result = await uploadFoodImage(savedRecipe.food_id, blob);
    setSavedRecipe((prev) => (prev ? { ...prev, image_url: result.image_url } : prev));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['recipes'] }),
      queryClient.invalidateQueries({ queryKey: ['recipe', savedRecipe.id] }),
      queryClient.invalidateQueries({ queryKey: ['food-search'] }),
      queryClient.invalidateQueries({ queryKey: ['diary'] }),
    ]);
  };

  const handleRemoveRecipePhoto = async () => {
    if (!savedRecipe) return;
    await deleteFoodImage(savedRecipe.food_id);
    setSavedRecipe((prev) => (prev ? { ...prev, image_url: null } : prev));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['recipes'] }),
      queryClient.invalidateQueries({ queryKey: ['recipe', savedRecipe.id] }),
      queryClient.invalidateQueries({ queryKey: ['food-search'] }),
      queryClient.invalidateQueries({ queryKey: ['diary'] }),
    ]);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSaveError(null);
    setSaveMessage(null);
    setLogSuccess(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveError('Recipe name is required.');
      return;
    }
    if (!Number.isFinite(servingsYield) || servingsYield <= 0) {
      setSaveError('Servings yield must be greater than 0.');
      return;
    }
    if (ingredients.length === 0) {
      setSaveError('Add at least one ingredient to save the recipe.');
      return;
    }

    let cookedWeight: number | null = null;
    if (totalCookedWeightG.trim()) {
      const parsed = Number(totalCookedWeightG.trim());
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setSaveError('Total cooked weight must be a positive number.');
        return;
      }
      cookedWeight = parsed;
    }

    setSaving(true);
    try {
      const finalTags = tagInput.trim()
        ? Array.from(new Set([...tags, normalizeTag(tagInput)].filter(Boolean))).slice(
            0,
            MAX_RECIPE_TAGS,
          )
        : tags;

      const payload = {
        name: trimmedName,
        category: category.trim() || null,
        tags: finalTags,
        instructions: instructions.trim() || null,
        servings_yield: servingsYield,
        total_cooked_weight_g: cookedWeight,
        ingredients: ingredients.map((item) => {
          if (item.unit_type === 'portion' && item.portion_id === null) {
            if (
              item.resolved_grams !== null &&
              item.resolved_grams !== undefined &&
              item.resolved_grams > 0 &&
              item.quantity > 0
            ) {
              const perUnitG = item.resolved_grams / item.quantity;
              const tolerance = Math.max(0.5, 0.01 * perUnitG);
              let bestMatch: { id: number; diff: number } | null = null;
              for (const portion of item.foodDetail?.portions ?? []) {
                if (portion.gram_weight === null || portion.gram_weight <= 0) continue;
                const diff = Math.abs(portion.gram_weight - perUnitG);
                if (diff <= tolerance && (!bestMatch || diff < bestMatch.diff)) {
                  bestMatch = { id: portion.id, diff };
                }
              }
              if (bestMatch) {
                return {
                  ingredient_food_id: item.ingredient_food_id,
                  quantity: item.quantity,
                  unit_type: 'portion' as UnitType,
                  portion_id: bestMatch.id,
                };
              }
              return {
                ingredient_food_id: item.ingredient_food_id,
                quantity: Number(item.resolved_grams.toFixed(2)),
                unit_type: 'g' as UnitType,
                portion_id: null,
              };
            }
          }
          return {
            ingredient_food_id: item.ingredient_food_id,
            quantity: item.quantity,
            unit_type: item.unit_type,
            portion_id: item.portion_id,
          };
        }),
      };

      let saved =
        isEditing && parsedId !== null
          ? await updateRecipe(parsedId, payload)
          : await createRecipe(payload);

      if (!isEditing && pendingPhotoFile) {
        try {
          const resized = await resizeImageForUpload(pendingPhotoFile, 800, 0.82);
          const uploaded = await uploadFoodImage(saved.food_id, resized);
          saved = { ...saved, image_url: uploaded.image_url };
          setPendingPhotoFile(null);
        } catch (uploadErr) {
          setSaveError(
            `Recipe saved, but photo upload failed: ${getErrorMessage(uploadErr, 'Upload error.')}`,
          );
        }
      }

      setTags(finalTags);
      setTagInput('');
      setSavedRecipe(saved);
      setSaveMessage('Recipe saved.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recipes'] }),
        queryClient.invalidateQueries({ queryKey: ['foods'] }),
        queryClient.invalidateQueries({ queryKey: ['food-search'] }),
        queryClient.invalidateQueries({ queryKey: ['diary'] }),
      ]);

      if (!isEditing) {
        navigate(`/recipes/${saved.id}`, { replace: true });
      }
    } catch (err) {
      // Backend returns HTTP 400 with descriptive detail for circular references.
      setSaveError(getErrorMessage(err, 'Failed to save recipe.'));
    } finally {
      setSaving(false);
    }
  };

  const handleLogServing = async () => {
    if (!savedRecipe) return;
    setLoggingServing(true);
    setSaveError(null);
    setLogSuccess(null);

    const today = todayIsoDate();
    try {
      await createFoodLog({
        log_date: today,
        meal_slot: logMealSlot,
        food_id: savedRecipe.food_id,
        quantity: 1,
        unit_type: 'serving',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['diary', today] }),
        queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      ]);
      const mealLabel = MEAL_SLOTS.find((m) => m.value === logMealSlot)?.label ?? logMealSlot;
      setLogSuccess(`Logged 1 serving of "${savedRecipe.name}" to ${mealLabel}.`);
    } catch (err) {
      setSaveError(getErrorMessage(err, 'Failed to log serving.'));
    } finally {
      setLoggingServing(false);
    }
  };

  const handleDuplicateRecipe = async () => {
    if (!savedRecipe) return;
    setDuplicating(true);
    setSaveError(null);
    setLogSuccess(null);

    try {
      const created = await createRecipe({
        name: `${savedRecipe.name} (Copy)`,
        category: savedRecipe.category ?? null,
        tags: savedRecipe.tags ?? [],
        instructions: savedRecipe.instructions,
        servings_yield: savedRecipe.servings_yield,
        total_cooked_weight_g: savedRecipe.total_cooked_weight_g,
        ingredients: savedRecipe.ingredients.map((item) => ({
          ingredient_food_id: item.ingredient_food_id,
          quantity: item.quantity,
          unit_type: item.unit_type,
          portion_id: item.portion_id,
        })),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recipes'] }),
        queryClient.invalidateQueries({ queryKey: ['foods'] }),
      ]);
      navigate(`/recipes/${created.id}`, { replace: true });
    } catch (err) {
      setSaveError(getErrorMessage(err, 'Failed to duplicate recipe.'));
    } finally {
      setDuplicating(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-zinc-200 bg-white p-12 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
        <span>Loading recipe…</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-4">
        <Link
          to="/recipes"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Recipes</span>
        </Link>
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      </div>
    );
  }

  if (savedRecipe && savedRecipe.is_owner === false) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <Link
              to="/recipes"
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Recipes</span>
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                {savedRecipe.name}
              </h1>
              {savedRecipe.category && (
                <span className="rounded-sm border border-zinc-200 bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {savedRecipe.category}
                </span>
              )}
              <span className="rounded-sm border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                {savedRecipe.owner_name ? `Shared by ${savedRecipe.owner_name}` : 'Shared'}
              </span>
            </div>
            {(savedRecipe.tags?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {savedRecipe.tags?.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              <span className="tabular-nums">{formatQuantity(savedRecipe.servings_yield)}</span>{' '}
              {savedRecipe.servings_yield === 1 ? 'serving' : 'servings'}
              {savedRecipe.total_cooked_weight_g
                ? ` · ${fmt(savedRecipe.total_cooked_weight_g, 1)}g cooked weight`
                : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleDuplicateRecipe()}
            disabled={duplicating}
            className="inline-flex items-center gap-2 rounded-md border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {duplicating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
            <span>Duplicate to My Recipes</span>
          </button>
        </div>

        {savedRecipe.image_url && (
          <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
            <FoodThumbnail
              imageUrl={savedRecipe.image_url}
              alt={savedRecipe.name}
              size="banner"
              kind="recipe"
              className="rounded-lg"
            />
          </div>
        )}

        {saveError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        {/* Log 1 Serving */}
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Log Serving to Diary
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Logs 1 serving ({fmt(savedRecipe.per_serving.calories_kcal)} kcal) to today&apos;s
                diary.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={logMealSlot}
                onChange={(e) => setLogMealSlot(e.target.value as MealSlot)}
                aria-label="Meal slot for logging recipe"
                className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {MEAL_SLOTS.map((slot) => (
                  <option key={slot.value} value={slot.value}>
                    {slot.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleLogServing()}
                disabled={loggingServing}
                className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {loggingServing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UtensilsCrossed className="h-4 w-4" />
                )}
                <span>Log 1 Serving</span>
              </button>
            </div>
          </div>

          {logSuccess && (
            <div
              role="status"
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <span className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {logSuccess}
              </span>
              <Link to="/" className="font-medium underline underline-offset-2">
                View Diary
              </Link>
            </div>
          )}
        </div>

        {/* Macros Summary */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Recipe Total
            </h3>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Cal</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.total_macros.calories_kcal)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Protein</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.total_macros.protein_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Carbs</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.total_macros.carbs_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Fat</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.total_macros.fat_g, 1)}g
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-emerald-600/30 bg-emerald-50/60 p-4 shadow-xs dark:border-emerald-500/30 dark:bg-emerald-950/30">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
              Per Serving (÷ {formatQuantity(savedRecipe.servings_yield)})
            </h3>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Cal</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.per_serving.calories_kcal)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Protein</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.per_serving.protein_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Carbs</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.per_serving.carbs_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Fat</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(savedRecipe.per_serving.fat_g, 1)}g
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Ingredients */}
        <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Ingredients ({savedRecipe.ingredients.length})
          </h2>
          <div className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {savedRecipe.ingredients.map((item) => (
              <div
                key={item.id}
                className="flex flex-col justify-between gap-2 p-3 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {item.ingredient_name}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    <span className="tabular-nums font-medium text-zinc-700 dark:text-zinc-300">
                      {item.unit_label}
                    </span>
                    {item.resolved_grams !== null ? ` (${fmt(item.resolved_grams, 1)}g)` : ''}
                    {item.ingredient_brand ? ` · ${item.ingredient_brand}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2.5 text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {fmt(item.calories_kcal)} cal
                  </span>
                  <span>P {fmt(item.protein_g, 1)}g</span>
                  <span>C {fmt(item.carbs_g, 1)}g</span>
                  <span>F {fmt(item.fat_g, 1)}g</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Instructions */}
        {savedRecipe.instructions && (
          <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Instructions
            </h2>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
              {savedRecipe.instructions}
            </p>
          </div>
        )}

        {/* Per-serving Micronutrients */}
        {savedRecipe.micronutrients_per_serving.length > 0 && (
          <div className="rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setMicrosExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between px-4 py-3 text-left"
            >
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Per-Serving Micronutrients ({savedRecipe.micronutrients_per_serving.length})
              </span>
              {microsExpanded ? (
                <ChevronUp className="h-4 w-4 text-zinc-500" />
              ) : (
                <ChevronDown className="h-4 w-4 text-zinc-500" />
              )}
            </button>

            {microsExpanded && (
              <div className="grid gap-2 border-t border-zinc-200 p-4 sm:grid-cols-2 lg:grid-cols-3 dark:border-zinc-800">
                {savedRecipe.micronutrients_per_serving.map((micro) => (
                  <div
                    key={micro.key}
                    className="flex items-center justify-between rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                  >
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">
                      {micro.name}
                    </span>
                    <span className="tabular-nums text-zinc-900 dark:text-zinc-100">
                      {fmt(micro.amount, 1)} {micro.unit}
                      {micro.percent_dv !== null ? (
                        <span className="ml-1.5 text-zinc-500 dark:text-zinc-400">
                          ({fmt(micro.percent_dv)}% DV)
                        </span>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            to="/recipes"
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Recipes</span>
          </Link>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {isEditing ? 'Edit Recipe' : 'New Recipe'}
          </h1>
        </div>
      </div>

      {saveError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {saveMessage && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{saveMessage}</span>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
        {/* Metadata Card */}
        <div className="grid gap-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs sm:grid-cols-2 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="sm:col-span-2">
            <label htmlFor="recipe-name" className={LABEL_CLASS}>
              Recipe Name *
            </label>
            <input
              id="recipe-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., High-Protein Turkey Chili"
              className={INPUT_CLASS}
            />
          </div>

          <div>
            <label htmlFor="recipe-category" className={LABEL_CLASS}>
              Category
            </label>
            <input
              id="recipe-category"
              type="text"
              list="recipe-category-presets"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="e.g., Dinner, Meal Prep, Desserts"
              className={INPUT_CLASS}
            />
            <datalist id="recipe-category-presets">
              {RECIPE_CATEGORY_PRESETS.map((preset) => (
                <option key={preset} value={preset} />
              ))}
            </datalist>
          </div>

          <div>
            <label htmlFor="recipe-tags" className={LABEL_CLASS}>
              Tags ({tags.length}/{MAX_RECIPE_TAGS})
            </label>
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:focus-within:border-emerald-500">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300"
                >
                  <span>#{tag}</span>
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    aria-label={`Remove tag ${tag}`}
                    className="rounded-full hover:text-emerald-950 dark:hover:text-emerald-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {tags.length < MAX_RECIPE_TAGS && (
                <input
                  id="recipe-tags"
                  type="text"
                  value={tagInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val.includes(',')) {
                      const parts = val.split(',');
                      for (const part of parts.slice(0, -1)) {
                        addTag(part);
                      }
                      setTagInput(parts[parts.length - 1]);
                    } else {
                      setTagInput(val);
                    }
                  }}
                  onKeyDown={handleTagKeyDown}
                  onBlur={() => {
                    if (tagInput.trim()) addTag(tagInput);
                  }}
                  placeholder={tags.length === 0 ? 'Add tag, press Enter or comma' : 'Add tag…'}
                  className="min-w-[8rem] flex-1 bg-transparent py-0.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-600"
                />
              )}
            </div>
          </div>

          <div className="sm:col-span-2">
            <span className={LABEL_CLASS}>Recipe Photo</span>
            {savedRecipe && isEditing ? (
              <ImageUploadControl
                imageUrl={savedRecipe.image_url}
                alt={name || savedRecipe.name}
                kind="recipe"
                onUpload={handleUploadRecipePhoto}
                onRemove={handleRemoveRecipePhoto}
              />
            ) : (
              <ImageUploadControl
                imageUrl={null}
                alt={name || 'New recipe'}
                kind="recipe"
                onFileSelect={setPendingPhotoFile}
              />
            )}
          </div>

          <div>
            <label htmlFor="recipe-yield" className={LABEL_CLASS}>
              Servings Yield *
            </label>
            <FractionInput
              id="recipe-yield"
              value={servingsYield}
              onChange={setServingsYield}
              placeholder="e.g., 4 or 6"
              ariaLabel="Servings yield"
            />
          </div>

          <div>
            <label htmlFor="recipe-cooked-weight" className={LABEL_CLASS}>
              Total Cooked Weight (g)
            </label>
            <input
              id="recipe-cooked-weight"
              type="number"
              step="any"
              min="0"
              value={totalCookedWeightG}
              onChange={(e) => setTotalCookedWeightG(e.target.value)}
              placeholder="Optional (for logging by grams)"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="recipe-instructions" className={LABEL_CLASS}>
              Instructions
            </label>
            <textarea
              id="recipe-instructions"
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Optional prep or cooking notes…"
              className={INPUT_CLASS}
            />
          </div>
        </div>

        {/* Ingredients Card */}
        <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                Ingredients ({ingredients.length})
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Sub-recipes can be included. Circular references are blocked on save.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              <Plus className="h-4 w-4" />
              <span>Add Ingredient</span>
            </button>
          </div>

          {computedIngredients.length === 0 ? (
            <div className="rounded-md border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
              No ingredients added yet. Click &ldquo;Add Ingredient&rdquo; to search foods.
            </div>
          ) : (
            <div className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {computedIngredients.map(({ item, macros }, index) => (
                <div
                  key={item.clientId}
                  className="flex flex-col justify-between gap-3 p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {item.food_name}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="tabular-nums font-medium text-zinc-700 dark:text-zinc-300">
                        {item.unit_label}
                      </span>
                      {item.resolved_grams !== null ? ` (${fmt(item.resolved_grams, 1)}g)` : ''}
                      {item.food_brand ? ` · ${item.food_brand}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-3 sm:justify-end">
                    <div className="flex items-center gap-2.5 text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {fmt(macros.calories_kcal)} cal
                      </span>
                      <span>P {fmt(macros.protein_g, 1)}g</span>
                      <span>C {fmt(macros.carbs_g, 1)}g</span>
                      <span>F {fmt(macros.fat_g, 1)}g</span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveIngredient(index, -1)}
                        disabled={index === 0}
                        aria-label={`Move ${item.food_name} up`}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveIngredient(index, 1)}
                        disabled={index === computedIngredients.length - 1}
                        aria-label={`Move ${item.food_name} down`}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeIngredient(item.clientId)}
                        aria-label={`Remove ${item.food_name}`}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 hover:border-red-300 hover:bg-red-50 hover:text-red-700 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Live Total & Per-Serving Summary */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Recipe Total
            </h3>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Cal</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(totals.calories_kcal)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Protein</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(totals.protein_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Carbs</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(totals.carbs_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Fat</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(totals.fat_g, 1)}g
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-emerald-600/30 bg-emerald-50/60 p-4 shadow-xs dark:border-emerald-500/30 dark:bg-emerald-950/30">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
              Per Serving (÷ {formatQuantity(safeYield)})
            </h3>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Cal</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(perServing.calories_kcal)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Protein</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(perServing.protein_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Carbs</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(perServing.carbs_g, 1)}g
                </p>
              </div>
              <div>
                <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">Fat</p>
                <p className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(perServing.fat_g, 1)}g
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Save Bar */}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Link
            to="/recipes"
            className="inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            <span>{isEditing ? 'Save Changes' : 'Save Recipe'}</span>
          </button>
        </div>
      </form>

      {/* Post-save: One-tap Log + Per-serving Micronutrients */}
      {savedRecipe && (
        <div className="space-y-4">
          <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Log Serving to Diary
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Logs 1 saved serving ({fmt(savedRecipe.per_serving.calories_kcal)} kcal) to
                  today&apos;s diary.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={logMealSlot}
                  onChange={(e) => setLogMealSlot(e.target.value as MealSlot)}
                  aria-label="Meal slot for logging recipe"
                  className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  {MEAL_SLOTS.map((slot) => (
                    <option key={slot.value} value={slot.value}>
                      {slot.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleLogServing()}
                  disabled={loggingServing}
                  className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
                >
                  {loggingServing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <UtensilsCrossed className="h-4 w-4" />
                  )}
                  <span>Log 1 Serving</span>
                </button>
              </div>
            </div>

            {logSuccess && (
              <div
                role="status"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
              >
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  {logSuccess}
                </span>
                <Link to="/" className="font-medium underline underline-offset-2">
                  View Diary
                </Link>
              </div>
            )}
          </div>

          {savedRecipe.micronutrients_per_serving.length > 0 && (
            <div className="rounded-lg border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
              <button
                type="button"
                onClick={() => setMicrosExpanded((prev) => !prev)}
                className="flex w-full items-center justify-between px-4 py-3 text-left"
              >
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Per-Serving Micronutrients ({savedRecipe.micronutrients_per_serving.length})
                </span>
                {microsExpanded ? (
                  <ChevronUp className="h-4 w-4 text-zinc-500" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-zinc-500" />
                )}
              </button>

              {microsExpanded && (
                <div className="grid gap-2 border-t border-zinc-200 p-4 sm:grid-cols-2 lg:grid-cols-3 dark:border-zinc-800">
                  {savedRecipe.micronutrients_per_serving.map((micro) => (
                    <div
                      key={micro.key}
                      className="flex items-center justify-between rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <span className="font-medium text-zinc-700 dark:text-zinc-300">
                        {micro.name}
                      </span>
                      <span className="tabular-nums text-zinc-900 dark:text-zinc-100">
                        {fmt(micro.amount, 1)} {micro.unit}
                        {micro.percent_dv !== null ? (
                          <span className="ml-1.5 text-zinc-500 dark:text-zinc-400">
                            ({fmt(micro.percent_dv)}% DV)
                          </span>
                        ) : null}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <FoodPickerModal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="Add Ingredient"
        submitLabel="Add to Recipe"
        onSelect={handleAddIngredient}
      />
    </div>
  );
}
