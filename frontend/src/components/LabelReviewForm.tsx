import { useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, AlertTriangle, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { ApiError, createFood, updateFood } from '../api/client';
import type { FoodCreateInput, FoodDetail, LabelExtractionDraft } from '../api/types';

export interface LabelReviewFormProps {
  draft: LabelExtractionDraft;
  initialBarcode?: string;
  existingFood?: FoodDetail | null;
  canUpdateInPlace?: boolean;
  onSaved: (food: FoodDetail) => void;
  onCancel: () => void;
}

interface MicroRow {
  id: number;
  key: string;
  value: string;
}

function numToStr(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return String(value);
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function parseRequiredNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

const CARB_COMPONENT_KEYS = new Set(['sugar_alcohols', 'allulose', 'fructose']);

export function LabelReviewForm({
  draft,
  initialBarcode,
  existingFood = null,
  canUpdateInPlace = false,
  onSaved,
  onCancel,
}: LabelReviewFormProps) {
  const isUpdatingInPlace = Boolean(existingFood && canUpdateInPlace);
  const isSavingUpdatedCopy = Boolean(existingFood && !canUpdateInPlace);

  const [name, setName] = useState(draft.name ?? '');
  const [brand, setBrand] = useState(draft.brand ?? '');
  const [barcode, setBarcode] = useState(
    draft.barcode ?? existingFood?.barcode ?? initialBarcode ?? '',
  );
  const [servingDescription, setServingDescription] = useState(draft.serving_description ?? '');
  const [servingSizeG, setServingSizeG] = useState(numToStr(draft.serving_size_g));
  const [servingsPerPackage, setServingsPerPackage] = useState(
    numToStr(draft.servings_per_package),
  );
  const [packageWeightG, setPackageWeightG] = useState(numToStr(draft.package_weight_g));

  const [calories, setCalories] = useState(numToStr(draft.calories_kcal ?? 0));
  const [protein, setProtein] = useState(numToStr(draft.protein_g ?? 0));
  const [carbs, setCarbs] = useState(numToStr(draft.carbs_g ?? 0));
  const [fat, setFat] = useState(numToStr(draft.fat_g ?? 0));

  const [fiber, setFiber] = useState(numToStr(draft.fiber_g));
  const [sugar, setSugar] = useState(numToStr(draft.sugar_g));
  const [addedSugar, setAddedSugar] = useState(numToStr(draft.added_sugar_g));
  const [sugarAlcohols, setSugarAlcohols] = useState(
    numToStr(draft.micronutrients?.sugar_alcohols),
  );
  const [allulose, setAllulose] = useState(numToStr(draft.micronutrients?.allulose));
  const [fructose, setFructose] = useState(numToStr(draft.micronutrients?.fructose));
  const [saturatedFat, setSaturatedFat] = useState(numToStr(draft.saturated_fat_g));
  const [transFat, setTransFat] = useState(numToStr(draft.trans_fat_g));
  const [cholesterol, setCholesterol] = useState(numToStr(draft.cholesterol_mg));
  const [sodium, setSodium] = useState(numToStr(draft.sodium_mg));

  const [microRows, setMicroRows] = useState<MicroRow[]>(() =>
    Object.entries(draft.micronutrients ?? {})
      .filter(([key]) => !CARB_COMPONENT_KEYS.has(key))
      .map(([key, value], index) => ({
        id: index + 1,
        key,
        value: numToStr(value),
      })),
  );
  const [nextMicroId, setNextMicroId] = useState<number>(
    () =>
      Object.keys(draft.micronutrients ?? {}).filter((key) => !CARB_COMPONENT_KEYS.has(key))
        .length + 1,
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addMicroRow = () => {
    setMicroRows((prev) => [...prev, { id: nextMicroId, key: '', value: '' }]);
    setNextMicroId((prev) => prev + 1);
  };

  const updateMicroRow = (id: number, field: 'key' | 'value', nextValue: string) => {
    setMicroRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: nextValue } : row)),
    );
  };

  const removeMicroRow = (id: number) => {
    setMicroRows((prev) => prev.filter((row) => row.id !== id));
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Food name is required.');
      return;
    }

    const caloriesVal = parseRequiredNumber(calories);
    const proteinVal = parseRequiredNumber(protein);
    const carbsVal = parseRequiredNumber(carbs);
    const fatVal = parseRequiredNumber(fat);

    if (caloriesVal === null || proteinVal === null || carbsVal === null || fatVal === null) {
      setError('Calories, protein, carbs, and fat must be non-negative numbers.');
      return;
    }

    const micronutrients: Record<string, number> = {};
    for (const row of microRows) {
      const k = row.key.trim();
      const v = parseOptionalNumber(row.value);
      if (!k) continue;
      if (v === null) {
        setError(`Micronutrient "${k}" must have a valid non-negative number.`);
        return;
      }
      micronutrients[k] = v;
    }

    const sugarAlcoholsVal = parseOptionalNumber(sugarAlcohols);
    const alluloseVal = parseOptionalNumber(allulose);
    const fructoseVal = parseOptionalNumber(fructose);
    if (sugarAlcoholsVal !== null) micronutrients.sugar_alcohols = sugarAlcoholsVal;
    if (alluloseVal !== null) micronutrients.allulose = alluloseVal;
    if (fructoseVal !== null) micronutrients.fructose = fructoseVal;

    setSaving(true);
    try {
      const servingSizeGVal = parseOptionalNumber(servingSizeG);
      const servingDescVal = servingDescription.trim() || null;
      const packageWeightGVal = parseOptionalNumber(packageWeightG);
      const servingsPerPackageVal = parseOptionalNumber(servingsPerPackage);
      const barcodeVal = barcode.trim() || existingFood?.barcode || null;

      const portions: NonNullable<FoodCreateInput['portions']> = [
        {
          label: servingDescVal
            ? servingDescVal
            : servingSizeGVal
              ? `1 serving (${servingSizeGVal}g)`
              : '1 serving',
          gram_weight: servingSizeGVal,
          serving_multiplier: 1,
          is_default: true,
        },
      ];

      if (packageWeightGVal !== null || servingsPerPackageVal !== null) {
        portions.push({
          label: '1 package',
          gram_weight: packageWeightGVal,
          serving_multiplier: servingsPerPackageVal,
          is_default: false,
        });
      }

      // Save using per-serving basis so Nutrition Facts values are preserved verbatim.
      const payload: FoodCreateInput = {
        name: trimmedName,
        brand: brand.trim() || null,
        barcode: barcodeVal,
        source: 'gemini_label',
        basis_unit: 'serving',
        basis_amount: 1,
        serving_size_g: servingSizeGVal,
        serving_description: servingDescVal,
        package_weight_g: packageWeightGVal,
        servings_per_package: servingsPerPackageVal,
        calories_kcal: caloriesVal,
        protein_g: proteinVal,
        carbs_g: carbsVal,
        fat_g: fatVal,
        fiber_g: parseOptionalNumber(fiber),
        sugar_g: parseOptionalNumber(sugar),
        added_sugar_g: parseOptionalNumber(addedSugar),
        saturated_fat_g: parseOptionalNumber(saturatedFat),
        trans_fat_g: parseOptionalNumber(transFat),
        cholesterol_mg: parseOptionalNumber(cholesterol),
        sodium_mg: parseOptionalNumber(sodium),
        micronutrients,
        portions,
      };

      const saved =
        existingFood && canUpdateInPlace
          ? await updateFood(existingFood.id, payload)
          : await createFood(payload);
      onSaved(saved);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Failed to save food.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="space-y-5 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div>
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {isUpdatingInPlace
              ? 'Update Nutrition Facts'
              : isSavingUpdatedCopy
                ? 'Save Updated Nutrition Facts'
                : 'Review Nutrition Facts'}
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {isUpdatingInPlace
              ? 'Updating your saved food in place.'
              : isSavingUpdatedCopy
                ? 'Saves an updated copy to your foods (used automatically for future scans and users you share with).'
                : 'Values are saved per 1 serving to match the label without rounding drift.'}
          </p>
        </div>
      </div>

      {draft.warnings.length > 0 && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1">
              <p className="font-medium">Please verify these extracted fields:</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {draft.warnings.map((warning, idx) => (
                  <li key={`${idx}-${warning}`}>{warning}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Identity */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="label-name" className={LABEL_CLASS}>
            Product Name *
          </label>
          <input
            id="label-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Organic Rolled Oats"
            className={INPUT_CLASS}
          />
        </div>
        <div>
          <label htmlFor="label-brand" className={LABEL_CLASS}>
            Brand
          </label>
          <input
            id="label-brand"
            type="text"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            placeholder="Optional"
            className={INPUT_CLASS}
          />
        </div>
        <div>
          <label htmlFor="label-barcode" className={LABEL_CLASS}>
            Barcode (UPC / EAN)
          </label>
          <input
            id="label-barcode"
            type="text"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            placeholder="Optional"
            className={`${INPUT_CLASS} tabular-nums`}
          />
        </div>
      </div>

      {/* Serving & Package Info */}
      <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
          Serving &amp; Package
        </h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2 lg:col-span-1">
            <label htmlFor="label-serving-desc" className={LABEL_CLASS}>
              Serving Description
            </label>
            <input
              id="label-serving-desc"
              type="text"
              value={servingDescription}
              onChange={(e) => setServingDescription(e.target.value)}
              placeholder="e.g., 1/2 cup"
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label htmlFor="label-serving-g" className={LABEL_CLASS}>
              Serving Size (g)
            </label>
            <input
              id="label-serving-g"
              type="number"
              step="any"
              min="0"
              value={servingSizeG}
              onChange={(e) => setServingSizeG(e.target.value)}
              placeholder="e.g., 40"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-servings-pkg" className={LABEL_CLASS}>
              Servings / Package
            </label>
            <input
              id="label-servings-pkg"
              type="number"
              step="any"
              min="0"
              value={servingsPerPackage}
              onChange={(e) => setServingsPerPackage(e.target.value)}
              placeholder="e.g., 8"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-pkg-weight" className={LABEL_CLASS}>
              Package Weight (g)
            </label>
            <input
              id="label-pkg-weight"
              type="number"
              step="any"
              min="0"
              value={packageWeightG}
              onChange={(e) => setPackageWeightG(e.target.value)}
              placeholder="e.g., 454"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>
      </div>

      {/* Macros per Serving */}
      <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
          Macronutrients (per serving)
        </h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <label htmlFor="label-cal" className={LABEL_CLASS}>
              Calories (kcal)
            </label>
            <input
              id="label-cal"
              type="number"
              step="any"
              min="0"
              required
              value={calories}
              onChange={(e) => setCalories(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-protein" className={LABEL_CLASS}>
              Protein (g)
            </label>
            <input
              id="label-protein"
              type="number"
              step="any"
              min="0"
              required
              value={protein}
              onChange={(e) => setProtein(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-carbs" className={LABEL_CLASS}>
              Carbs (g)
            </label>
            <input
              id="label-carbs"
              type="number"
              step="any"
              min="0"
              required
              value={carbs}
              onChange={(e) => setCarbs(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-fat" className={LABEL_CLASS}>
              Fat (g)
            </label>
            <input
              id="label-fat"
              type="number"
              step="any"
              min="0"
              required
              value={fat}
              onChange={(e) => setFat(e.target.value)}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>
      </div>

      {/* Additional Label Nutrients */}
      <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
          Additional Nutrients (per serving)
        </h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <label htmlFor="label-fiber" className={LABEL_CLASS}>
              Fiber (g)
            </label>
            <input
              id="label-fiber"
              type="number"
              step="any"
              min="0"
              value={fiber}
              onChange={(e) => setFiber(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-sugar" className={LABEL_CLASS}>
              Total Sugar (g)
            </label>
            <input
              id="label-sugar"
              type="number"
              step="any"
              min="0"
              value={sugar}
              onChange={(e) => setSugar(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-added-sugar" className={LABEL_CLASS}>
              Added Sugar (g)
            </label>
            <input
              id="label-added-sugar"
              type="number"
              step="any"
              min="0"
              value={addedSugar}
              onChange={(e) => setAddedSugar(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-sugar-alcohols" className={LABEL_CLASS}>
              Sugar Alcohols (g)
            </label>
            <input
              id="label-sugar-alcohols"
              type="number"
              step="any"
              min="0"
              value={sugarAlcohols}
              onChange={(e) => setSugarAlcohols(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-allulose" className={LABEL_CLASS}>
              Allulose (g)
            </label>
            <input
              id="label-allulose"
              type="number"
              step="any"
              min="0"
              value={allulose}
              onChange={(e) => setAllulose(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-fructose" className={LABEL_CLASS}>
              Fructose (g)
            </label>
            <input
              id="label-fructose"
              type="number"
              step="any"
              min="0"
              value={fructose}
              onChange={(e) => setFructose(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-sat-fat" className={LABEL_CLASS}>
              Saturated Fat (g)
            </label>
            <input
              id="label-sat-fat"
              type="number"
              step="any"
              min="0"
              value={saturatedFat}
              onChange={(e) => setSaturatedFat(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-trans-fat" className={LABEL_CLASS}>
              Trans Fat (g)
            </label>
            <input
              id="label-trans-fat"
              type="number"
              step="any"
              min="0"
              value={transFat}
              onChange={(e) => setTransFat(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-chol" className={LABEL_CLASS}>
              Cholesterol (mg)
            </label>
            <input
              id="label-chol"
              type="number"
              step="any"
              min="0"
              value={cholesterol}
              onChange={(e) => setCholesterol(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="label-sodium" className={LABEL_CLASS}>
              Sodium (mg)
            </label>
            <input
              id="label-sodium"
              type="number"
              step="any"
              min="0"
              value={sodium}
              onChange={(e) => setSodium(e.target.value)}
              placeholder="—"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>
      </div>

      {/* Micronutrients */}
      <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
            Micronutrients
          </h3>
          <button
            type="button"
            onClick={addMicroRow}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add</span>
          </button>
        </div>

        {microRows.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            No extra micronutrients extracted. Click Add to enter values using canonical keys
            (e.g., vitamin_d, calcium, iron, potassium).
          </p>
        ) : (
          <div className="space-y-2">
            {microRows.map((row) => (
              <div key={row.id} className="grid grid-cols-[1fr_7rem_auto] items-center gap-2">
                <input
                  type="text"
                  value={row.key}
                  onChange={(e) => updateMicroRow(row.id, 'key', e.target.value)}
                  placeholder="Nutrient key (e.g., iron)"
                  aria-label="Micronutrient key"
                  className={INPUT_CLASS}
                />
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={row.value}
                  onChange={(e) => updateMicroRow(row.id, 'value', e.target.value)}
                  placeholder="Amount"
                  aria-label="Micronutrient amount"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
                <button
                  type="button"
                  onClick={() => removeMicroRow(row.id)}
                  aria-label={`Remove ${row.key || 'micronutrient'}`}
                  className="flex h-9 w-9 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex flex-col-reverse gap-2 border-t border-zinc-200 pt-4 sm:flex-row sm:justify-end dark:border-zinc-800">
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          <span>
            {isUpdatingInPlace
              ? 'Update Food'
              : isSavingUpdatedCopy
                ? 'Save Updated Copy'
                : 'Save Food'}
          </span>
        </button>
      </div>
    </form>
  );
}
