import { describe, expect, it } from 'vitest';
import type { FoodDetail } from '../../api/types';
import { formatQuantity, isFractionSyntax, parseFraction } from '../fractions';
import {
  computeNetCarbs,
  computeScaledMacros,
  displayWeightValue,
  formatWeight,
  inferUnitOptionFromLabel,
  KG_TO_LB,
  LB_TO_G,
  netCarbsFormulaText,
  OZ_TO_G,
  resolveBasisFactor,
  shiftIsoDate,
  unitOptionsForFood,
} from '../units';

function makeFood(overrides: Partial<FoodDetail> = {}): FoodDetail {
  return {
    id: 1,
    owner_user_id: null,
    source: 'usda_foundation',
    name: 'Test Food',
    brand: null,
    category: null,
    barcode: null,
    basis_unit: 'g',
    basis_amount: 100,
    serving_size_g: 56,
    serving_description: '2 oz dry',
    package_weight_g: 454,
    servings_per_package: 8,
    calories_kcal: 360,
    protein_g: 13,
    carbs_g: 74,
    fat_g: 1.5,
    fiber_g: 3,
    sugar_g: 2,
    sodium_mg: 5,
    added_sugar_g: 0,
    saturated_fat_g: 0.3,
    trans_fat_g: 0,
    cholesterol_mg: 0,
    is_archived: false,
    portions: [],
    micronutrients: [],
    ...overrides,
  };
}

describe('parseFraction', () => {
  it('parses integers and decimals', () => {
    expect(parseFraction('2')).toBe(2);
    expect(parseFraction('0.5')).toBe(0.5);
    expect(parseFraction('.25')).toBe(0.25);
    expect(parseFraction(' 1.75 ')).toBe(1.75);
    expect(parseFraction('3.')).toBe(3);
  });

  it('parses simple fractions', () => {
    expect(parseFraction('1/2')).toBe(0.5);
    expect(parseFraction('1/3')).toBeCloseTo(1 / 3, 6);
    expect(parseFraction('3/4')).toBe(0.75);
    expect(parseFraction('2 / 5')).toBe(0.4);
  });

  it('parses mixed numbers', () => {
    expect(parseFraction('1 1/2')).toBe(1.5);
    expect(parseFraction('2 1/4')).toBe(2.25);
    expect(parseFraction('1   1/3')).toBeCloseTo(4 / 3, 6);
  });

  it('parses Unicode fractions and mixed Unicode numbers', () => {
    expect(parseFraction('½')).toBe(0.5);
    expect(parseFraction('⅓')).toBeCloseTo(1 / 3, 6);
    expect(parseFraction('⅔')).toBeCloseTo(2 / 3, 6);
    expect(parseFraction('¼')).toBe(0.25);
    expect(parseFraction('¾')).toBe(0.75);
    expect(parseFraction('⅛')).toBe(0.125);
    expect(parseFraction('1½')).toBe(1.5);
    expect(parseFraction('2 ¼')).toBe(2.25);
  });

  it('rejects zero, negative values, division by zero, and invalid strings', () => {
    expect(parseFraction('')).toBeNull();
    expect(parseFraction('   ')).toBeNull();
    expect(parseFraction('0')).toBeNull();
    expect(parseFraction('0.0')).toBeNull();
    expect(parseFraction('0/4')).toBeNull();
    expect(parseFraction('1/0')).toBeNull();
    expect(parseFraction('2 1/0')).toBeNull();
    expect(parseFraction('-1')).toBeNull();
    expect(parseFraction('-1/2')).toBeNull();
    expect(parseFraction('+1')).toBeNull();
    expect(parseFraction('abc')).toBeNull();
    expect(parseFraction('1/2/3')).toBeNull();
    expect(parseFraction('1 /')).toBeNull();
    expect(parseFraction('/2')).toBeNull();
    expect(parseFraction('1.2.3')).toBeNull();
    expect(parseFraction('.')).toBeNull();
  });
});

describe('formatQuantity', () => {
  it('formats quantities concisely', () => {
    expect(formatQuantity(1)).toBe('1');
    expect(formatQuantity(0.5)).toBe('0.5');
    expect(formatQuantity(1.25)).toBe('1.25');
    expect(formatQuantity(4 / 3)).toBe('1.33');
    expect(formatQuantity(0)).toBe('0');
    expect(formatQuantity(-0)).toBe('0');
  });
});

describe('isFractionSyntax', () => {
  it('detects ASCII and Unicode fractions', () => {
    expect(isFractionSyntax('1/2')).toBe(true);
    expect(isFractionSyntax('1 1/3')).toBe(true);
    expect(isFractionSyntax('½')).toBe(true);
    expect(isFractionSyntax('0.5')).toBe(false);
    expect(isFractionSyntax('2')).toBe(false);
  });
});

describe('unitOptionsForFood & resolveBasisFactor', () => {
  it('scales 0.5 box (package) of pasta accurately', () => {
    const pasta = makeFood({
      name: 'Spaghetti',
      basis_unit: 'g',
      basis_amount: 100,
      serving_size_g: 56,
      package_weight_g: 454,
      servings_per_package: 8,
      calories_kcal: 360,
      protein_g: 13,
      carbs_g: 74,
      fat_g: 1.5,
      fiber_g: 3,
      sugar_g: 2,
      sodium_mg: 5,
    });

    const options = unitOptionsForFood(pasta);
    const pkgOption = options.find((o) => o.unit_type === 'package');
    expect(pkgOption).toBeDefined();
    expect(pkgOption?.label).toContain('package / box');

    const { basis_factor, resolved_grams } = resolveBasisFactor(pasta, 0.5, pkgOption!);
    expect(resolved_grams).toBeCloseTo(227, 4);
    expect(basis_factor).toBeCloseTo(2.27, 4);

    const macros = computeScaledMacros(pasta, basis_factor);
    expect(macros.calories_kcal).toBeCloseTo(360 * 2.27, 2);
    expect(macros.protein_g).toBeCloseTo(13 * 2.27, 2);
    expect(macros.carbs_g).toBeCloseTo(74 * 2.27, 2);
    expect(macros.fat_g).toBeCloseTo(1.5 * 2.27, 2);
  });

  it('scales gram, oz, and lb units on gram-basis food', () => {
    const oats = makeFood({
      basis_unit: 'g',
      basis_amount: 100,
      serving_size_g: 40,
      package_weight_g: null,
      servings_per_package: null,
      calories_kcal: 389,
      protein_g: 16.9,
      carbs_g: 66.3,
      fat_g: 6.9,
    });

    const options = unitOptionsForFood(oats);
    expect(options.find((o) => o.unit_type === 'package')).toBeUndefined();

    const gOpt = options.find((o) => o.unit_type === 'g')!;
    const ozOpt = options.find((o) => o.unit_type === 'oz')!;
    const lbOpt = options.find((o) => o.unit_type === 'lb')!;

    expect(resolveBasisFactor(oats, 50, gOpt)).toEqual({
      basis_factor: 0.5,
      resolved_grams: 50,
    });
    expect(resolveBasisFactor(oats, 1, ozOpt).resolved_grams).toBeCloseTo(OZ_TO_G, 5);
    expect(resolveBasisFactor(oats, 1, lbOpt).resolved_grams).toBeCloseTo(LB_TO_G, 5);
  });

  it('handles serving-basis food with and without serving_size_g', () => {
    const bar = makeFood({
      basis_unit: 'serving',
      basis_amount: 1,
      serving_size_g: 60,
      package_weight_g: null,
      servings_per_package: 12,
      calories_kcal: 200,
      protein_g: 20,
      carbs_g: 22,
      fat_g: 6,
      fiber_g: null,
      sugar_g: null,
      sodium_mg: 180,
    });

    const opts = unitOptionsForFood(bar);
    const srvOpt = opts.find((o) => o.unit_type === 'serving')!;
    const gOpt = opts.find((o) => o.unit_type === 'g')!;
    const pkgOpt = opts.find((o) => o.unit_type === 'package')!;

    expect(resolveBasisFactor(bar, 1.5, srvOpt)).toEqual({
      basis_factor: 1.5,
      resolved_grams: 90,
    });
    expect(resolveBasisFactor(bar, 30, gOpt)).toEqual({
      basis_factor: 0.5,
      resolved_grams: 30,
    });
    expect(resolveBasisFactor(bar, 1, pkgOpt)).toEqual({
      basis_factor: 12,
      resolved_grams: 720,
    });

    const scaled = computeScaledMacros(bar, 1.5);
    expect(scaled.calories_kcal).toBe(300);
    expect(scaled.fiber_g).toBe(0);
    expect(scaled.sodium_mg).toBe(270);

    const noWeightServingFood = makeFood({
      basis_unit: 'serving',
      basis_amount: 1,
      serving_size_g: null,
      package_weight_g: null,
      servings_per_package: null,
      portions: [],
    });
    const limitedOpts = unitOptionsForFood(noWeightServingFood);
    expect(limitedOpts.map((o) => o.unit_type)).toEqual(['serving']);
    expect(resolveBasisFactor(noWeightServingFood, 2, limitedOpts[0])).toEqual({
      basis_factor: 2,
      resolved_grams: null,
    });
  });

  it('orders default portions first and infers persisted unit labels', () => {
    const food = makeFood({
      portions: [
        { id: 10, label: 'tbsp', gram_weight: 15, serving_multiplier: null, is_default: false },
        { id: 20, label: 'cup', gram_weight: 240, serving_multiplier: null, is_default: true },
      ],
    });
    const options = unitOptionsForFood(food);
    expect(options[0].unit_type).toBe('portion');
    expect(options[0].portion_id).toBe(20);

    expect(inferUnitOptionFromLabel(options, food, '1 × cup')?.portion_id).toBe(20);
    expect(inferUnitOptionFromLabel(options, food, '100 g')?.unit_type).toBe('g');
    expect(inferUnitOptionFromLabel(options, food, '0.5 package')?.unit_type).toBe('package');
  });
});

describe('weight and date helpers', () => {
  it('converts and formats weights accurately', () => {
    expect(displayWeightValue(80, 'metric')).toBe(80);
    expect(formatWeight(80, 'metric')).toBe('80.0 kg');
    expect(displayWeightValue(80, 'imperial')).toBeCloseTo(Number((80 * KG_TO_LB).toFixed(1)), 1);
    expect(formatWeight(80, 'imperial')).toBe(`${(80 * KG_TO_LB).toFixed(1)} lb`);
  });

  it('shifts ISO dates across month boundaries', () => {
    expect(shiftIsoDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftIsoDate('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('computeNetCarbs & netCarbsFormulaText', () => {
  const parts = {
    fiber_g: 8,
    sugar_alcohols_g: 6,
    allulose_g: 4,
    fructose_g: 2,
  };

  it('uses default exclusions (fiber, sugar alcohols, allulose)', () => {
    expect(computeNetCarbs(25, parts)).toBe(7);
    expect(netCarbsFormulaText()).toBe(
      'Net Carbs = Total Carbs - Fiber - Sugar Alcohols - Allulose',
    );
  });

  it('respects each individual toggle', () => {
    expect(
      computeNetCarbs(25, parts, {
        exclude_fiber: true,
        exclude_sugar_alcohols: true,
        exclude_allulose: true,
        exclude_fructose: true,
      }),
    ).toBe(5);
    expect(
      netCarbsFormulaText({
        exclude_fiber: true,
        exclude_sugar_alcohols: true,
        exclude_allulose: true,
        exclude_fructose: true,
      }),
    ).toBe('Net Carbs = Total Carbs - Fiber - Sugar Alcohols - Allulose - Fructose');

    expect(
      computeNetCarbs(25, parts, {
        exclude_fiber: true,
        exclude_sugar_alcohols: false,
        exclude_allulose: false,
        exclude_fructose: false,
      }),
    ).toBe(17);

    expect(
      computeNetCarbs(25, parts, {
        exclude_fiber: false,
        exclude_sugar_alcohols: false,
        exclude_allulose: false,
        exclude_fructose: false,
      }),
    ).toBe(25);
    expect(
      netCarbsFormulaText({
        exclude_fiber: false,
        exclude_sugar_alcohols: false,
        exclude_allulose: false,
        exclude_fructose: false,
      }),
    ).toBe('Net Carbs = Total Carbs');
  });

  it('clamps to zero and ignores null or non-positive parts', () => {
    expect(computeNetCarbs(10, parts)).toBe(0);
    expect(
      computeNetCarbs(15, {
        fiber_g: -3,
        sugar_alcohols_g: null,
        allulose_g: undefined,
        fructose_g: 0,
      }),
    ).toBe(15);
  });

  it('scales sugar_alcohols, allulose, and fructose from micronutrients', () => {
    const bar = makeFood({
      basis_unit: 'serving',
      basis_amount: 1,
      carbs_g: 25,
      fiber_g: 8,
      micronutrients: [
        {
          key: 'sugar_alcohols',
          name: 'Sugar Alcohols',
          unit: 'g',
          category: 'other',
          amount: 6,
          fda_daily_value: null,
          percent_dv: null,
        },
        {
          key: 'allulose',
          name: 'Allulose',
          unit: 'g',
          category: 'other',
          amount: 4,
          fda_daily_value: null,
          percent_dv: null,
        },
        {
          key: 'fructose',
          name: 'Fructose',
          unit: 'g',
          category: 'other',
          amount: 2,
          fda_daily_value: null,
          percent_dv: null,
        },
      ],
    });
    const scaled = computeScaledMacros(bar, 1.5);
    expect(scaled.sugar_alcohols_g).toBe(9);
    expect(scaled.allulose_g).toBe(6);
    expect(scaled.fructose_g).toBe(3);
    expect(computeNetCarbs(scaled.carbs_g, scaled)).toBe(10.5);
  });
});
