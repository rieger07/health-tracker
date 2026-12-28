import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { AlertCircle, Camera, ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import { ApiError, createFood, uploadFoodImage } from '../api/client';
import type { FoodDetail } from '../api/types';
import { resizeImageForUpload } from '../utils/imageResize';
import { FoodThumbnail } from './FoodThumbnail';

export interface CustomFoodModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (food: FoodDetail) => void;
  initialBarcode?: string;
  initialName?: string;
}

function parseOptionalNonNegative(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function parseOptionalPositive(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

export function CustomFoodModal({
  isOpen,
  onClose,
  onCreated,
  initialBarcode = '',
  initialName = '',
}: CustomFoodModalProps) {
  const [name, setName] = useState(initialName);
  const [brand, setBrand] = useState('');
  const [barcode, setBarcode] = useState(initialBarcode);
  const [basisUnit, setBasisUnit] = useState<'serving' | 'g'>('serving');
  const [servingSizeG, setServingSizeG] = useState('');
  const [servingDescription, setServingDescription] = useState('');
  const [packageWeightG, setPackageWeightG] = useState('');
  const [servingsPerPackage, setServingsPerPackage] = useState('');

  const [calories, setCalories] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');

  const [fiber, setFiber] = useState('');
  const [sugar, setSugar] = useState('');
  const [addedSugar, setAddedSugar] = useState('');
  const [saturatedFat, setSaturatedFat] = useState('');
  const [transFat, setTransFat] = useState('');
  const [cholesterol, setCholesterol] = useState('');
  const [sodium, setSodium] = useState('');
  const [sugarAlcohols, setSugarAlcohols] = useState('');
  const [allulose, setAllulose] = useState('');
  const [fructose, setFructose] = useState('');

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setName(initialName);
    setBrand('');
    setBarcode(initialBarcode);
    setBasisUnit('serving');
    setServingSizeG('');
    setServingDescription('');
    setPackageWeightG('');
    setServingsPerPackage('');
    setCalories('');
    setProtein('');
    setCarbs('');
    setFat('');
    setFiber('');
    setSugar('');
    setAddedSugar('');
    setSaturatedFat('');
    setTransFat('');
    setCholesterol('');
    setSodium('');
    setSugarAlcohols('');
    setAllulose('');
    setFructose('');
    setPhotoFile(null);
    setError(null);
  }, [isOpen, initialBarcode, initialName]);

  useEffect(() => {
    if (!photoFile) {
      setPhotoPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [photoFile]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Food name is required.');
      return;
    }

    const calNum = parseOptionalNonNegative(calories);
    const proNum = parseOptionalNonNegative(protein);
    const carbNum = parseOptionalNonNegative(carbs);
    const fatNum = parseOptionalNonNegative(fat);

    if (calNum === null || proNum === null || carbNum === null || fatNum === null) {
      setError('Enter valid non-negative values for calories, protein, carbs, and fat.');
      return;
    }

    const srvSize = parseOptionalPositive(servingSizeG);
    if (servingSizeG.trim() && srvSize === null) {
      setError('Serving size (g) must be a positive number.');
      return;
    }

    const pkgWeight = parseOptionalPositive(packageWeightG);
    if (packageWeightG.trim() && pkgWeight === null) {
      setError('Package weight (g) must be a positive number.');
      return;
    }

    const srvPerPkg = parseOptionalPositive(servingsPerPackage);
    if (servingsPerPackage.trim() && srvPerPkg === null) {
      setError('Servings per package must be a positive number.');
      return;
    }

    const micronutrients: Record<string, number> = {};
    const saNum = parseOptionalNonNegative(sugarAlcohols);
    const alluNum = parseOptionalNonNegative(allulose);
    const frucNum = parseOptionalNonNegative(fructose);
    if (saNum !== null) micronutrients.sugar_alcohols = saNum;
    if (alluNum !== null) micronutrients.allulose = alluNum;
    if (frucNum !== null) micronutrients.fructose = frucNum;

    setSubmitting(true);
    try {
      const created = await createFood({
        name: trimmedName,
        brand: brand.trim() || null,
        barcode: barcode.trim() || null,
        source: 'custom',
        basis_unit: basisUnit,
        basis_amount: basisUnit === 'g' ? 100 : 1,
        serving_size_g: srvSize,
        serving_description: servingDescription.trim() || null,
        package_weight_g: pkgWeight,
        servings_per_package: srvPerPkg,
        calories_kcal: calNum,
        protein_g: proNum,
        carbs_g: carbNum,
        fat_g: fatNum,
        fiber_g: parseOptionalNonNegative(fiber),
        sugar_g: parseOptionalNonNegative(sugar),
        added_sugar_g: parseOptionalNonNegative(addedSugar),
        saturated_fat_g: parseOptionalNonNegative(saturatedFat),
        trans_fat_g: parseOptionalNonNegative(transFat),
        cholesterol_mg: parseOptionalNonNegative(cholesterol),
        sodium_mg: parseOptionalNonNegative(sodium),
        micronutrients: Object.keys(micronutrients).length > 0 ? micronutrients : undefined,
      });
      if (photoFile) {
        try {
          const resized = await resizeImageForUpload(photoFile, 800, 0.82);
          const uploaded = await uploadFoodImage(created.id, resized);
          onCreated({ ...created, image_url: uploaded.image_url });
          return;
        } catch {
          // Keep the newly created food even if optional thumbnail upload fails.
        }
      }
      onCreated(created);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Could not create custom food.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-food-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-lg sm:rounded-lg">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
          <h2
            id="custom-food-title"
            className="text-base font-semibold text-zinc-900 dark:text-zinc-100"
          >
            Create Custom Food
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <span className={LABEL_CLASS}>Photo (Optional)</span>
                <div className="flex items-center gap-3 rounded-md border border-zinc-200 bg-zinc-50/70 p-2.5 dark:border-zinc-800 dark:bg-zinc-950/60">
                  <FoodThumbnail
                    imageUrl={photoPreviewUrl}
                    alt={name.trim() || 'Custom food preview'}
                    size="lg"
                    kind="food"
                  />
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    <input
                      ref={cameraInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        const file = e.target.files?.[0] ?? null;
                        if (file) setPhotoFile(file);
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={uploadInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        const file = e.target.files?.[0] ?? null;
                        if (file) setPhotoFile(file);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>Take Photo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => uploadInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <ImagePlus className="h-3.5 w-3.5" />
                      <span>Upload Image</span>
                    </button>
                    {photoFile && (
                      <button
                        type="button"
                        onClick={() => setPhotoFile(null)}
                        className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Clear</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="cf-name" className={LABEL_CLASS}>
                  Name *
                </label>
                <input
                  id="cf-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Greek Yogurt, Plain"
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label htmlFor="cf-brand" className={LABEL_CLASS}>
                  Brand
                </label>
                <input
                  id="cf-brand"
                  type="text"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="Optional"
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label htmlFor="cf-barcode" className={LABEL_CLASS}>
                  Barcode
                </label>
                <input
                  id="cf-barcode"
                  type="text"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  placeholder="Optional"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
            </div>

            {/* Nutrition Basis Toggle */}
            <div>
              <span className={LABEL_CLASS}>Nutrition Values Are Per</span>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'serving', label: 'Per Serving' },
                    { id: 'g', label: 'Per 100g' },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setBasisUnit(option.id)}
                    className={[
                      'rounded-md border px-3 py-2 text-xs font-medium transition-colors',
                      basisUnit === option.id
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800',
                    ].join(' ')}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Serving & Package */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="cf-srv-g" className={LABEL_CLASS}>
                  Serving Size (g)
                </label>
                <input
                  id="cf-srv-g"
                  type="number"
                  min="0"
                  step="any"
                  value={servingSizeG}
                  onChange={(e) => setServingSizeG(e.target.value)}
                  placeholder="e.g. 56"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="cf-srv-desc" className={LABEL_CLASS}>
                  Serving Desc
                </label>
                <input
                  id="cf-srv-desc"
                  type="text"
                  value={servingDescription}
                  onChange={(e) => setServingDescription(e.target.value)}
                  placeholder="e.g. 1 bar, 2 tbsp"
                  className={INPUT_CLASS}
                />
              </div>
              <div>
                <label htmlFor="cf-pkg-g" className={LABEL_CLASS}>
                  Package Weight (g)
                </label>
                <input
                  id="cf-pkg-g"
                  type="number"
                  min="0"
                  step="any"
                  value={packageWeightG}
                  onChange={(e) => setPackageWeightG(e.target.value)}
                  placeholder="Optional"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="cf-srv-pkg" className={LABEL_CLASS}>
                  Servings / Package
                </label>
                <input
                  id="cf-srv-pkg"
                  type="number"
                  min="0"
                  step="any"
                  value={servingsPerPackage}
                  onChange={(e) => setServingsPerPackage(e.target.value)}
                  placeholder="Optional"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
            </div>

            {/* Core Macros */}
            <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <p className="mb-2.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Core Macros ({basisUnit === 'g' ? 'per 100g' : 'per serving'})
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label htmlFor="cf-cal" className={LABEL_CLASS}>
                    Calories *
                  </label>
                  <input
                    id="cf-cal"
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={calories}
                    onChange={(e) => setCalories(e.target.value)}
                    placeholder="kcal"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-pro" className={LABEL_CLASS}>
                    Protein (g) *
                  </label>
                  <input
                    id="cf-pro"
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={protein}
                    onChange={(e) => setProtein(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-carbs" className={LABEL_CLASS}>
                    Carbs (g) *
                  </label>
                  <input
                    id="cf-carbs"
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={carbs}
                    onChange={(e) => setCarbs(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-fat" className={LABEL_CLASS}>
                    Fat (g) *
                  </label>
                  <input
                    id="cf-fat"
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={fat}
                    onChange={(e) => setFat(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
              </div>
            </div>

            {/* Additional Label Nutrients */}
            <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <p className="mb-2.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Additional Label Details (Optional)
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="cf-fiber" className={LABEL_CLASS}>
                    Fiber (g)
                  </label>
                  <input
                    id="cf-fiber"
                    type="number"
                    min="0"
                    step="any"
                    value={fiber}
                    onChange={(e) => setFiber(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-sugar" className={LABEL_CLASS}>
                    Sugar (g)
                  </label>
                  <input
                    id="cf-sugar"
                    type="number"
                    min="0"
                    step="any"
                    value={sugar}
                    onChange={(e) => setSugar(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-added-sugar" className={LABEL_CLASS}>
                    Added Sugar (g)
                  </label>
                  <input
                    id="cf-added-sugar"
                    type="number"
                    min="0"
                    step="any"
                    value={addedSugar}
                    onChange={(e) => setAddedSugar(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-sat-fat" className={LABEL_CLASS}>
                    Sat. Fat (g)
                  </label>
                  <input
                    id="cf-sat-fat"
                    type="number"
                    min="0"
                    step="any"
                    value={saturatedFat}
                    onChange={(e) => setSaturatedFat(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-trans-fat" className={LABEL_CLASS}>
                    Trans Fat (g)
                  </label>
                  <input
                    id="cf-trans-fat"
                    type="number"
                    min="0"
                    step="any"
                    value={transFat}
                    onChange={(e) => setTransFat(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-chol" className={LABEL_CLASS}>
                    Cholesterol (mg)
                  </label>
                  <input
                    id="cf-chol"
                    type="number"
                    min="0"
                    step="any"
                    value={cholesterol}
                    onChange={(e) => setCholesterol(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-sodium" className={LABEL_CLASS}>
                    Sodium (mg)
                  </label>
                  <input
                    id="cf-sodium"
                    type="number"
                    min="0"
                    step="any"
                    value={sodium}
                    onChange={(e) => setSodium(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-sugar-alcohols" className={LABEL_CLASS}>
                    Sugar Alcohols (g)
                  </label>
                  <input
                    id="cf-sugar-alcohols"
                    type="number"
                    min="0"
                    step="any"
                    value={sugarAlcohols}
                    onChange={(e) => setSugarAlcohols(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-allulose" className={LABEL_CLASS}>
                    Allulose (g)
                  </label>
                  <input
                    id="cf-allulose"
                    type="number"
                    min="0"
                    step="any"
                    value={allulose}
                    onChange={(e) => setAllulose(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="cf-fructose" className={LABEL_CLASS}>
                    Fructose (g)
                  </label>
                  <input
                    id="cf-fructose"
                    type="number"
                    min="0"
                    step="any"
                    value={fructose}
                    onChange={(e) => setFructose(e.target.value)}
                    placeholder="0"
                    className={`${INPUT_CLASS} tabular-nums`}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-5 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Save Food</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
