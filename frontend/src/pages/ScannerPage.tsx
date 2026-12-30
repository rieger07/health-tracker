import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  ImageUp,
  Loader2,
  PenLine,
  ScanBarcode,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  ApiError,
  createFoodLog,
  deleteFoodImage,
  extractLabelImage,
  fetchFood,
  fetchFoodLibrary,
  fetchGoals,
  lookupBarcode,
  uploadFoodImage,
} from '../api/client';
import type {
  BarcodeLookupResult,
  FoodDetail,
  LabelExtractionDraft,
  MealSlot,
} from '../api/types';
import { BarcodeCamera } from '../components/BarcodeCamera';
import { FoodLibraryPanel } from '../components/FoodLibraryPanel';
import { FractionInput } from '../components/FractionInput';
import { ImageUploadControl } from '../components/ImageUploadControl';
import { LabelCameraModal } from '../components/LabelCameraModal';
import { LabelReviewForm } from '../components/LabelReviewForm';
import { useAuth } from '../context/AuthContext';
import { decodeBarcodeFromImageFile } from '../utils/barcodeImage';
import { resizeImageForUpload } from '../utils/imageResize';
import {
  computeNetCarbs,
  computeScaledMacros,
  resolveBasisFactor,
  todayIsoDate,
  unitOptionsForFood,
} from '../utils/units';
import type { UnitOption } from '../utils/units';

const MEAL_SLOTS: Array<{ value: MealSlot; label: string }> = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snack', label: 'Snack' },
  { value: 'supplement', label: 'Supplements' },
];

const EMPTY_DRAFT: LabelExtractionDraft = {
  name: null,
  brand: null,
  barcode: null,
  serving_size_g: null,
  serving_description: null,
  servings_per_package: null,
  package_weight_g: null,
  calories_kcal: null,
  protein_g: null,
  carbs_g: null,
  fat_g: null,
  fiber_g: null,
  sugar_g: null,
  added_sugar_g: null,
  saturated_fat_g: null,
  trans_fat_g: null,
  cholesterol_mg: null,
  sodium_mg: null,
  micronutrients: {},
  warnings: [],
};

function fmt(val: number, decimals = 0): string {
  if (!Number.isFinite(val)) return '0';
  return decimals > 0 ? val.toFixed(decimals).replace(/\.0$/, '') : String(Math.round(val));
}

function roundNutrient(val: number | null | undefined, factor: number): number | null {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Number((val * factor).toFixed(2));
}

function foodToPerServingDraft(food: FoodDetail): LabelExtractionDraft {
  const basisAmount = food.basis_amount > 0 ? food.basis_amount : 1;
  const scale =
    food.basis_unit === 'g'
      ? (food.serving_size_g && food.serving_size_g > 0 ? food.serving_size_g : 100) / basisAmount
      : 1 / basisAmount;

  const micronutrients: Record<string, number> = {};
  for (const item of food.micronutrients ?? []) {
    if (Number.isFinite(item.amount)) {
      micronutrients[item.key] = Number((item.amount * scale).toFixed(2));
    }
  }

  return {
    name: food.name,
    brand: food.brand,
    barcode: food.barcode,
    serving_size_g:
      food.serving_size_g ?? (food.basis_unit === 'g' ? 100 : null),
    serving_description:
      food.serving_description ??
      (food.basis_unit === 'g' && !food.serving_size_g ? '100 g' : null),
    servings_per_package: food.servings_per_package,
    package_weight_g: food.package_weight_g,
    calories_kcal: roundNutrient(food.calories_kcal, scale),
    protein_g: roundNutrient(food.protein_g, scale),
    carbs_g: roundNutrient(food.carbs_g, scale),
    fat_g: roundNutrient(food.fat_g, scale),
    fiber_g: roundNutrient(food.fiber_g, scale),
    sugar_g: roundNutrient(food.sugar_g, scale),
    added_sugar_g: roundNutrient(food.added_sugar_g, scale),
    saturated_fat_g: roundNutrient(food.saturated_fat_g, scale),
    trans_fat_g: roundNutrient(food.trans_fat_g, scale),
    cholesterol_mg: roundNutrient(food.cholesterol_mg, scale),
    sodium_mg: roundNutrient(food.sodium_mg, scale),
    micronutrients,
    warnings: [],
  };
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function ScannerPage() {
  const { user, config } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const foodIdParam = searchParams.get('foodId');
  const tabParam = searchParams.get('tab');

  const barcodeUploadInputRef = useRef<HTMLInputElement | null>(null);
  const labelUploadInputRef = useRef<HTMLInputElement | null>(null);
  const labelTargetFoodRef = useRef<FoodDetail | null>(null);

  const [activeTab, setActiveTab] = useState<'scan' | 'library'>(() =>
    tabParam === 'library' && !foodIdParam ? 'library' : 'scan',
  );
  const [cameraOpen, setCameraOpen] = useState(false);
  const [labelCameraOpen, setLabelCameraOpen] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [decodingBarcodeImage, setDecodingBarcodeImage] = useState(false);
  const [loadingFoodParam, setLoadingFoodParam] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<BarcodeLookupResult | null>(null);
  const [activeFood, setActiveFood] = useState<FoodDetail | null>(null);

  const [extractingLabel, setExtractingLabel] = useState(false);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [reviewDraft, setReviewDraft] = useState<LabelExtractionDraft | null>(null);
  const [reviewTargetFood, setReviewTargetFood] = useState<FoodDetail | null>(null);
  const [reviewKey, setReviewKey] = useState(0);

  const [mealSlot, setMealSlot] = useState<MealSlot>('snack');
  const [quantity, setQuantity] = useState<number>(1);
  const [selectedUnitKey, setSelectedUnitKey] = useState<string>('');
  const [logging, setLogging] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logSuccess, setLogSuccess] = useState<string | null>(null);

  const geminiEnabled = config?.gemini_enabled === true;

  const goalsQuery = useQuery({
    queryKey: ['goals'],
    queryFn: fetchGoals,
    staleTime: 60_000,
  });
  const carbGoals = goalsQuery.data;
  const isNetCarbsMode = carbGoals?.carb_mode === 'net';

  const libraryCountQuery = useQuery({
    queryKey: ['food-library', 'count'],
    queryFn: () => fetchFoodLibrary({ scope: 'all', limit: 1 }),
    staleTime: 30_000,
  });
  const libraryCount = libraryCountQuery.data?.counts.all ?? null;

  useEffect(() => {
    if (!foodIdParam) return;
    const parsedFoodId = Number(foodIdParam);
    if (!Number.isInteger(parsedFoodId) || parsedFoodId <= 0) {
      setLookupError('Invalid food ID in URL.');
      return;
    }

    let cancelled = false;
    setActiveTab('scan');
    setLoadingFoodParam(true);
    setLookupError(null);
    setLookupResult(null);
    setReviewDraft(null);
    setReviewTargetFood(null);
    setLogError(null);
    setLogSuccess(null);

    void (async () => {
      try {
        const food = await fetchFood(parsedFoodId);
        if (cancelled) return;
        setActiveFood(food);
        setBarcodeInput(food.barcode ?? '');
        setQuantity(1);
      } catch (err) {
        if (!cancelled) {
          setLookupError(getErrorMessage(err, 'Failed to load food details.'));
        }
      } finally {
        if (!cancelled) {
          setLoadingFoodParam(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [foodIdParam]);

  const unitOptions: UnitOption[] = useMemo(
    () => (activeFood ? unitOptionsForFood(activeFood) : []),
    [activeFood],
  );

  useEffect(() => {
    if (unitOptions.length > 0 && !unitOptions.some((u) => u.key === selectedUnitKey)) {
      setSelectedUnitKey(unitOptions[0].key);
    }
  }, [unitOptions, selectedUnitKey]);

  const selectedUnit: UnitOption | null = useMemo(
    () => unitOptions.find((u) => u.key === selectedUnitKey) ?? unitOptions[0] ?? null,
    [unitOptions, selectedUnitKey],
  );

  const preview = useMemo(() => {
    if (!activeFood || !selectedUnit || !Number.isFinite(quantity) || quantity <= 0) {
      return null;
    }
    const resolved = resolveBasisFactor(activeFood, quantity, selectedUnit);
    const macros = computeScaledMacros(activeFood, resolved.basis_factor);
    return { ...resolved, macros };
  }, [activeFood, selectedUnit, quantity]);

  const performLookup = useCallback(async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;

    setBarcodeInput(code);
    setLookingUp(true);
    setLookupError(null);
    setLookupResult(null);
    setActiveFood(null);
    setReviewDraft(null);
    setReviewTargetFood(null);
    setLabelError(null);
    setLogError(null);
    setLogSuccess(null);

    try {
      const result = await lookupBarcode(code);
      setLookupResult(result);
      if (result.found && result.food) {
        setActiveFood(result.food);
        setQuantity(1);
        setCameraOpen(false);
      }
    } catch (err) {
      setLookupError(getErrorMessage(err, 'Barcode lookup failed.'));
    } finally {
      setLookingUp(false);
    }
  }, []);

  const handleManualLookup = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void performLookup(barcodeInput);
  };

  const handleBarcodeDetected = useCallback(
    (code: string) => {
      void performLookup(code);
    },
    [performLookup],
  );

  const handleBarcodeImageChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingBarcodeImage(true);
    setLookupError(null);
    setLogSuccess(null);

    try {
      const code = await decodeBarcodeFromImageFile(file);
      if (!code) {
        setLookupError(
          'No UPC or EAN barcode was detected in that image. Try a clearer crop or enter the digits manually.',
        );
        return;
      }
      await performLookup(code);
    } catch (err) {
      setLookupError(getErrorMessage(err, 'Could not decode barcode from image.'));
    } finally {
      setDecodingBarcodeImage(false);
    }
  };

  const openReviewForm = (draft: LabelExtractionDraft, targetFood: FoodDetail | null) => {
    setReviewDraft(draft);
    setReviewTargetFood(targetFood);
    setReviewKey((prev) => prev + 1);
    setLabelError(null);
    setLogSuccess(null);
  };

  const handleOpenManualEntry = () => {
    const code = lookupResult?.barcode || barcodeInput.trim() || null;
    openReviewForm({ ...EMPTY_DRAFT, barcode: code }, null);
  };

  const handleEditActiveFoodManually = () => {
    if (!activeFood) return;
    openReviewForm(foodToPerServingDraft(activeFood), activeFood);
  };

  const triggerLabelPicker = (mode: 'camera' | 'upload', targetFood: FoodDetail | null) => {
    labelTargetFoodRef.current = targetFood;
    if (mode === 'camera') {
      // Free the barcode camera stream before opening the label camera modal.
      setCameraOpen(false);
      setLabelCameraOpen(true);
    } else {
      labelUploadInputRef.current?.click();
    }
  };

  const extractLabelFromBlob = async (blob: Blob, targetFood: FoodDetail | null) => {
    setExtractingLabel(true);
    setLabelError(null);
    setReviewDraft(null);
    setReviewTargetFood(null);
    setLogSuccess(null);

    try {
      const barcode =
        targetFood?.barcode || lookupResult?.barcode || barcodeInput.trim() || undefined;
      const draft = await extractLabelImage(blob, 'label.jpg', barcode);
      const mergedDraft: LabelExtractionDraft = targetFood
        ? {
            ...draft,
            name: draft.name || targetFood.name,
            brand: draft.brand || targetFood.brand,
            barcode: draft.barcode || targetFood.barcode || barcode || null,
          }
        : {
            ...draft,
            barcode: draft.barcode ?? barcode ?? null,
          };
      openReviewForm(mergedDraft, targetFood);
    } catch (err) {
      setLabelError(getErrorMessage(err, 'Failed to extract nutrition label.'));
    } finally {
      setExtractingLabel(false);
    }
  };

  const handleLabelFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const targetFood = labelTargetFoodRef.current;
    labelTargetFoodRef.current = null;

    setExtractingLabel(true);
    setLabelError(null);
    try {
      const resized = await resizeImageForUpload(file, 1600, 0.85);
      await extractLabelFromBlob(resized, targetFood);
    } catch (err) {
      setLabelError(getErrorMessage(err, 'Failed to extract nutrition label.'));
      setExtractingLabel(false);
    }
  };

  const handleReviewSaved = (savedFood: FoodDetail) => {
    setReviewDraft(null);
    setReviewTargetFood(null);
    setActiveFood(savedFood);
    setBarcodeInput(savedFood.barcode ?? barcodeInput);
    setQuantity(1);
    setLogError(null);
    setLogSuccess(null);
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['food-library'] }),
      queryClient.invalidateQueries({ queryKey: ['food-search'] }),
      queryClient.invalidateQueries({ queryKey: ['foods'] }),
      queryClient.invalidateQueries({ queryKey: ['food-detail', savedFood.id] }),
    ]);
  };

  const handleInspectLibraryFood = async (foodId: number) => {
    setCameraOpen(false);
    setLabelCameraOpen(false);
    setActiveTab('scan');
    setLoadingFoodParam(true);
    setLookupError(null);
    setLookupResult(null);
    setReviewDraft(null);
    setReviewTargetFood(null);
    setLogError(null);
    setLogSuccess(null);

    try {
      const food = await fetchFood(foodId);
      setActiveFood(food);
      setBarcodeInput(food.barcode ?? '');
      setQuantity(1);
    } catch (err) {
      setLookupError(getErrorMessage(err, 'Failed to load food details.'));
    } finally {
      setLoadingFoodParam(false);
    }
  };

  const handleEditLibraryFood = async (foodId: number) => {
    setCameraOpen(false);
    setLabelCameraOpen(false);
    setActiveTab('scan');
    setLoadingFoodParam(true);
    setLookupError(null);
    setLookupResult(null);
    setLogError(null);
    setLogSuccess(null);

    try {
      const food = await fetchFood(foodId);
      setActiveFood(food);
      setBarcodeInput(food.barcode ?? '');
      openReviewForm(foodToPerServingDraft(food), food);
    } catch (err) {
      setLookupError(getErrorMessage(err, 'Failed to load food details.'));
    } finally {
      setLoadingFoodParam(false);
    }
  };

  const handleLogToDiary = async () => {
    if (!activeFood || !selectedUnit || !Number.isFinite(quantity) || quantity <= 0) return;

    setLogging(true);
    setLogError(null);
    setLogSuccess(null);

    const today = todayIsoDate();
    try {
      await createFoodLog({
        log_date: today,
        meal_slot: mealSlot,
        food_id: activeFood.id,
        quantity,
        unit_type: selectedUnit.unit_type,
        portion_id: selectedUnit.portion_id,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['diary', today] }),
        queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      ]);
      const mealLabel = MEAL_SLOTS.find((m) => m.value === mealSlot)?.label ?? mealSlot;
      setLogSuccess(`Logged "${activeFood.name}" to ${mealLabel} for today.`);
    } catch (err) {
      setLogError(getErrorMessage(err, 'Failed to log food to diary.'));
    } finally {
      setLogging(false);
    }
  };

  const invalidateFoodImageQueries = useCallback(
    (foodId: number) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['food-library'] }),
        queryClient.invalidateQueries({ queryKey: ['food-search'] }),
        queryClient.invalidateQueries({ queryKey: ['foods'] }),
        queryClient.invalidateQueries({ queryKey: ['food-detail', foodId] }),
        queryClient.invalidateQueries({ queryKey: ['diary'] }),
        queryClient.invalidateQueries({ queryKey: ['recipes'] }),
      ]),
    [queryClient],
  );

  const handleUploadActiveFoodImage = async (blob: Blob) => {
    if (!activeFood) return;
    const result = await uploadFoodImage(activeFood.id, blob);
    setActiveFood((prev) =>
      prev && prev.id === activeFood.id ? { ...prev, image_url: result.image_url } : prev,
    );
    await invalidateFoodImageQueries(activeFood.id);
  };

  const handleRemoveActiveFoodImage = async () => {
    if (!activeFood) return;
    await deleteFoodImage(activeFood.id);
    setActiveFood((prev) =>
      prev && prev.id === activeFood.id ? { ...prev, image_url: null } : prev,
    );
    await invalidateFoodImageQueries(activeFood.id);
  };

  const activeFoodIsShared = Boolean(
    activeFood?.owner_name && activeFood.owner_user_id !== user?.id,
  );
  const activeFoodImageLocked = Boolean(
    activeFood && activeFood.source === 'recipe' && activeFood.owner_user_id !== user?.id,
  );
  const canUpdateActiveFoodInPlace = Boolean(
    activeFood && user && activeFood.owner_user_id === user.id,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Scan Food
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Look up UPC/EAN barcodes{geminiEnabled ? ' or extract nutrition labels with Gemini.' : '.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Scan view"
            className="inline-flex rounded-md border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'scan'}
              onClick={() => setActiveTab('scan')}
              className={[
                'rounded-sm px-3 py-1.5 text-xs font-medium transition-colors',
                activeTab === 'scan'
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
              ].join(' ')}
            >
              Scan
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'library'}
              onClick={() => {
                setCameraOpen(false);
                setLabelCameraOpen(false);
                setActiveTab('library');
              }}
              className={[
                'inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium transition-colors',
                activeTab === 'library'
                  ? 'bg-emerald-600 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
              ].join(' ')}
            >
              <span>My &amp; Shared Foods</span>
              {libraryCount !== null && (
                <span
                  className={[
                    'rounded-full px-1.5 py-px text-[10px] tabular-nums',
                    activeTab === 'library'
                      ? 'bg-white/20 text-white'
                      : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
                  ].join(' ')}
                >
                  {libraryCount}
                </span>
              )}
            </button>
          </div>

          {activeTab === 'scan' && (
            <>
              <button
                type="button"
                onClick={() => barcodeUploadInputRef.current?.click()}
                disabled={decodingBarcodeImage || lookingUp}
                className="inline-flex items-center gap-2 rounded-md border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {decodingBarcodeImage ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ImageUp className="h-4 w-4" />
                )}
                <span>{decodingBarcodeImage ? 'Decoding…' : 'Upload Barcode Image'}</span>
              </button>

              <button
                type="button"
                onClick={() => setCameraOpen((prev) => !prev)}
                className={[
                  'inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-sm font-medium transition-colors',
                  cameraOpen
                    ? 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                    : 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700',
                ].join(' ')}
              >
                {cameraOpen ? <CameraOff className="h-4 w-4" /> : <Camera className="h-4 w-4" />}
                <span>{cameraOpen ? 'Close Camera' : 'Open Camera'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {activeTab === 'library' ? (
        <FoodLibraryPanel
          onInspectFood={(foodId) => void handleInspectLibraryFood(foodId)}
          onEditFood={(foodId) => void handleEditLibraryFood(foodId)}
        />
      ) : (
        <>

      {/* Hidden barcode image upload input (no capture attribute) */}
      <input
        ref={barcodeUploadInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleBarcodeImageChange(e)}
      />

      {/* Hidden label gallery upload input (no capture attribute) */}
      {geminiEnabled && (
        <input
          ref={labelUploadInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void handleLabelFileChange(e)}
        />
      )}

      {/* Live Barcode Camera */}
      {cameraOpen && <BarcodeCamera onDetected={handleBarcodeDetected} active={cameraOpen} />}

      {/* Manual Barcode Lookup */}
      <form
        onSubmit={handleManualLookup}
        className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
      >
        <label
          htmlFor="manual-barcode"
          className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
        >
          Manual UPC / EAN Lookup
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <ScanBarcode className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <input
              id="manual-barcode"
              type="text"
              inputMode="numeric"
              value={barcodeInput}
              onChange={(e) => setBarcodeInput(e.target.value)}
              placeholder="Enter barcode digits (e.g., 041303000106)"
              className="w-full rounded-md border border-zinc-300 bg-white py-2 pr-3 pl-9 text-sm tabular-nums text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
            />
          </div>
          <button
            type="submit"
            disabled={lookingUp || !barcodeInput.trim()}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {lookingUp ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            <span>Lookup</span>
          </button>
        </div>

        {lookupError && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{lookupError}</span>
          </div>
        )}
      </form>

      {/* Standalone Gemini Label Photo Card */}
      {geminiEnabled && (
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-emerald-600/30 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Scan Nutrition Label Photo
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Take a photo or upload an image of a Nutrition Facts panel to extract values with
                  Gemini.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => triggerLabelPicker('camera', null)}
                disabled={extractingLabel}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-emerald-600/40 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
              >
                {extractingLabel ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Camera className="h-4 w-4" />
                )}
                <span>{extractingLabel ? 'Extracting…' : 'Take Photo'}</span>
              </button>
              <button
                type="button"
                onClick={() => triggerLabelPicker('upload', null)}
                disabled={extractingLabel}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <ImageUp className="h-4 w-4" />
                <span>Upload Image</span>
              </button>
            </div>
          </div>

          {labelError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{labelError}</span>
            </div>
          )}
        </div>
      )}

      {/* Loading state for ?foodId= query param */}
      {loadingFoodParam && (
        <div className="flex items-center justify-center rounded-lg border border-zinc-200 bg-white p-8 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-emerald-600" />
          <span>Loading food…</span>
        </div>
      )}

      {/* Not Found Empty State */}
      {lookupResult && !lookupResult.found && !reviewDraft && !activeFood && (
        <div className="rounded-lg border border-zinc-200 bg-white p-6 text-center shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <ScanBarcode className="mx-auto mb-2 h-8 w-8 text-zinc-400" />
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No food found for <span className="tabular-nums">{lookupResult.barcode}</span>
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            This barcode is not in your database or Open Food Facts yet.
          </p>
          <div className="mt-4 flex flex-col justify-center gap-2 sm:flex-row sm:flex-wrap">
            {geminiEnabled && (
              <>
                <button
                  type="button"
                  onClick={() => triggerLabelPicker('camera', null)}
                  disabled={extractingLabel}
                  className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
                >
                  {extractingLabel ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Camera className="h-4 w-4" />
                  )}
                  <span>Take Photo</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerLabelPicker('upload', null)}
                  disabled={extractingLabel}
                  className="inline-flex items-center justify-center gap-2 rounded-md border border-emerald-600/40 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                >
                  <ImageUp className="h-4 w-4" />
                  <span>Upload Image</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleOpenManualEntry}
              className="inline-flex items-center justify-center gap-2 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <PenLine className="h-4 w-4" />
              <span>Enter Label Manually</span>
            </button>
          </div>
        </div>
      )}

      {/* Label Review Form */}
      {reviewDraft && (
        <LabelReviewForm
          key={reviewKey}
          draft={reviewDraft}
          initialBarcode={lookupResult?.barcode || barcodeInput.trim() || undefined}
          existingFood={reviewTargetFood}
          canUpdateInPlace={Boolean(
            reviewTargetFood && user && reviewTargetFood.owner_user_id === user.id,
          )}
          onSaved={handleReviewSaved}
          onCancel={() => {
            setReviewDraft(null);
            setReviewTargetFood(null);
          }}
        />
      )}

      {/* Found Food / Saved Food Card */}
      {activeFood && !reviewDraft && (
        <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                  {activeFood.name}
                </h2>
                <span className="rounded-sm border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {lookupResult?.source ?? activeFood.source}
                </span>
                {activeFoodIsShared && (
                  <span className="rounded-sm border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300">
                    Shared · {activeFood.owner_name}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
                {[activeFood.brand, activeFood.barcode ? `UPC ${activeFood.barcode}` : null]
                  .filter(Boolean)
                  .join(' · ') || 'No brand listed'}
              </p>
            </div>
            <div className="text-right text-xs text-zinc-500 dark:text-zinc-400">
              <p>
                Basis:{' '}
                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                  {activeFood.basis_amount} {activeFood.basis_unit}
                </span>
              </p>
              {activeFood.serving_size_g && (
                <p>
                  Serving:{' '}
                  <span className="tabular-nums font-medium text-zinc-800 dark:text-zinc-200">
                    {activeFood.serving_description
                      ? `${activeFood.serving_description} (${fmt(activeFood.serving_size_g, 1)}g)`
                      : `${fmt(activeFood.serving_size_g, 1)}g`}
                  </span>
                </p>
              )}
              {(activeFood.servings_per_package || activeFood.package_weight_g) && (
                <p>
                  Package:{' '}
                  <span className="tabular-nums font-medium text-zinc-800 dark:text-zinc-200">
                    {[
                      activeFood.servings_per_package
                        ? `${fmt(activeFood.servings_per_package, 1)} servings`
                        : null,
                      activeFood.package_weight_g
                        ? `${fmt(activeFood.package_weight_g, 1)}g`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </p>
              )}
            </div>
          </div>

          {/* Thumbnail Photo */}
          <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
              Thumbnail Photo
            </h3>
            <ImageUploadControl
              imageUrl={activeFood.image_url}
              alt={activeFood.name}
              kind={activeFood.source === 'recipe' ? 'recipe' : 'food'}
              disabled={activeFoodImageLocked}
              disabledReason="Only the recipe owner can change a recipe photo."
              onUpload={handleUploadActiveFoodImage}
              onRemove={handleRemoveActiveFoodImage}
            />
          </div>

          {/* Update from Label Section */}
          <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-col justify-between gap-2.5 sm:flex-row sm:items-center">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
                  Update from Label
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {canUpdateActiveFoodInPlace
                    ? 'Fix outdated nutrition facts on your saved food.'
                    : 'Save an updated copy to your foods for future scans and users you share with.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {geminiEnabled && (
                  <>
                    <button
                      type="button"
                      onClick={() => triggerLabelPicker('camera', activeFood)}
                      disabled={extractingLabel}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                    >
                      {extractingLabel ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Camera className="h-3.5 w-3.5" />
                      )}
                      <span>Update via Camera</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerLabelPicker('upload', activeFood)}
                      disabled={extractingLabel}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
                    >
                      <ImageUp className="h-3.5 w-3.5" />
                      <span>Update via Image Upload</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleEditActiveFoodManually}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <PenLine className="h-3.5 w-3.5" />
                  <span>Edit Manually</span>
                </button>
              </div>
            </div>
            {labelError && (
              <div
                role="alert"
                className="mt-2.5 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{labelError}</span>
              </div>
            )}
          </div>

          {/* Macro preview */}
          {preview && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Calories
                </p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(preview.macros.calories_kcal)}
                </p>
              </div>
              <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Protein
                </p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(preview.macros.protein_g, 1)}g
                </p>
              </div>
              <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  {isNetCarbsMode ? 'Net Carbs' : 'Carbs'}
                </p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(
                    isNetCarbsMode
                      ? computeNetCarbs(
                          preview.macros.carbs_g,
                          {
                            fiber_g: preview.macros.fiber_g,
                            sugar_alcohols_g: preview.macros.sugar_alcohols_g,
                            allulose_g: preview.macros.allulose_g,
                            fructose_g: preview.macros.fructose_g,
                          },
                          carbGoals,
                        )
                      : preview.macros.carbs_g,
                    1,
                  )}
                  g
                </p>
                {isNetCarbsMode && (
                  <p className="mt-0.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                    Total: {fmt(preview.macros.carbs_g, 1)}g
                  </p>
                )}
              </div>
              <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Fat
                </p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(preview.macros.fat_g, 1)}g
                </p>
              </div>
            </div>
          )}

          {/* Available portions */}
          {activeFood.portions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="font-medium">Portions:</span>
              {activeFood.portions.map((portion) => (
                <span
                  key={portion.id}
                  className="rounded-sm border border-zinc-200 bg-zinc-50 px-2 py-0.5 dark:border-zinc-700 dark:bg-zinc-800/60"
                >
                  {portion.label}
                  {portion.gram_weight ? ` (${fmt(portion.gram_weight, 1)}g)` : ''}
                </span>
              ))}
            </div>
          )}

          {/* Direct Diary Log Controls */}
          <div className="grid gap-3 border-t border-zinc-200 pt-4 sm:grid-cols-[1fr_1fr_1fr] dark:border-zinc-800">
            <div>
              <label
                htmlFor="scan-meal-slot"
                className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
              >
                Meal Slot
              </label>
              <select
                id="scan-meal-slot"
                value={mealSlot}
                onChange={(e) => setMealSlot(e.target.value as MealSlot)}
                className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {MEAL_SLOTS.map((slot) => (
                  <option key={slot.value} value={slot.value}>
                    {slot.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="scan-qty"
                className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
              >
                Quantity
              </label>
              <FractionInput
                id="scan-qty"
                value={quantity}
                onChange={setQuantity}
                showPresets
                ariaLabel="Quantity to log"
              />
            </div>

            <div>
              <label
                htmlFor="scan-unit"
                className="mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
              >
                Unit
              </label>
              <select
                id="scan-unit"
                value={selectedUnit?.key ?? ''}
                onChange={(e) => setSelectedUnitKey(e.target.value)}
                className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {unitOptions.map((unit) => (
                  <option key={unit.key} value={unit.key}>
                    {unit.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {logError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{logError}</span>
            </div>
          )}

          {logSuccess && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <span className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {logSuccess}
              </span>
              <Link
                to="/"
                className="font-medium underline underline-offset-2 hover:text-emerald-950 dark:hover:text-emerald-200"
              >
                View Diary
              </Link>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {preview?.resolved_grams !== null && preview?.resolved_grams !== undefined ? (
              <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                Resolved weight: {fmt(preview.resolved_grams, 1)}g
              </span>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => void handleLogToDiary()}
              disabled={logging || !selectedUnit || !Number.isFinite(quantity) || quantity <= 0}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {logging && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Log to Today&apos;s Diary</span>
            </button>
          </div>
        </div>
      )}

      {geminiEnabled && (
        <LabelCameraModal
          isOpen={labelCameraOpen}
          onClose={() => {
            setLabelCameraOpen(false);
            labelTargetFoodRef.current = null;
          }}
          onCapture={(blob) => {
            const target = labelTargetFoodRef.current;
            labelTargetFoodRef.current = null;
            setLabelCameraOpen(false);
            void extractLabelFromBlob(blob, target);
          }}
          onUploadFallback={() => {
            setLabelCameraOpen(false);
            labelUploadInputRef.current?.click();
          }}
        />
      )}
        </>
      )}
    </div>
  );
}
