import type { FoodDetail, FoodPortion, FoodSource, UnitType } from '../api/types';
import { formatQuantity } from './fractions';

export const OZ_TO_G = 28.349523125;
export const LB_TO_G = 453.59237;
export const KG_TO_LB = 2.2046226218;

export interface UnitOption {
  key: string;
  unit_type: UnitType;
  portion_id: number | null;
  label: string;
  grams_per_unit: number | null;
  factor_per_unit: number;
}

export interface ScaledMacros {
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  sodium_mg: number;
  sugar_alcohols_g: number;
  allulose_g: number;
  fructose_g: number;
}

export interface CarbSettingsLike {
  carb_mode?: 'total' | 'net';
  exclude_fiber?: boolean;
  exclude_sugar_alcohols?: boolean;
  exclude_allulose?: boolean;
  exclude_fructose?: boolean;
}

export interface CarbParts {
  fiber_g?: number | null;
  sugar_alcohols_g?: number | null;
  allulose_g?: number | null;
  fructose_g?: number | null;
}

export interface SourceBadgeMeta {
  label: string;
  className: string;
}

function roundGramsLabel(grams: number): string {
  if (!Number.isFinite(grams)) return '0';
  return grams >= 100 ? Math.round(grams).toString() : Number(grams.toFixed(1)).toString();
}

function formatPortionLabel(portion: FoodPortion, grams: number | null): string {
  const trimmed = portion.label.trim();
  if (grams === null || /\(\s*[\d.]+\s*g\s*\)/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed} (${roundGramsLabel(grams)} g)`;
}

function hasPositive(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value) && value > 0;
}

/**
 * Returns all selectable units for a food, aligned with backend resolve_food_unit rules.
 */
export function unitOptionsForFood(food: FoodDetail): UnitOption[] {
  const basisAmount = hasPositive(food.basis_amount) ? food.basis_amount : 1;
  const hasServingSize = hasPositive(food.serving_size_g);
  const options: UnitOption[] = [];

  // 1. Portions (default portions first, preserving relative order)
  const sortedPortions = [...(food.portions ?? [])].sort((a, b) => {
    if (a.is_default === b.is_default) return 0;
    return a.is_default ? -1 : 1;
  });

  for (const portion of sortedPortions) {
    let grams: number | null = null;
    let factor: number | null = null;

    if (hasPositive(portion.gram_weight)) {
      grams = portion.gram_weight;
      if (food.basis_unit === 'g') {
        factor = grams / basisAmount;
      } else if (hasServingSize) {
        factor = (grams / food.serving_size_g!) / basisAmount;
      } else if (hasPositive(portion.serving_multiplier)) {
        factor = portion.serving_multiplier / basisAmount;
      }
    } else if (hasPositive(portion.serving_multiplier)) {
      if (food.basis_unit === 'serving') {
        factor = portion.serving_multiplier / basisAmount;
        grams = hasServingSize ? portion.serving_multiplier * food.serving_size_g! : null;
      } else if (hasServingSize) {
        grams = portion.serving_multiplier * food.serving_size_g!;
        factor = grams / basisAmount;
      }
    }

    if (factor !== null && Number.isFinite(factor) && factor > 0) {
      options.push({
        key: `portion:${portion.id}`,
        unit_type: 'portion',
        portion_id: portion.id,
        label: formatPortionLabel(portion, grams),
        grams_per_unit: grams,
        factor_per_unit: factor,
      });
    }
  }

  // 2. Serving (if basis_unit === 'serving' or serving_size_g is set)
  if (food.basis_unit === 'serving' || hasServingSize) {
    const grams = hasServingSize ? food.serving_size_g! : null;
    const factor =
      food.basis_unit === 'serving' ? 1 / basisAmount : (food.serving_size_g! / basisAmount);

    let label = 'serving';
    if (food.serving_description && food.serving_description.trim()) {
      const desc = food.serving_description.trim();
      label =
        grams !== null && !/\(\s*[\d.]+\s*g\s*\)/i.test(desc)
          ? `serving (${desc}, ${roundGramsLabel(grams)} g)`
          : `serving (${desc})`;
    } else if (grams !== null) {
      label = `serving (${roundGramsLabel(grams)} g)`;
    }

    options.push({
      key: 'serving',
      unit_type: 'serving',
      portion_id: null,
      label,
      grams_per_unit: grams,
      factor_per_unit: factor,
    });
  }

  // 3. Package / box (if package_weight_g or servings_per_package is set and resolvable)
  if (hasPositive(food.package_weight_g) || hasPositive(food.servings_per_package)) {
    let grams: number | null = null;
    let factor: number | null = null;

    if (hasPositive(food.package_weight_g) && food.basis_unit === 'g') {
      grams = food.package_weight_g;
      factor = grams / basisAmount;
    } else if (hasPositive(food.servings_per_package)) {
      if (food.basis_unit === 'serving') {
        factor = food.servings_per_package / basisAmount;
        if (hasPositive(food.package_weight_g)) {
          grams = food.package_weight_g;
        } else if (hasServingSize) {
          grams = food.servings_per_package * food.serving_size_g!;
        } else {
          grams = null;
        }
      } else if (hasServingSize) {
        grams = food.servings_per_package * food.serving_size_g!;
        factor = grams / basisAmount;
      }
    }

    if (factor !== null && Number.isFinite(factor) && factor > 0) {
      let label = 'package / box';
      if (grams !== null) {
        label = `package / box (${roundGramsLabel(grams)} g)`;
      } else if (hasPositive(food.servings_per_package)) {
        label = `package / box (${formatQuantity(food.servings_per_package)} srv)`;
      }
      options.push({
        key: 'package',
        unit_type: 'package',
        portion_id: null,
        label,
        grams_per_unit: grams,
        factor_per_unit: factor,
      });
    }
  }

  // 4. Weight units: g, oz, lb (if basis_unit === 'g' or serving_size_g is set)
  if (food.basis_unit === 'g' || hasServingSize) {
    const gramFactor =
      food.basis_unit === 'g' ? 1 / basisAmount : 1 / food.serving_size_g! / basisAmount;

    options.push(
      {
        key: 'g',
        unit_type: 'g',
        portion_id: null,
        label: 'g',
        grams_per_unit: 1,
        factor_per_unit: gramFactor,
      },
      {
        key: 'oz',
        unit_type: 'oz',
        portion_id: null,
        label: 'oz',
        grams_per_unit: OZ_TO_G,
        factor_per_unit: gramFactor * OZ_TO_G,
      },
      {
        key: 'lb',
        unit_type: 'lb',
        portion_id: null,
        label: 'lb',
        grams_per_unit: LB_TO_G,
        factor_per_unit: gramFactor * LB_TO_G,
      },
    );
  }

  return options;
}

/**
 * Resolve quantity and unit option to basis_factor and resolved_grams matching backend logic.
 */
export function resolveBasisFactor(
  food: FoodDetail,
  quantity: number,
  unit: UnitOption,
): { basis_factor: number; resolved_grams: number | null } {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return {
      basis_factor: 0,
      resolved_grams: unit.grams_per_unit !== null ? 0 : null,
    };
  }

  const basisAmount = hasPositive(food.basis_amount) ? food.basis_amount : 1;
  const hasServingSize = hasPositive(food.serving_size_g);

  if (unit.unit_type === 'g' || unit.unit_type === 'oz' || unit.unit_type === 'lb') {
    const grams =
      unit.unit_type === 'g'
        ? quantity
        : unit.unit_type === 'oz'
          ? quantity * OZ_TO_G
          : quantity * LB_TO_G;
    const factor =
      food.basis_unit === 'g'
        ? grams / basisAmount
        : hasServingSize
          ? grams / food.serving_size_g! / basisAmount
          : 0;
    return { basis_factor: factor, resolved_grams: grams };
  }

  if (unit.unit_type === 'serving') {
    if (food.basis_unit === 'serving') {
      return {
        basis_factor: quantity / basisAmount,
        resolved_grams: hasServingSize ? quantity * food.serving_size_g! : null,
      };
    }
    if (hasServingSize) {
      const grams = quantity * food.serving_size_g!;
      return { basis_factor: grams / basisAmount, resolved_grams: grams };
    }
  }

  if (unit.unit_type === 'package') {
    if (hasPositive(food.package_weight_g) && food.basis_unit === 'g') {
      const grams = quantity * food.package_weight_g;
      return { basis_factor: grams / basisAmount, resolved_grams: grams };
    }
    if (hasPositive(food.servings_per_package)) {
      if (food.basis_unit === 'serving') {
        const factor = (quantity * food.servings_per_package) / basisAmount;
        const grams = hasPositive(food.package_weight_g)
          ? quantity * food.package_weight_g
          : hasServingSize
            ? quantity * food.servings_per_package * food.serving_size_g!
            : null;
        return { basis_factor: factor, resolved_grams: grams };
      }
      if (hasServingSize) {
        const grams = quantity * food.servings_per_package * food.serving_size_g!;
        return { basis_factor: grams / basisAmount, resolved_grams: grams };
      }
    }
  }

  // Fallback / portion unit: use precomputed unit factors
  return {
    basis_factor: unit.factor_per_unit * quantity,
    resolved_grams: unit.grams_per_unit !== null ? unit.grams_per_unit * quantity : null,
  };
}

/**
 * Format a human-readable unit label matching backend diary display conventions.
 */
export function formatEntryUnitLabel(quantity: number, unit: UnitOption, food?: FoodDetail): string {
  const qtyStr = formatQuantity(quantity);
  if (unit.unit_type === 'g' || unit.unit_type === 'oz' || unit.unit_type === 'lb') {
    return `${qtyStr} ${unit.unit_type}`;
  }
  if (unit.unit_type === 'serving') {
    return `${qtyStr} ${quantity === 1 ? 'serving' : 'servings'}`;
  }
  if (unit.unit_type === 'package') {
    return `${qtyStr} ${quantity === 1 ? 'package' : 'packages'}`;
  }
  const portion = food?.portions.find((p) => p.id === unit.portion_id);
  const label = portion ? portion.label : unit.label;
  return `${qtyStr} × ${label}`;
}

/**
 * Infer the matching UnitOption from a persisted FoodLogEntry unit_label string.
 */
export function inferUnitOptionFromLabel(
  options: UnitOption[],
  food: FoodDetail | null,
  unitLabel: string,
): UnitOption | undefined {
  if (options.length === 0) return undefined;

  if (unitLabel.includes(' × ')) {
    const portionLabel = unitLabel.split(' × ').slice(1).join(' × ').trim();
    const portion = food?.portions.find((p) => p.label === portionLabel);
    if (portion) {
      const matched = options.find((opt) => opt.unit_type === 'portion' && opt.portion_id === portion.id);
      if (matched) return matched;
    }
    const labelMatch = options.find(
      (opt) => opt.unit_type === 'portion' && opt.label.toLowerCase().startsWith(portionLabel.toLowerCase()),
    );
    if (labelMatch) return labelMatch;
  }

  const tokens = unitLabel.trim().split(/\s+/);
  const last = tokens.length >= 2 ? tokens[tokens.length - 1].toLowerCase() : '';
  if (last === 'g' || last === 'oz' || last === 'lb') {
    return options.find((opt) => opt.unit_type === last) ?? options[0];
  }
  if (last === 'serving' || last === 'servings') {
    return options.find((opt) => opt.unit_type === 'serving') ?? options[0];
  }
  if (last === 'package' || last === 'packages') {
    return options.find((opt) => opt.unit_type === 'package') ?? options[0];
  }

  return options[0];
}

/**
 * Compute scaled macro values (plus net-carb micronutrient components) for a food and basis factor.
 */
export function computeScaledMacros(food: FoodDetail, basisFactor: number): ScaledMacros {
  const factor = Number.isFinite(basisFactor) && basisFactor > 0 ? basisFactor : 0;
  const microAmount = (key: string): number => {
    const found = food.micronutrients?.find((m) => m.key === key);
    return found && Number.isFinite(found.amount) ? found.amount * factor : 0;
  };
  return {
    calories_kcal: (food.calories_kcal ?? 0) * factor,
    protein_g: (food.protein_g ?? 0) * factor,
    carbs_g: (food.carbs_g ?? 0) * factor,
    fat_g: (food.fat_g ?? 0) * factor,
    fiber_g: (food.fiber_g ?? 0) * factor,
    sugar_g: (food.sugar_g ?? 0) * factor,
    sodium_mg: (food.sodium_mg ?? 0) * factor,
    sugar_alcohols_g: microAmount('sugar_alcohols'),
    allulose_g: microAmount('allulose'),
    fructose_g: microAmount('fructose'),
  };
}

/**
 * Compute Net Carbs by subtracting enabled positive carbohydrate exclusions, clamped to >= 0.
 */
export function computeNetCarbs(
  carbsG: number,
  parts: CarbParts,
  settings?: CarbSettingsLike | null,
): number {
  const base = Number.isFinite(carbsG) ? carbsG : 0;
  const excludeFiber = settings?.exclude_fiber ?? true;
  const excludeSugarAlcohols = settings?.exclude_sugar_alcohols ?? true;
  const excludeAllulose = settings?.exclude_allulose ?? true;
  const excludeFructose = settings?.exclude_fructose ?? false;

  let result = base;
  if (excludeFiber && hasPositive(parts.fiber_g)) {
    result -= parts.fiber_g;
  }
  if (excludeSugarAlcohols && hasPositive(parts.sugar_alcohols_g)) {
    result -= parts.sugar_alcohols_g;
  }
  if (excludeAllulose && hasPositive(parts.allulose_g)) {
    result -= parts.allulose_g;
  }
  if (excludeFructose && hasPositive(parts.fructose_g)) {
    result -= parts.fructose_g;
  }

  return Math.max(0, Number(result.toFixed(4)));
}

/**
 * Return a human-readable formula string describing active Net Carbs exclusions.
 */
export function netCarbsFormulaText(settings?: CarbSettingsLike | null): string {
  const parts = ['Total Carbs'];
  if (settings?.exclude_fiber ?? true) parts.push('Fiber');
  if (settings?.exclude_sugar_alcohols ?? true) parts.push('Sugar Alcohols');
  if (settings?.exclude_allulose ?? true) parts.push('Allulose');
  if (settings?.exclude_fructose ?? false) parts.push('Fructose');
  return `Net Carbs = ${parts.join(' - ')}`;
}

/**
 * Convert stored weight in kg to display value in user's preferred unit system.
 */
export function displayWeightValue(weightKg: number, unitSystem: 'metric' | 'imperial'): number {
  const raw = unitSystem === 'imperial' ? weightKg * KG_TO_LB : weightKg;
  return Number(raw.toFixed(1));
}

/**
 * Format stored weight in kg for display.
 */
export function formatWeight(weightKg: number, unitSystem: 'metric' | 'imperial'): string {
  const value = displayWeightValue(weightKg, unitSystem);
  return `${value.toFixed(1)} ${unitSystem === 'imperial' ? 'lb' : 'kg'}`;
}

/**
 * Return concise badge label and Tailwind classes for a food source.
 */
export function sourceBadgeMeta(source: FoodSource): SourceBadgeMeta {
  switch (source) {
    case 'usda_foundation':
      return {
        label: 'USDA',
        className:
          'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300',
      };
    case 'usda_sr_legacy':
      return {
        label: 'SR',
        className:
          'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300',
      };
    case 'recipe':
      return {
        label: 'Recipe',
        className:
          'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300',
      };
    case 'custom':
      return {
        label: 'Custom',
        className:
          'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-800/70 dark:bg-violet-950/60 dark:text-violet-300',
      };
    case 'open_food_facts':
      return {
        label: 'OFF',
        className:
          'border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-800/70 dark:bg-orange-950/60 dark:text-orange-300',
      };
    case 'gemini_label':
      return {
        label: 'Label',
        className:
          'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/60 dark:text-indigo-300',
      };
  }
}

function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Return today's local calendar date formatted as YYYY-MM-DD.
 */
export function todayIsoDate(): string {
  return formatLocalDate(new Date());
}

/**
 * Shift a YYYY-MM-DD date string by deltaDays using local calendar arithmetic.
 */
export function shiftIsoDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) {
    return todayIsoDate();
  }
  const dt = new Date(y, m - 1, d + deltaDays);
  return formatLocalDate(dt);
}
