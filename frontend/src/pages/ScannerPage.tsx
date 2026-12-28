import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  Loader2,
  PenLine,
  ScanBarcode,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import { ApiError, createFoodLog, extractLabelImage, lookupBarcode } from '../api/client';
import type {
  BarcodeLookupResult,
  FoodDetail,
  LabelExtractionDraft,
  MealSlot,
} from '../api/types';
import { BarcodeCamera } from '../components/BarcodeCamera';
import { FractionInput } from '../components/FractionInput';
import { LabelReviewForm } from '../components/LabelReviewForm';
import { useAuth } from '../context/AuthContext';
import { resizeImageForUpload } from '../utils/imageResize';
import {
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

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function ScannerPage() {
  const { config } = useAuth();
  const queryClient = useQueryClient();
  const labelInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<BarcodeLookupResult | null>(null);
  const [activeFood, setActiveFood] = useState<FoodDetail | null>(null);

  const [extractingLabel, setExtractingLabel] = useState(false);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [reviewDraft, setReviewDraft] = useState<LabelExtractionDraft | null>(null);

  const [mealSlot, setMealSlot] = useState<MealSlot>('snack');
  const [quantity, setQuantity] = useState<number>(1);
  const [selectedUnitKey, setSelectedUnitKey] = useState<string>('');
  const [logging, setLogging] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logSuccess, setLogSuccess] = useState<string | null>(null);

  const geminiEnabled = config?.gemini_enabled === true;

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

  const handleOpenManualEntry = () => {
    const code = lookupResult?.barcode || barcodeInput.trim() || null;
    setReviewDraft({ ...EMPTY_DRAFT, barcode: code });
    setLabelError(null);
    setLogSuccess(null);
  };

  const handleLabelFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setExtractingLabel(true);
    setLabelError(null);
    setReviewDraft(null);
    setLogSuccess(null);

    try {
      const resized = await resizeImageForUpload(file, 1600, 0.85);
      const barcode = lookupResult?.barcode || barcodeInput.trim() || undefined;
      const draft = await extractLabelImage(resized, 'label.jpg', barcode);
      setReviewDraft({
        ...draft,
        barcode: draft.barcode ?? barcode ?? null,
      });
    } catch (err) {
      setLabelError(getErrorMessage(err, 'Failed to extract nutrition label.'));
    } finally {
      setExtractingLabel(false);
    }
  };

  const triggerLabelPhotoPicker = () => {
    labelInputRef.current?.click();
  };

  const handleReviewSaved = (savedFood: FoodDetail) => {
    setReviewDraft(null);
    setActiveFood(savedFood);
    setQuantity(1);
    setLogError(null);
    setLogSuccess(null);
    void queryClient.invalidateQueries({ queryKey: ['foods'] });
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
      </div>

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

      {/* Hidden shared file input for Gemini label scanning */}
      {geminiEnabled && (
        <input
          ref={labelInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void handleLabelFileChange(e)}
        />
      )}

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
                  Take or upload a photo of a Nutrition Facts panel to extract values with Gemini.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={triggerLabelPhotoPicker}
              disabled={extractingLabel}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-emerald-600/40 bg-emerald-50 px-3.5 py-2 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              {extractingLabel ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              <span>{extractingLabel ? 'Extracting…' : 'Scan Label Photo'}</span>
            </button>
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
          <div className="mt-4 flex flex-col justify-center gap-2 sm:flex-row">
            {geminiEnabled && (
              <button
                type="button"
                onClick={triggerLabelPhotoPicker}
                disabled={extractingLabel}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {extractingLabel ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>Scan Nutrition Label (Gemini)</span>
              </button>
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
          draft={reviewDraft}
          initialBarcode={lookupResult?.barcode || barcodeInput.trim() || undefined}
          onSaved={handleReviewSaved}
          onCancel={() => setReviewDraft(null)}
        />
      )}

      {/* Found Food / Saved Food Card */}
      {activeFood && (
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
                  Carbs
                </p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {fmt(preview.macros.carbs_g, 1)}g
                </p>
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
    </div>
  );
}
