import type {
  AiMealSuggestionsOut,
  AiMealSuggestionsRequest,
  AppConfig,
  BarcodeLookupResult,
  BodyMeasurementCreateInput,
  BodyMeasurementEntry,
  BodyProfileOut,
  BodyProfileUpdateInput,
  BodyTrendsOut,
  ChangePasswordInput,
  DailyDiaryOut,
  DailySuggestionsOut,
  DailySummaryPoint,
  FastingDayToggleInput,
  FastingEndInput,
  FastingSession,
  FastingStartInput,
  FastingSummary,
  FastingUpdateInput,
  FoodCreateInput,
  FoodDetail,
  FoodImageOut,
  FoodLibraryOut,
  FoodLibraryScope,
  FoodLibrarySort,
  FoodLogCreateInput,
  FoodLogEntry,
  FoodLogUpdateInput,
  FoodSource,
  FoodSummary,
  LabelExtractionDraft,
  LoginInput,
  MealSlot,
  NutritionStatsOut,
  RecipeDetail,
  RecipeSummary,
  RecipeWriteInput,
  RegisterInput,
  SharingListOut,
  ShareToggleOut,
  SuggestionFocus,
  SupplementStackItem,
  SupplementStackItemInput,
  SupplementStackLogInput,
  SupplementStackLogResult,
  UpdateProfileInput,
  UsdaImportStatus,
  User,
  UserGoals,
  WeightCreateInput,
  WeightEntry,
  WeightHistoryOut,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      sp.set(key, String(value));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

function extractErrorDetail(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (typeof obj.detail === 'string') {
      return obj.detail;
    }
    if (Array.isArray(obj.detail) && obj.detail.length > 0) {
      const first = obj.detail[0] as Record<string, unknown> | string;
      if (typeof first === 'string') return first;
      if (first && typeof first.msg === 'string') return first.msg;
    }
    if (typeof obj.message === 'string') {
      return obj.message;
    }
  }
  return fallback;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = new Headers(options.headers);

  if (!isFormData && options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const response = await fetch(path, {
    ...options,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    let detail = response.statusText || `Request failed (${response.status})`;
    const text = await response.text();
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        detail = extractErrorDetail(parsed, detail);
      } catch {
        detail = text;
      }
    }
    throw new ApiError(response.status, detail);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

// Config
export function fetchAppConfig(): Promise<AppConfig> {
  return apiFetch<AppConfig>('/api/config');
}

// Auth
export function fetchCurrentUser(): Promise<User> {
  return apiFetch<User>('/api/auth/me');
}

export function loginUser(input: LoginInput): Promise<User> {
  return apiFetch<User>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function registerUser(input: RegisterInput): Promise<User> {
  return apiFetch<User>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function logoutUser(): Promise<void> {
  return apiFetch<void>('/api/auth/logout', { method: 'POST' });
}

export function updateProfile(input: UpdateProfileInput): Promise<User> {
  return apiFetch<User>('/api/auth/me', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function changePassword(input: ChangePasswordInput): Promise<void> {
  return apiFetch<void>('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// Goals
export function fetchGoals(): Promise<UserGoals> {
  return apiFetch<UserGoals>('/api/goals');
}

export function updateGoals(input: Omit<UserGoals, 'id' | 'effective_from'>): Promise<UserGoals> {
  return apiFetch<UserGoals>('/api/goals', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

// Foods
export interface FoodSearchParams {
  q?: string;
  source?: FoodSource;
  source_group?: 'mine' | 'shared' | 'usda' | 'packaged';
  limit?: number;
  offset?: number;
}

export function searchFoods(params: FoodSearchParams = {}): Promise<FoodSummary[]> {
  return apiFetch<FoodSummary[]>(`/api/foods/search${buildQuery({ ...params })}`);
}

export interface FoodLibraryParams {
  scope?: FoodLibraryScope;
  q?: string;
  sort?: FoodLibrarySort;
  limit?: number;
  offset?: number;
}

export function fetchFoodLibrary(params: FoodLibraryParams = {}): Promise<FoodLibraryOut> {
  return apiFetch<FoodLibraryOut>(`/api/foods/library${buildQuery({ ...params })}`);
}

export function fetchFood(foodId: number): Promise<FoodDetail> {
  return apiFetch<FoodDetail>(`/api/foods/${foodId}`);
}

export function createFood(input: FoodCreateInput): Promise<FoodDetail> {
  return apiFetch<FoodDetail>('/api/foods', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateFood(foodId: number, input: Partial<FoodCreateInput>): Promise<FoodDetail> {
  return apiFetch<FoodDetail>(`/api/foods/${foodId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function deleteFood(foodId: number): Promise<void> {
  return apiFetch<void>(`/api/foods/${foodId}`, { method: 'DELETE' });
}

export function uploadFoodImage(
  foodId: number,
  file: File | Blob,
  filename = 'thumbnail.jpg',
): Promise<FoodImageOut> {
  const formData = new FormData();
  formData.append('image', file, filename);
  return apiFetch<FoodImageOut>(`/api/foods/${foodId}/image`, {
    method: 'POST',
    body: formData,
  });
}

export function deleteFoodImage(foodId: number): Promise<void> {
  return apiFetch<void>(`/api/foods/${foodId}/image`, { method: 'DELETE' });
}

// Scanner
export function lookupBarcode(barcode: string): Promise<BarcodeLookupResult> {
  return apiFetch<BarcodeLookupResult>(`/api/scanner/barcode/${encodeURIComponent(barcode)}`);
}

export function extractLabelImage(
  file: File | Blob,
  filename = 'label.jpg',
  barcode?: string | null,
): Promise<LabelExtractionDraft> {
  const formData = new FormData();
  formData.append('image', file, filename);
  if (barcode) {
    formData.append('barcode', barcode);
  }
  return apiFetch<LabelExtractionDraft>('/api/scanner/label', {
    method: 'POST',
    body: formData,
  });
}

// Recipes
export function fetchRecipes(params?: {
  q?: string;
  category?: string;
  tag?: string;
}): Promise<RecipeSummary[]> {
  return apiFetch<RecipeSummary[]>(`/api/recipes${buildQuery(params ?? {})}`);
}

export function fetchRecipe(recipeId: number): Promise<RecipeDetail> {
  return apiFetch<RecipeDetail>(`/api/recipes/${recipeId}`);
}

export function createRecipe(input: RecipeWriteInput): Promise<RecipeDetail> {
  return apiFetch<RecipeDetail>('/api/recipes', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateRecipe(recipeId: number, input: RecipeWriteInput): Promise<RecipeDetail> {
  return apiFetch<RecipeDetail>(`/api/recipes/${recipeId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function deleteRecipe(recipeId: number): Promise<void> {
  return apiFetch<void>(`/api/recipes/${recipeId}`, { method: 'DELETE' });
}

// Food Logs
export function fetchDailyDiary(date: string): Promise<DailyDiaryOut> {
  return apiFetch<DailyDiaryOut>(`/api/logs${buildQuery({ date })}`);
}

export function createFoodLog(input: FoodLogCreateInput): Promise<FoodLogEntry> {
  return apiFetch<FoodLogEntry>('/api/logs', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateFoodLog(logId: number, input: FoodLogUpdateInput): Promise<FoodLogEntry> {
  return apiFetch<FoodLogEntry>(`/api/logs/${logId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteFoodLog(logId: number): Promise<void> {
  return apiFetch<void>(`/api/logs/${logId}`, { method: 'DELETE' });
}

export interface CopyDayInput {
  source_date: string;
  target_date: string;
  meal_slots?: MealSlot[];
}

export function copyDiaryDay(input: CopyDayInput): Promise<{ copied_count: number }> {
  return apiFetch<{ copied_count: number }>('/api/logs/copy-day', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function fetchLogsSummary(days = 30): Promise<DailySummaryPoint[]> {
  return apiFetch<DailySummaryPoint[]>(`/api/logs/summary${buildQuery({ days })}`);
}

export function fetchNutritionStats(days = 30): Promise<NutritionStatsOut> {
  return apiFetch<NutritionStatsOut>(`/api/logs/stats${buildQuery({ days })}`);
}

export function fetchDailySuggestions(
  params: { date?: string; focus?: SuggestionFocus; limit?: number } = {},
): Promise<DailySuggestionsOut> {
  return apiFetch<DailySuggestionsOut>(`/api/logs/suggestions${buildQuery({ ...params })}`);
}

export function fetchAiMealSuggestions(
  input: AiMealSuggestionsRequest,
): Promise<AiMealSuggestionsOut> {
  return apiFetch<AiMealSuggestionsOut>('/api/logs/suggestions/ai', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// Weight
export function fetchWeightHistory(days = 90): Promise<WeightHistoryOut> {
  return apiFetch<WeightHistoryOut>(`/api/weight${buildQuery({ days })}`);
}

export function createWeightEntry(input: WeightCreateInput): Promise<WeightEntry> {
  return apiFetch<WeightEntry>('/api/weight', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteWeightEntry(entryId: number): Promise<void> {
  return apiFetch<void>(`/api/weight/${entryId}`, { method: 'DELETE' });
}

// Admin
export function fetchUsdaImportStatus(): Promise<UsdaImportStatus> {
  return apiFetch<UsdaImportStatus>('/api/admin/import-usda/status');
}

export function startUsdaImport(): Promise<UsdaImportStatus> {
  return apiFetch<UsdaImportStatus>('/api/admin/import-usda', {
    method: 'POST',
  });
}

// Sharing
export function fetchSharing(): Promise<SharingListOut> {
  return apiFetch<SharingListOut>('/api/sharing');
}

export function updateSharing(targetUserId: number, enabled: boolean): Promise<ShareToggleOut> {
  return apiFetch<ShareToggleOut>(`/api/sharing/${targetUserId}`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

// Body Profile
export function fetchBodyProfile(): Promise<BodyProfileOut> {
  return apiFetch<BodyProfileOut>('/api/profile/body');
}

export function updateBodyProfile(input: BodyProfileUpdateInput): Promise<BodyProfileOut> {
  return apiFetch<BodyProfileOut>('/api/profile/body', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function applyRecommendedGoals(): Promise<UserGoals> {
  return apiFetch<UserGoals>('/api/profile/body/apply-goals', {
    method: 'POST',
  });
}

export function fetchBodyTrends(days = 30): Promise<BodyTrendsOut> {
  return apiFetch<BodyTrendsOut>(`/api/profile/body-trends${buildQuery({ days })}`);
}

export function createBodyMeasurement(
  input: BodyMeasurementCreateInput,
): Promise<BodyMeasurementEntry> {
  return apiFetch<BodyMeasurementEntry>('/api/profile/measurements', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteBodyMeasurement(measurementId: number): Promise<void> {
  return apiFetch<void>(`/api/profile/measurements/${measurementId}`, {
    method: 'DELETE',
  });
}

// Supplements
export function fetchSupplementStack(): Promise<SupplementStackItem[]> {
  return apiFetch<SupplementStackItem[]>('/api/supplements/stack');
}

export function upsertSupplementStackItem(
  input: SupplementStackItemInput,
): Promise<SupplementStackItem> {
  return apiFetch<SupplementStackItem>('/api/supplements/stack', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteSupplementStackItem(itemId: number): Promise<void> {
  return apiFetch<void>(`/api/supplements/stack/${itemId}`, { method: 'DELETE' });
}

export function logSupplementStack(
  input: SupplementStackLogInput,
): Promise<SupplementStackLogResult> {
  return apiFetch<SupplementStackLogResult>('/api/supplements/stack/log', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// Fasting
export function fetchFastingSummary(days = 30): Promise<FastingSummary> {
  return apiFetch<FastingSummary>(`/api/fasting${buildQuery({ days })}`);
}

export function startFast(input: FastingStartInput = {}): Promise<FastingSession> {
  return apiFetch<FastingSession>('/api/fasting/start', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function endFast(sessionId: number, input: FastingEndInput = {}): Promise<FastingSession> {
  return apiFetch<FastingSession>(`/api/fasting/${sessionId}/end`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateFast(sessionId: number, input: FastingUpdateInput): Promise<FastingSession> {
  return apiFetch<FastingSession>(`/api/fasting/${sessionId}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function deleteFast(sessionId: number): Promise<void> {
  return apiFetch<void>(`/api/fasting/${sessionId}`, { method: 'DELETE' });
}

export function toggleFastingDay(input: FastingDayToggleInput): Promise<FastingSummary> {
  return apiFetch<FastingSummary>('/api/fasting/day', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
