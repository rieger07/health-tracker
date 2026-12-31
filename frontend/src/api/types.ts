export interface AppConfig {
  app_name: string;
  gemini_enabled: boolean;
  allow_registration: boolean;
  usda_food_count: number;
}

export interface User {
  id: number;
  email: string;
  display_name: string;
  is_admin: boolean;
  unit_system: 'metric' | 'imperial';
  created_at: string;
}

export type CarbMode = 'total' | 'net';

export interface UserGoals {
  id?: number;
  effective_from?: string;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sodium_mg: number;
  sugar_g: number;
  carb_mode?: CarbMode;
  exclude_fiber?: boolean;
  exclude_sugar_alcohols?: boolean;
  exclude_allulose?: boolean;
  exclude_fructose?: boolean;
}

export type FoodSource =
  | 'usda_foundation'
  | 'usda_sr_legacy'
  | 'open_food_facts'
  | 'gemini_label'
  | 'custom'
  | 'recipe';

export type UnitType = 'g' | 'oz' | 'lb' | 'portion' | 'serving' | 'package';

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'supplement';

export interface FoodPortion {
  id: number;
  label: string;
  gram_weight: number | null;
  serving_multiplier: number | null;
  is_default: boolean;
}

export interface NutrientAmount {
  key: string;
  name: string;
  unit: string;
  category: string;
  amount: number;
  fda_daily_value: number | null;
  percent_dv: number | null;
}

export interface FoodSummary {
  id: number;
  owner_user_id: number | null;
  owner_name?: string | null;
  source: FoodSource;
  name: string;
  brand: string | null;
  category: string | null;
  barcode: string | null;
  image_url?: string | null;
  basis_unit: 'g' | 'serving';
  basis_amount: number;
  serving_size_g: number | null;
  serving_description: string | null;
  package_weight_g: number | null;
  servings_per_package: number | null;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FoodDetail extends FoodSummary {
  added_sugar_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  cholesterol_mg: number | null;
  is_archived: boolean;
  portions: FoodPortion[];
  micronutrients: NutrientAmount[];
  recipe_id?: number | null;
}

export type FoodLibraryScope = 'all' | 'mine' | 'shared' | 'scanned';

export type FoodLibrarySort = 'updated' | 'created' | 'name';

export interface FoodLibraryCounts {
  all: number;
  mine: number;
  shared: number;
  scanned: number;
}

export interface FoodLibraryOut {
  items: FoodSummary[];
  total: number;
  counts: FoodLibraryCounts;
}

export interface FoodCreateInput {
  name: string;
  brand?: string | null;
  category?: string | null;
  barcode?: string | null;
  source?: FoodSource;
  basis_unit?: 'g' | 'serving';
  basis_amount?: number;
  serving_size_g?: number | null;
  serving_description?: string | null;
  package_weight_g?: number | null;
  servings_per_package?: number | null;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g?: number | null;
  sugar_g?: number | null;
  added_sugar_g?: number | null;
  saturated_fat_g?: number | null;
  trans_fat_g?: number | null;
  cholesterol_mg?: number | null;
  sodium_mg?: number | null;
  micronutrients?: Record<string, number>;
  portions?: Array<{
    label: string;
    gram_weight?: number | null;
    serving_multiplier?: number | null;
    is_default?: boolean;
  }>;
}

export interface BarcodeLookupResult {
  found: boolean;
  barcode: string;
  gemini_enabled: boolean;
  food: FoodDetail | null;
  source: string | null;
}

export interface LabelExtractionDraft {
  name: string | null;
  brand: string | null;
  barcode: string | null;
  serving_size_g: number | null;
  serving_description: string | null;
  servings_per_package: number | null;
  package_weight_g: number | null;
  calories_kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  sugar_g: number | null;
  added_sugar_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  cholesterol_mg: number | null;
  sodium_mg: number | null;
  micronutrients: Record<string, number>;
  warnings: string[];
}

export interface RecipeIngredientIn {
  ingredient_food_id: number;
  quantity: number;
  unit_type: UnitType;
  portion_id?: number | null;
}

export interface RecipeMacrosOut {
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  added_sugar_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  cholesterol_mg: number | null;
  sodium_mg: number | null;
}

export interface RecipeIngredientOut {
  id: number;
  ingredient_food_id: number;
  ingredient_name: string;
  ingredient_brand: string | null;
  quantity: number;
  unit_type: UnitType;
  portion_id: number | null;
  portion_label: string | null;
  unit_label: string;
  resolved_grams: number | null;
  basis_factor: number;
  sort_order: number;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
}

export interface RecipeSummary {
  id: number;
  food_id: number;
  owner_user_id?: number;
  owner_name?: string | null;
  is_owner?: boolean;
  name: string;
  category?: string | null;
  tags?: string[];
  image_url?: string | null;
  servings_yield: number;
  total_cooked_weight_g: number | null;
  ingredient_count: number;
  per_serving: RecipeMacrosOut;
  total_macros: RecipeMacrosOut;
  created_at: string;
  updated_at: string;
}

export interface RecipeDetail extends RecipeSummary {
  instructions: string | null;
  basis_unit: 'g' | 'serving';
  basis_amount: number;
  serving_size_g: number | null;
  ingredients: RecipeIngredientOut[];
  micronutrients_total: NutrientAmount[];
  micronutrients_per_serving: NutrientAmount[];
}

export interface RecipeWriteInput {
  name: string;
  category?: string | null;
  tags?: string[];
  instructions?: string | null;
  servings_yield: number;
  total_cooked_weight_g?: number | null;
  ingredients: RecipeIngredientIn[];
}

export interface FoodImageOut {
  food_id: number;
  image_url: string;
}

export interface FoodLogEntry {
  id: number;
  log_date: string;
  meal_slot: MealSlot;
  food_id: number | null;
  food_name_snapshot: string;
  image_url?: string | null;
  quantity: number;
  unit_label: string;
  resolved_grams: number | null;
  basis_factor: number;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  net_carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  added_sugar_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  cholesterol_mg: number | null;
  sodium_mg: number | null;
  micronutrients: Record<string, number>;
  created_at: string;
}

export interface FoodLogCreateInput {
  log_date: string;
  meal_slot: MealSlot;
  food_id: number;
  quantity: number;
  unit_type: UnitType;
  portion_id?: number | null;
}

export interface FoodLogUpdateInput {
  meal_slot?: MealSlot;
  quantity?: number;
  unit_type?: UnitType;
  portion_id?: number | null;
}

export interface MicroSummaryItem {
  key: string;
  name: string;
  unit: string;
  category: string;
  total_amount: number;
  fda_daily_value: number | null;
  percent_dv: number | null;
  entry_count: number;
  total_entries: number;
}

export interface DailyDiaryOut {
  date: string;
  goals: UserGoals;
  totals: {
    calories_kcal: number;
    protein_g: number;
    carbs_g: number;
    net_carbs_g: number;
    fat_g: number;
    fiber_g: number;
    sugar_g: number;
    sugar_alcohols_g: number;
    allulose_g: number;
    fructose_g: number;
    added_sugar_g: number;
    saturated_fat_g: number;
    trans_fat_g: number;
    cholesterol_mg: number;
    sodium_mg: number;
  };
  meals: Record<MealSlot, FoodLogEntry[]>;
  micronutrients: MicroSummaryItem[];
  entry_count: number;
  dri_basis?: 'nih_dri' | 'fda_dv';
  dri_label?: string | null;
}

export interface DailySummaryPoint {
  date: string;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  net_carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g?: number;
  sodium_mg?: number;
  entry_count: number;
}

export interface WeightEntry {
  id: number;
  log_date: string;
  weight_kg: number;
  note: string | null;
}

export interface WeightMovingAvgPoint {
  log_date: string;
  avg_weight_kg: number;
}

export type WeightPredictionConfidence = 'insufficient' | 'low' | 'medium' | 'high';

export type WeightBehaviorStatus =
  | 'insufficient_data'
  | 'ahead'
  | 'on_track'
  | 'slower'
  | 'opposite';

export type WeightPredictedBasis = 'calories' | 'plan' | 'none';

export interface WeightTrajectoryPoint {
  log_date: string;
  predicted_weight_kg: number | null;
  projected_actual_kg: number | null;
  projected_planned_kg: number | null;
}

export interface WeightPrediction {
  confidence: WeightPredictionConfidence;
  span_days: number;
  weight_entries_count: number;
  calorie_logged_days: number;
  start_trend_weight_kg: number | null;
  current_trend_weight_kg: number | null;
  observed_change_kg: number | null;
  predicted_change_kg: number | null;
  actual_rate_kg_per_week: number | null;
  actual_rate_kg_per_month: number | null;
  predicted_rate_kg_per_week: number | null;
  predicted_rate_kg_per_month: number | null;
  planned_rate_kg_per_week: number | null;
  planned_rate_kg_per_month: number | null;
  avg_daily_intake_kcal: number | null;
  formula_tdee_kcal: number | null;
  observed_tdee_kcal: number | null;
  tdee_variance_kcal: number | null;
  projected_months_to_goal: number | null;
  projected_goal_date: string | null;
  planned_goal_date: string | null;
  behavior_status: WeightBehaviorStatus;
  behavior_summary: string;
  predicted_basis: WeightPredictedBasis;
  trajectory: WeightTrajectoryPoint[];
}

export interface WeightHistoryOut {
  entries: WeightEntry[];
  moving_avg_7d: WeightMovingAvgPoint[];
  prediction?: WeightPrediction;
}

export interface WeightCreateInput {
  log_date: string;
  weight_kg: number;
  note?: string | null;
}

export interface UsdaImportStatus {
  state: 'idle' | 'running' | 'completed' | 'error';
  message: string | null;
  imported_count: number;
  total_usda_foods: number;
  started_at: string | null;
  finished_at: string | null;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  display_name: string;
  unit_system?: 'metric' | 'imperial';
}

export interface UpdateProfileInput {
  display_name?: string;
  unit_system?: 'metric' | 'imperial';
}

export interface ChangePasswordInput {
  current_password: string;
  new_password: string;
}

export interface SharingUser {
  id: number;
  display_name: string;
  email: string;
  sharing_with_them: boolean;
  shared_with_me: boolean;
}

export interface SharingListOut {
  users: SharingUser[];
}

export interface ShareToggleOut {
  target_user_id: number;
  enabled: boolean;
}

export type SuggestionFocus = 'auto' | 'protein' | 'fiber' | 'carbs' | 'balanced';

export interface RemainingTargets {
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  sodium_mg: number;
}

export interface LowMicronutrient {
  key: string;
  name: string;
  unit: string;
  percent_dv: number;
  total_amount: number;
  fda_daily_value: number;
}

export interface FoodSuggestionItem {
  food_id: number;
  name: string;
  brand: string | null;
  source: FoodSource;
  category: string | null;
  image_url: string | null;
  owner_name: string | null;
  recommended_quantity: number;
  unit_type: UnitType;
  portion_id: number | null;
  unit_label: string;
  resolved_grams: number | null;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  net_carbs_g: number;
  fat_g: number;
  fiber_g: number;
  reasons: string[];
  in_user_library: boolean;
}

export interface DailySuggestionsOut {
  date: string;
  focus: SuggestionFocus;
  carb_mode: CarbMode;
  gemini_enabled: boolean;
  remaining: RemainingTargets;
  highlights: string[];
  low_micronutrients: LowMicronutrient[];
  suggestions: FoodSuggestionItem[];
}

export interface AiMealSuggestionsRequest {
  date?: string;
  focus?: SuggestionFocus;
  preferences?: string | null;
}

export interface AiMealIdeaItem {
  name: string;
  amount: string;
  matched_food_id: number | null;
  matched_food_name?: string | null;
  recommended_quantity?: number | null;
  unit_type?: UnitType | null;
  portion_id?: number | null;
  unit_label?: string | null;
}

export interface AiMealIdea {
  title: string;
  meal_slot: MealSlot;
  summary: string;
  why_it_fits: string;
  estimated_calories_kcal: number;
  estimated_protein_g: number;
  estimated_carbs_g: number;
  estimated_fat_g: number;
  estimated_fiber_g: number;
  items: AiMealIdeaItem[];
}

export interface AiMealSuggestionsOut {
  date: string;
  focus: SuggestionFocus;
  ideas: AiMealIdea[];
}

export type KpiDirection = 'range' | 'minimum' | 'limit';
export type KpiKey = 'calories' | 'protein' | 'carbs' | 'fat' | 'fiber' | 'sugar' | 'sodium';

export interface KpiMetricSummary {
  key: KpiKey;
  label: string;
  unit: 'kcal' | 'g' | 'mg';
  direction: KpiDirection;
  daily_average: number;
  goal: number;
  days_met: number;
  logged_days: number;
  adherence_pct: number;
  current_streak: number;
  trend_pct: number | null;
}

export interface DailyKpiPoint {
  date: string;
  entry_count: number;
  calories_kcal: number;
  protein_g: number;
  carbs_g: number;
  net_carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  added_sugar_g: number;
  saturated_fat_g: number;
  sodium_mg: number;
  goal_calories_kcal: number;
  goal_protein_g: number;
  goal_carbs_g: number;
  goal_fat_g: number;
  goal_fiber_g: number;
  goal_sugar_g: number;
  goal_sodium_mg: number;
  met_calories: boolean;
  met_protein: boolean;
  met_carbs: boolean;
  met_fat: boolean;
  met_fiber: boolean;
  met_sugar: boolean;
  met_sodium: boolean;
  goals_met_count: number;
  overall_score_pct: number;
  is_fasting_day?: boolean;
}

export interface MicroTrendItem {
  key: string;
  name: string;
  unit: string;
  category: string;
  avg_daily_amount: number;
  fda_daily_value: number | null;
  avg_percent_dv: number | null;
  days_hit_80pct: number;
  logged_days: number;
}

export interface NutritionStatsOut {
  days: number;
  start_date: string;
  end_date: string;
  logged_days: number;
  logging_streak_days: number;
  longest_streak_days: number;
  overall_adherence_pct: number;
  carb_mode: CarbMode;
  goals: UserGoals;
  kpis: KpiMetricSummary[];
  daily: DailyKpiPoint[];
  micronutrient_averages: MicroTrendItem[];
  fasting_days_count?: number;
  dri_basis?: 'nih_dri' | 'fda_dv';
  dri_label?: string | null;
}

export type SexOption = 'male' | 'female' | 'unspecified';

export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';

export type BodyFatSource = 'us_navy' | 'manual';

export type VisibleMetricsMap = Record<string, boolean>;

export interface ComputedBodyMetrics {
  latest_weight_kg: number | null;
  latest_weight_date: string | null;
  bmi: number | null;
  bmi_category: string | null;
  bmr_kcal: number | null;
  bmr_note: string | null;
  tdee_kcal: number | null;
  calorie_goal_vs_tdee: number | null;
  goal_weight_delta_kg: number | null;
  waist_to_height_ratio: number | null;
  whtr_category: string | null;
  body_fat_pct: number | null;
  body_fat_source?: BodyFatSource | null;
  lean_mass_kg: number | null;
  protein_goal_g_per_kg: number | null;
  protein_goal_g_per_lb: number | null;
}

export type GoalType = 'lose' | 'maintain' | 'gain';

export type MacroPreset = 'balanced' | 'high_protein' | 'low_carb' | 'custom';

export interface RecommendedGoalTargets {
  available: boolean;
  missing_inputs: string[];
  tdee_kcal: number | null;
  daily_calorie_delta: number | null;
  calories_kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  calorie_floor_applied: boolean;
  warning: string | null;
  estimated_months_to_goal: number | null;
  estimated_goal_date: string | null;
}

export interface GoalPlanOut {
  goal_type: GoalType;
  pace_kg_per_month: number;
  pace_lb_per_month: number;
  macro_preset: MacroPreset;
  auto_sync_goals: boolean;
  recommended: RecommendedGoalTargets;
}

export interface BodyProfileOut {
  height_cm: number | null;
  birth_year: number | null;
  sex: SexOption;
  activity_level: ActivityLevel;
  goal_weight_kg: number | null;
  waist_cm: number | null;
  neck_cm: number | null;
  hip_cm: number | null;
  visible_metrics: VisibleMetricsMap;
  updated_at: string;
  computed: ComputedBodyMetrics;
  goal_plan: GoalPlanOut;
}

export interface BodyProfileUpdateInput {
  height_cm?: number | null;
  birth_year?: number | null;
  sex?: SexOption;
  activity_level?: ActivityLevel;
  goal_weight_kg?: number | null;
  waist_cm?: number | null;
  neck_cm?: number | null;
  hip_cm?: number | null;
  visible_metrics?: VisibleMetricsMap | null;
  goal_type?: GoalType;
  pace_kg_per_month?: number;
  macro_preset?: MacroPreset;
  auto_sync_goals?: boolean;
}

export interface BmiTrendPoint {
  log_date: string;
  weight_kg: number;
  bmi: number;
  avg_7d_bmi: number;
  bmi_category: string;
}

export interface TrendSummary {
  current: number | null;
  start: number | null;
  delta: number | null;
  count: number;
}

export interface BodyMeasurementEntry {
  id: number | null;
  log_date: string;
  waist_cm: number | null;
  neck_cm: number | null;
  hip_cm: number | null;
  body_fat_pct: number | null;
  body_fat_source: BodyFatSource | null;
  waist_to_height_ratio: number | null;
  lean_mass_kg: number | null;
  note: string | null;
}

export interface BodyMeasurementCreateInput {
  log_date: string;
  waist_cm?: number | null;
  neck_cm?: number | null;
  hip_cm?: number | null;
  body_fat_pct?: number | null;
  note?: string | null;
}

export interface BodyTrendsOut {
  days: number;
  height_cm: number | null;
  goal_bmi: number | null;
  bmi_points: BmiTrendPoint[];
  bmi_summary: TrendSummary;
  body_fat_points: BodyMeasurementEntry[];
  body_fat_summary: TrendSummary;
  latest_measurement: BodyMeasurementEntry | null;
}

export interface SupplementStackItemInput {
  food_id: number;
  quantity?: number;
  unit_type?: UnitType;
  portion_id?: number | null;
}

export interface SupplementStackItem {
  id: number;
  food_id: number;
  food_name: string;
  brand: string | null;
  image_url: string | null;
  quantity: number;
  unit_type: UnitType;
  portion_id: number | null;
  unit_label: string;
  calories_kcal: number;
  micronutrient_count: number;
  top_nutrients: string[];
}

export interface SupplementStackLogInput {
  log_date: string;
  skip_already_logged?: boolean;
}

export interface SupplementStackLogResult {
  logged_count: number;
  skipped_count: number;
  entries: FoodLogEntry[];
}

export interface FastingSession {
  id: number;
  started_at: string;
  ended_at: string | null;
  target_hours: number;
  elapsed_hours: number;
  is_active: boolean;
  met_target: boolean;
  is_fasting_day: boolean;
  fast_date: string | null;
  note: string | null;
}

export interface FastingSummary {
  active_fast: FastingSession | null;
  fasting_day_dates: string[];
  recent_fasts: FastingSession[];
  completed_count: number;
  target_met_count: number;
  avg_duration_hours: number;
  longest_duration_hours: number;
  fasting_days_count: number;
}

export interface FastingStartInput {
  started_at?: string | null;
  target_hours?: number;
  is_fasting_day?: boolean;
  fast_date?: string | null;
  note?: string | null;
}

export interface FastingUpdateInput {
  started_at?: string | null;
  ended_at?: string | null;
  target_hours?: number | null;
  is_fasting_day?: boolean | null;
  fast_date?: string | null;
  note?: string | null;
}

export interface FastingEndInput {
  ended_at?: string | null;
  note?: string | null;
}

export interface FastingDayToggleInput {
  fast_date: string;
  enabled: boolean;
}
