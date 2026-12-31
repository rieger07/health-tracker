import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Ruler,
  Save,
  ShieldCheck,
  Sparkles,
  Target,
  User as UserIcon,
  Users,
} from 'lucide-react';
import {
  ApiError,
  applyRecommendedGoals,
  changePassword,
  fetchBodyProfile,
  fetchGoals,
  fetchSharing,
  fetchUsdaImportStatus,
  startUsdaImport,
  updateBodyProfile,
  updateGoals,
  updateProfile,
  updateSharing,
} from '../api/client';
import type {
  ActivityLevel,
  BodyProfileOut,
  BodyProfileUpdateInput,
  CarbMode,
  GoalType,
  MacroPreset,
  SexOption,
  UserGoals,
  VisibleMetricsMap,
} from '../api/types';
import { useAuth } from '../context/AuthContext';
import { KG_TO_LB, netCarbsFormulaText } from '../utils/units';

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

const CM_PER_IN = 2.54;

const ACTIVITY_LEVEL_OPTIONS: Array<{ value: ActivityLevel; label: string }> = [
  { value: 'sedentary', label: 'Sedentary (little or no exercise)' },
  { value: 'light', label: 'Lightly active (1–3 days/week)' },
  { value: 'moderate', label: 'Moderately active (3–5 days/week)' },
  { value: 'active', label: 'Active (6–7 days/week)' },
  { value: 'very_active', label: 'Very active (hard training / physical job)' },
];

const BODY_METRIC_TOGGLES: Array<{ key: string; label: string }> = [
  { key: 'bmi', label: 'BMI' },
  { key: 'bmr', label: 'BMR' },
  { key: 'tdee', label: 'TDEE' },
  { key: 'goal_weight', label: 'Goal Weight' },
  { key: 'whtr', label: 'Waist-to-Height' },
  { key: 'body_fat', label: 'Body Fat %' },
  { key: 'protein_per_weight', label: 'Protein / Weight' },
  { key: 'fasting', label: 'Fasting' },
];

const NUTRITION_KPI_TOGGLES: Array<{ key: string; label: string }> = [
  { key: 'calories', label: 'Calories' },
  { key: 'protein', label: 'Protein' },
  { key: 'carbs', label: 'Carbs / Net Carbs' },
  { key: 'fat', label: 'Fat' },
  { key: 'fiber', label: 'Fiber' },
  { key: 'sugar', label: 'Sugar' },
  { key: 'sodium', label: 'Sodium' },
];

function fmtOpt(val: number | null | undefined, decimals = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return val.toFixed(decimals).replace(/\.0$/, '');
}

function cmToInches(cm: number): number {
  return cm / CM_PER_IN;
}

function cmToFtIn(cm: number): { ft: string; inches: string } {
  const totalIn = cmToInches(cm);
  const ft = Math.floor(totalIn / 12);
  const rem = Number((totalIn - ft * 12).toFixed(1));
  if (rem >= 12) {
    return { ft: String(ft + 1), inches: '0' };
  }
  return { ft: String(ft), inches: String(rem).replace(/\.0$/, '') };
}

const MACRO_PRESET_OPTIONS: Array<{ value: MacroPreset; label: string; hint: string }> = [
  { value: 'balanced', label: 'Balanced', hint: '1.6 g/kg protein, ~28% fat' },
  { value: 'high_protein', label: 'High Protein', hint: '2.0 g/kg protein, ~25% fat' },
  { value: 'low_carb', label: 'Low Carb', hint: '1.8 g/kg protein, ≤100g carbs' },
  { value: 'custom', label: 'Keep My Macro Ratio', hint: 'Scales your current P/C/F split' },
];

const PACE_PRESETS_IMPERIAL = [2, 4, 6, 8];
const PACE_PRESETS_METRIC = [1, 2, 3, 4];

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatGoalDate(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const monthIdx = Number(parts[1]) - 1;
  const month = MONTH_ABBR[monthIdx];
  return month ? `${month} ${parts[0]}` : isoDate;
}

function formatPlanSummary(
  goalPlan: BodyProfileOut['goal_plan'],
  unitSystem: 'imperial' | 'metric',
): string {
  if (goalPlan.goal_type === 'maintain') {
    return 'Maintain';
  }
  const verb = goalPlan.goal_type === 'lose' ? 'Lose' : 'Gain';
  const paceVal =
    unitSystem === 'imperial' ? goalPlan.pace_lb_per_month : goalPlan.pace_kg_per_month;
  const unit = unitSystem === 'imperial' ? 'lb' : 'kg';
  const paceStr = Number(paceVal.toFixed(1)).toString();
  return `${verb} ${paceStr} ${unit}/mo`;
}

function formatMissingInputs(inputs: string[]): string {
  return inputs
    .map((key) => {
      if (key === 'birth_year') return 'birth year';
      if (key === 'weight') return 'latest weigh-in';
      return key;
    })
    .join(', ');
}

function parseOptionalPositive(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return 'invalid';
  return parsed;
}

interface GoalDraft {
  calories_kcal: string;
  protein_g: string;
  carbs_g: string;
  fat_g: string;
  fiber_g: string;
  sodium_mg: string;
  sugar_g: string;
  carb_mode: CarbMode;
  exclude_fiber: boolean;
  exclude_sugar_alcohols: boolean;
  exclude_allulose: boolean;
  exclude_fructose: boolean;
}

function goalsToDraft(goals: UserGoals): GoalDraft {
  return {
    calories_kcal: String(goals.calories_kcal),
    protein_g: String(goals.protein_g),
    carbs_g: String(goals.carbs_g),
    fat_g: String(goals.fat_g),
    fiber_g: String(goals.fiber_g),
    sodium_mg: String(goals.sodium_mg),
    sugar_g: String(goals.sugar_g),
    carb_mode: goals.carb_mode ?? 'total',
    exclude_fiber: goals.exclude_fiber ?? true,
    exclude_sugar_alcohols: goals.exclude_sugar_alcohols ?? true,
    exclude_allulose: goals.exclude_allulose ?? true,
    exclude_fructose: goals.exclude_fructose ?? false,
  };
}

export function SettingsPage() {
  const { user, config, logout, refreshUser, refreshConfig } = useAuth();
  const queryClient = useQueryClient();

  // Goals state
  const goalsQuery = useQuery({
    queryKey: ['goals'],
    queryFn: fetchGoals,
  });

  const [goalDraft, setGoalDraft] = useState<GoalDraft>({
    calories_kcal: '2000',
    protein_g: '150',
    carbs_g: '200',
    fat_g: '65',
    fiber_g: '28',
    sodium_mg: '2300',
    sugar_g: '50',
    carb_mode: 'total',
    exclude_fiber: true,
    exclude_sugar_alcohols: true,
    exclude_allulose: true,
    exclude_fructose: false,
  });
  const [goalsMsg, setGoalsMsg] = useState<string | null>(null);
  const [goalsErr, setGoalsErr] = useState<string | null>(null);

  useEffect(() => {
    if (goalsQuery.data) {
      setGoalDraft(goalsToDraft(goalsQuery.data));
    }
  }, [goalsQuery.data]);

  const goalsMutation = useMutation({
    mutationFn: updateGoals,
    onSuccess: (updated) => {
      queryClient.setQueryData(['goals'], updated);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['goals'] }),
        queryClient.invalidateQueries({ queryKey: ['diary'] }),
        queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      ]);
      setGoalsErr(null);
      setGoalsMsg('Daily goals updated.');
    },
    onError: (err) => {
      setGoalsMsg(null);
      setGoalsErr(getErrorMessage(err, 'Failed to update goals.'));
    },
  });

  const handleSaveGoals = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setGoalsMsg(null);
    setGoalsErr(null);

    const numeric = {
      calories_kcal: Number(goalDraft.calories_kcal),
      protein_g: Number(goalDraft.protein_g),
      carbs_g: Number(goalDraft.carbs_g),
      fat_g: Number(goalDraft.fat_g),
      fiber_g: Number(goalDraft.fiber_g),
      sodium_mg: Number(goalDraft.sodium_mg),
      sugar_g: Number(goalDraft.sugar_g),
    };

    if (Object.values(numeric).some((v) => !Number.isFinite(v) || v < 0)) {
      setGoalsErr('All goal values must be non-negative numbers.');
      return;
    }

    goalsMutation.mutate({
      ...numeric,
      carb_mode: goalDraft.carb_mode,
      exclude_fiber: goalDraft.exclude_fiber,
      exclude_sugar_alcohols: goalDraft.exclude_sugar_alcohols,
      exclude_allulose: goalDraft.exclude_allulose,
      exclude_fructose: goalDraft.exclude_fructose,
    });
  };

  // Profile state
  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [unitSystem, setUnitSystem] = useState<'imperial' | 'metric'>(
    user?.unit_system ?? 'imperial',
  );
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setDisplayName(user.display_name);
      setUnitSystem(user.unit_system);
    }
  }, [user]);

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);

    const trimmed = displayName.trim();
    if (!trimmed) {
      setProfileErr('Display name is required.');
      return;
    }

    setProfileSaving(true);
    try {
      await updateProfile({ display_name: trimmed, unit_system: unitSystem });
      await refreshUser();
      setProfileMsg('Profile saved.');
    } catch (err) {
      setProfileErr(getErrorMessage(err, 'Failed to update profile.'));
    } finally {
      setProfileSaving(false);
    }
  };

  // Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<string | null>(null);
  const [passwordErr, setPasswordErr] = useState<string | null>(null);

  const handleChangePassword = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPasswordMsg(null);
    setPasswordErr(null);

    if (newPassword.length < 8) {
      setPasswordErr('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordErr('New password and confirmation do not match.');
      return;
    }

    setPasswordSaving(true);
    try {
      await changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMsg('Password updated.');
    } catch (err) {
      setPasswordErr(getErrorMessage(err, 'Failed to change password.'));
    } finally {
      setPasswordSaving(false);
    }
  };

  // Body Profile state
  const activeUnitSystem: 'metric' | 'imperial' = user?.unit_system ?? 'imperial';
  const bodyProfileQuery = useQuery({
    queryKey: ['body-profile'],
    queryFn: fetchBodyProfile,
  });

  const [heightCm, setHeightCm] = useState('');
  const [heightFt, setHeightFt] = useState('');
  const [heightIn, setHeightIn] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [sex, setSex] = useState<SexOption>('unspecified');
  const [activityLevel, setActivityLevel] = useState<ActivityLevel>('moderate');
  const [goalWeightInput, setGoalWeightInput] = useState('');
  const [waistInput, setWaistInput] = useState('');
  const [neckInput, setNeckInput] = useState('');
  const [hipInput, setHipInput] = useState('');
  const [visibleMetricsDraft, setVisibleMetricsDraft] = useState<VisibleMetricsMap>({});
  const [goalType, setGoalType] = useState<GoalType>('maintain');
  const [paceInput, setPaceInput] = useState('0');
  const [macroPreset, setMacroPreset] = useState<MacroPreset>('balanced');
  const [autoSyncGoals, setAutoSyncGoals] = useState(false);
  const [applyingGoals, setApplyingGoals] = useState(false);
  const [bodyMsg, setBodyMsg] = useState<string | null>(null);
  const [bodyErr, setBodyErr] = useState<string | null>(null);

  useEffect(() => {
    const bp = bodyProfileQuery.data;
    if (!bp) return;

    if (bp.height_cm !== null && bp.height_cm !== undefined) {
      if (activeUnitSystem === 'imperial') {
        const parts = cmToFtIn(bp.height_cm);
        setHeightFt(parts.ft);
        setHeightIn(parts.inches);
        setHeightCm('');
      } else {
        setHeightCm(fmtOpt(bp.height_cm, 1));
        setHeightFt('');
        setHeightIn('');
      }
    } else {
      setHeightCm('');
      setHeightFt('');
      setHeightIn('');
    }

    setBirthYear(bp.birth_year !== null && bp.birth_year !== undefined ? String(bp.birth_year) : '');
    setSex(bp.sex);
    setActivityLevel(bp.activity_level);
    setGoalWeightInput(
      bp.goal_weight_kg !== null && bp.goal_weight_kg !== undefined
        ? fmtOpt(
            activeUnitSystem === 'imperial' ? bp.goal_weight_kg * KG_TO_LB : bp.goal_weight_kg,
            1,
          )
        : '',
    );
    setWaistInput(
      bp.waist_cm !== null && bp.waist_cm !== undefined
        ? fmtOpt(activeUnitSystem === 'imperial' ? cmToInches(bp.waist_cm) : bp.waist_cm, 1)
        : '',
    );
    setNeckInput(
      bp.neck_cm !== null && bp.neck_cm !== undefined
        ? fmtOpt(activeUnitSystem === 'imperial' ? cmToInches(bp.neck_cm) : bp.neck_cm, 1)
        : '',
    );
    setHipInput(
      bp.hip_cm !== null && bp.hip_cm !== undefined
        ? fmtOpt(activeUnitSystem === 'imperial' ? cmToInches(bp.hip_cm) : bp.hip_cm, 1)
        : '',
    );
    setVisibleMetricsDraft(bp.visible_metrics ?? {});
    if (bp.goal_plan) {
      setGoalType(bp.goal_plan.goal_type);
      const paceVal =
        activeUnitSystem === 'imperial'
          ? bp.goal_plan.pace_lb_per_month
          : bp.goal_plan.pace_kg_per_month;
      setPaceInput(fmtOpt(paceVal, 2));
      setMacroPreset(bp.goal_plan.macro_preset);
      setAutoSyncGoals(bp.goal_plan.auto_sync_goals);
    }
  }, [bodyProfileQuery.data, activeUnitSystem]);

  const invalidateGoalCaches = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['goals'] }),
      queryClient.invalidateQueries({ queryKey: ['body-profile'] }),
      queryClient.invalidateQueries({ queryKey: ['body-trends'] }),
      queryClient.invalidateQueries({ queryKey: ['diary'] }),
      queryClient.invalidateQueries({ queryKey: ['logs-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['nutrition-stats'] }),
    ]);

  const bodyProfileMutation = useMutation({
    mutationFn: updateBodyProfile,
    onSuccess: (updated) => {
      queryClient.setQueryData(['body-profile'], updated);
      void invalidateGoalCaches();
      setBodyErr(null);
      setBodyMsg('Body profile saved.');
    },
    onError: (err) => {
      setBodyMsg(null);
      setBodyErr(getErrorMessage(err, 'Failed to save body profile.'));
    },
  });

  const buildBodyProfilePayload = (): BodyProfileUpdateInput | null => {
    let heightCmVal: number | null = null;
    if (activeUnitSystem === 'imperial') {
      const ftTrim = heightFt.trim();
      const inTrim = heightIn.trim();
      if (ftTrim || inTrim) {
        const ft = ftTrim ? Number(ftTrim) : 0;
        const inches = inTrim ? Number(inTrim) : 0;
        if (!Number.isFinite(ft) || !Number.isFinite(inches) || ft < 0 || inches < 0) {
          setBodyErr('Enter valid feet and inches for height.');
          return null;
        }
        const totalCm = (ft * 12 + inches) * CM_PER_IN;
        if (totalCm < 50 || totalCm > 300) {
          setBodyErr('Height must be between 50 cm and 300 cm.');
          return null;
        }
        heightCmVal = Number(totalCm.toFixed(2));
      }
    } else {
      const parsed = parseOptionalPositive(heightCm);
      if (parsed === 'invalid' || (parsed !== null && (parsed < 50 || parsed > 300))) {
        setBodyErr('Height must be between 50 cm and 300 cm.');
        return null;
      }
      heightCmVal = parsed === null ? null : Number(parsed.toFixed(2));
    }

    let birthYearVal: number | null = null;
    if (birthYear.trim()) {
      const parsed = Number(birthYear.trim());
      if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 2025) {
        setBodyErr('Birth year must be a whole year between 1900 and 2025.');
        return null;
      }
      birthYearVal = parsed;
    }

    const goalWeightParsed = parseOptionalPositive(goalWeightInput);
    if (goalWeightParsed === 'invalid') {
      setBodyErr('Goal weight must be a positive number.');
      return null;
    }
    const goalWeightKgVal =
      goalWeightParsed === null
        ? null
        : Number(
            (activeUnitSystem === 'imperial'
              ? goalWeightParsed / KG_TO_LB
              : goalWeightParsed
            ).toFixed(2),
          );
    if (goalWeightKgVal !== null && (goalWeightKgVal < 20 || goalWeightKgVal > 500)) {
      setBodyErr('Goal weight must be between 20 kg and 500 kg.');
      return null;
    }

    const convertMeasure = (raw: string, label: string, minCm: number, maxCm: number) => {
      const parsed = parseOptionalPositive(raw);
      if (parsed === 'invalid') {
        throw new Error(`${label} must be a positive number.`);
      }
      if (parsed === null) return null;
      const cm = activeUnitSystem === 'imperial' ? parsed * CM_PER_IN : parsed;
      if (cm < minCm || cm > maxCm) {
        throw new Error(`${label} must be between ${minCm} cm and ${maxCm} cm.`);
      }
      return Number(cm.toFixed(2));
    };

    let waistCmVal: number | null;
    let neckCmVal: number | null;
    let hipCmVal: number | null;
    try {
      waistCmVal = convertMeasure(waistInput, 'Waist', 30, 300);
      neckCmVal = convertMeasure(neckInput, 'Neck', 15, 100);
      hipCmVal = convertMeasure(hipInput, 'Hip', 40, 300);
    } catch (err) {
      setBodyErr(err instanceof Error ? err.message : 'Invalid measurement.');
      return null;
    }

    const payload: BodyProfileUpdateInput = {
      height_cm: heightCmVal,
      birth_year: birthYearVal,
      sex,
      activity_level: activityLevel,
      goal_weight_kg: goalWeightKgVal,
      waist_cm: waistCmVal,
      neck_cm: neckCmVal,
      hip_cm: hipCmVal,
      visible_metrics: visibleMetricsDraft,
      goal_type: goalType,
      macro_preset: macroPreset,
      auto_sync_goals: autoSyncGoals,
    };

    if (goalType !== 'maintain') {
      const trimmedPace = paceInput.trim();
      const paceParsed = trimmedPace ? Number(trimmedPace) : 0;
      if (!Number.isFinite(paceParsed) || paceParsed < 0) {
        setBodyErr('Monthly pace must be a non-negative number.');
        return null;
      }
      const paceKg = activeUnitSystem === 'imperial' ? paceParsed / KG_TO_LB : paceParsed;
      if (paceKg > 10) {
        setBodyErr(
          activeUnitSystem === 'imperial'
            ? 'Monthly pace cannot exceed 22 lb/month.'
            : 'Monthly pace cannot exceed 10 kg/month.',
        );
        return null;
      }
      payload.pace_kg_per_month = Number(paceKg.toFixed(3));
    }

    return payload;
  };

  const handleSaveBodyProfile = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBodyMsg(null);
    setBodyErr(null);

    const payload = buildBodyProfilePayload();
    if (!payload) return;
    bodyProfileMutation.mutate(payload);
  };

  const handleApplyRecommendedGoals = async (saveDraftFirst: boolean) => {
    setBodyMsg(null);
    setBodyErr(null);
    setGoalsMsg(null);
    setGoalsErr(null);
    setApplyingGoals(true);

    try {
      if (saveDraftFirst) {
        const payload = buildBodyProfilePayload();
        if (!payload) {
          return;
        }
        const savedProfile = await updateBodyProfile(payload);
        queryClient.setQueryData(['body-profile'], savedProfile);
      }

      const appliedGoals = await applyRecommendedGoals();
      queryClient.setQueryData(['goals'], appliedGoals);
      await invalidateGoalCaches();
      setBodyMsg('Applied recommended daily goals.');
      setGoalsMsg('Applied recommended daily goals from your body profile.');
    } catch (err) {
      const msg = getErrorMessage(err, 'Failed to apply recommended goals.');
      if (saveDraftFirst) {
        setBodyErr(msg);
      } else {
        setGoalsErr(msg);
      }
    } finally {
      setApplyingGoals(false);
    }
  };

  // Sharing state
  const sharingQuery = useQuery({
    queryKey: ['sharing'],
    queryFn: fetchSharing,
  });

  const [togglingUserId, setTogglingUserId] = useState<number | null>(null);
  const [sharingErr, setSharingErr] = useState<string | null>(null);

  const toggleShareMutation = useMutation({
    mutationFn: ({ targetUserId, enabled }: { targetUserId: number; enabled: boolean }) =>
      updateSharing(targetUserId, enabled),
    onMutate: ({ targetUserId }) => {
      setTogglingUserId(targetUserId);
      setSharingErr(null);
    },
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['sharing'] }),
        queryClient.invalidateQueries({ queryKey: ['recipes'] }),
        queryClient.invalidateQueries({ queryKey: ['foods'] }),
        queryClient.invalidateQueries({ queryKey: ['food-search'] }),
      ]);
    },
    onError: (err) => {
      setSharingErr(getErrorMessage(err, 'Failed to update sharing setting.'));
    },
    onSettled: () => {
      setTogglingUserId(null);
    },
  });

  // Admin USDA import
  const isAdmin = user?.is_admin === true;
  const usdaStatusQuery = useQuery({
    queryKey: ['admin-usda-status'],
    queryFn: fetchUsdaImportStatus,
    enabled: isAdmin,
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 2000 : false),
  });

  const [lastSeenImportState, setLastSeenImportState] = useState<string | null>(null);

  useEffect(() => {
    const currentState = usdaStatusQuery.data?.state ?? null;
    if (lastSeenImportState === 'running' && currentState === 'completed') {
      void refreshConfig();
    }
    if (currentState !== lastSeenImportState) {
      setLastSeenImportState(currentState);
    }
  }, [usdaStatusQuery.data?.state, lastSeenImportState, refreshConfig]);

  const startImportMutation = useMutation({
    mutationFn: startUsdaImport,
    onSuccess: (status) => {
      queryClient.setQueryData(['admin-usda-status'], status);
    },
  });

  const usdaStatus = usdaStatusQuery.data;
  const importRunning = usdaStatus?.state === 'running';

  const [refreshing, setRefreshing] = useState(false);

  const handleForceRefresh = async () => {
    setRefreshing(true);
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((reg) => reg.unregister()));
      }
      if (typeof window !== 'undefined' && 'caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((key) => window.caches.delete(key)));
      }
    } catch {
      // Proceed to reload even if unregister/cache deletion fails.
    } finally {
      if (typeof window !== 'undefined') {
        window.location.reload();
      }
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Settings
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Manage your daily nutrition targets, profile, password, and server status.
        </p>
      </div>

      {/* App Status Card */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-center gap-3 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div
            className={[
              'flex h-9 w-9 shrink-0 items-center justify-center rounded-md border',
              config?.gemini_enabled
                ? 'border-emerald-600/30 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
            ].join(' ')}
          >
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Gemini Label OCR
            </p>
            <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {config?.gemini_enabled ? 'Enabled' : 'Not configured'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            <Database className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              USDA Foods Loaded
            </p>
            <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {(config?.usda_food_count ?? 0).toLocaleString()}
            </p>
          </div>
        </div>
      </div>

      {/* Daily Goals */}
      <form
        onSubmit={handleSaveGoals}
        className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Daily Goals</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Targets used for your Diary macro rings and Progress calorie chart.
          </p>
        </div>

        {goalsErr && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{goalsErr}</span>
          </div>
        )}
        {goalsMsg && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{goalsMsg}</span>
          </div>
        )}

        {bodyProfileQuery.data?.goal_plan.recommended.available && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-emerald-600/30 bg-emerald-50/70 px-3.5 py-2.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-950/30">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Target className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                  Biometric Target: {formatPlanSummary(bodyProfileQuery.data.goal_plan, activeUnitSystem)}
                </span>
                {bodyProfileQuery.data.goal_plan.auto_sync_goals && (
                  <span className="rounded-sm border border-emerald-600/30 bg-white px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:border-emerald-500/40 dark:bg-zinc-900 dark:text-emerald-300">
                    Auto-synced
                  </span>
                )}
              </div>
              <p className="tabular-nums text-zinc-700 dark:text-zinc-300">
                Recommended:{' '}
                <span className="font-semibold">
                  {Math.round(bodyProfileQuery.data.goal_plan.recommended.calories_kcal ?? 0).toLocaleString()} kcal
                </span>{' '}
                · P {Math.round(bodyProfileQuery.data.goal_plan.recommended.protein_g ?? 0)}g · C{' '}
                {Math.round(bodyProfileQuery.data.goal_plan.recommended.carbs_g ?? 0)}g · F{' '}
                {Math.round(bodyProfileQuery.data.goal_plan.recommended.fat_g ?? 0)}g · Fiber{' '}
                {Math.round(bodyProfileQuery.data.goal_plan.recommended.fiber_g ?? 0)}g
              </p>
            </div>

            {!bodyProfileQuery.data.goal_plan.auto_sync_goals && (
              <button
                type="button"
                onClick={() => void handleApplyRecommendedGoals(false)}
                disabled={applyingGoals}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {applyingGoals && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Apply</span>
              </button>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <label htmlFor="goal-cal" className={LABEL_CLASS}>
              Calories (kcal)
            </label>
            <input
              id="goal-cal"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.calories_kcal}
              onChange={(e) => setGoalDraft((p) => ({ ...p, calories_kcal: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="goal-protein" className={LABEL_CLASS}>
              Protein (g)
            </label>
            <input
              id="goal-protein"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.protein_g}
              onChange={(e) => setGoalDraft((p) => ({ ...p, protein_g: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="goal-carbs" className={LABEL_CLASS}>
              {goalDraft.carb_mode === 'net' ? 'Net Carbs (g)' : 'Carbs (g)'}
            </label>
            <input
              id="goal-carbs"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.carbs_g}
              onChange={(e) => setGoalDraft((p) => ({ ...p, carbs_g: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="goal-fat" className={LABEL_CLASS}>
              Fat (g)
            </label>
            <input
              id="goal-fat"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.fat_g}
              onChange={(e) => setGoalDraft((p) => ({ ...p, fat_g: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="goal-fiber" className={LABEL_CLASS}>
              Fiber (g)
            </label>
            <input
              id="goal-fiber"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.fiber_g}
              onChange={(e) => setGoalDraft((p) => ({ ...p, fiber_g: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="goal-sugar" className={LABEL_CLASS}>
              Sugar (g)
            </label>
            <input
              id="goal-sugar"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.sugar_g}
              onChange={(e) => setGoalDraft((p) => ({ ...p, sugar_g: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
          <div>
            <label htmlFor="goal-sodium" className={LABEL_CLASS}>
              Sodium (mg)
            </label>
            <input
              id="goal-sodium"
              type="number"
              step="any"
              min="0"
              required
              value={goalDraft.sodium_mg}
              onChange={(e) => setGoalDraft((p) => ({ ...p, sodium_mg: e.target.value }))}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>
        </div>

        {/* Carbohydrate Settings */}
        <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
              Carbohydrate Settings
            </h3>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Choose whether Diary, Food Picker, and Scanner display total carbs or net carbs.
            </p>
          </div>

          <div
            className="flex flex-wrap items-center gap-5"
            role="radiogroup"
            aria-label="Carbohydrate display mode"
          >
            <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200">
              <input
                type="radio"
                name="carb_mode"
                value="net"
                checked={goalDraft.carb_mode === 'net'}
                onChange={() => setGoalDraft((p) => ({ ...p, carb_mode: 'net' }))}
                className="h-4 w-4 border-zinc-300 text-emerald-600 accent-emerald-600 focus:ring-emerald-600/30"
              />
              <span className="font-medium">Net Carbs</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200">
              <input
                type="radio"
                name="carb_mode"
                value="total"
                checked={goalDraft.carb_mode === 'total'}
                onChange={() => setGoalDraft((p) => ({ ...p, carb_mode: 'total' }))}
                className="h-4 w-4 border-zinc-300 text-emerald-600 accent-emerald-600 focus:ring-emerald-600/30"
              />
              <span className="font-medium">Total Carbs</span>
            </label>
          </div>

          <div
            className={[
              'rounded-md border border-zinc-200 bg-zinc-50 p-3.5 transition-opacity dark:border-zinc-800 dark:bg-zinc-950',
              goalDraft.carb_mode === 'net' ? 'opacity-100' : 'opacity-50',
            ].join(' ')}
          >
            <p className="mb-2.5 text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400">
              Exclude:
            </p>
            <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:max-w-sm">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200">
                <input
                  type="checkbox"
                  disabled={goalDraft.carb_mode !== 'net'}
                  checked={goalDraft.exclude_fiber}
                  onChange={(e) =>
                    setGoalDraft((p) => ({ ...p, exclude_fiber: e.target.checked }))
                  }
                  className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600 disabled:cursor-not-allowed"
                />
                <span>Fiber</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200">
                <input
                  type="checkbox"
                  disabled={goalDraft.carb_mode !== 'net'}
                  checked={goalDraft.exclude_allulose}
                  onChange={(e) =>
                    setGoalDraft((p) => ({ ...p, exclude_allulose: e.target.checked }))
                  }
                  className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600 disabled:cursor-not-allowed"
                />
                <span>Allulose</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200">
                <input
                  type="checkbox"
                  disabled={goalDraft.carb_mode !== 'net'}
                  checked={goalDraft.exclude_sugar_alcohols}
                  onChange={(e) =>
                    setGoalDraft((p) => ({ ...p, exclude_sugar_alcohols: e.target.checked }))
                  }
                  className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600 disabled:cursor-not-allowed"
                />
                <span>Sugar Alcohols</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200">
                <input
                  type="checkbox"
                  disabled={goalDraft.carb_mode !== 'net'}
                  checked={goalDraft.exclude_fructose}
                  onChange={(e) =>
                    setGoalDraft((p) => ({ ...p, exclude_fructose: e.target.checked }))
                  }
                  className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600 disabled:cursor-not-allowed"
                />
                <span>Fructose</span>
              </label>
            </div>
            <p className="mt-3 text-xs tabular-nums text-zinc-600 dark:text-zinc-400">
              {netCarbsFormulaText({
                carb_mode: goalDraft.carb_mode,
                exclude_fiber: goalDraft.exclude_fiber,
                exclude_sugar_alcohols: goalDraft.exclude_sugar_alcohols,
                exclude_allulose: goalDraft.exclude_allulose,
                exclude_fructose: goalDraft.exclude_fructose,
              })}
            </p>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={goalsMutation.isPending || goalsQuery.isPending}
            className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
          >
            {goalsMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            <span>Save Goals</span>
          </button>
        </div>
      </form>

      {/* Profile */}
      <form
        onSubmit={(e) => void handleSaveProfile(e)}
        className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <UserIcon className="h-4 w-4 text-zinc-500" />
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Profile</h2>
        </div>

        {profileErr && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{profileErr}</span>
          </div>
        )}
        {profileMsg && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{profileMsg}</span>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="profile-name" className={LABEL_CLASS}>
              Display Name
            </label>
            <input
              id="profile-name"
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>

          <div>
            <span className={LABEL_CLASS}>Unit System</span>
            <div className="grid grid-cols-2 gap-2">
              {(['imperial', 'metric'] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  onClick={() => setUnitSystem(unit)}
                  className={[
                    'rounded-md border px-3 py-2 text-xs font-medium transition-colors',
                    unitSystem === unit
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800',
                  ].join(' ')}
                >
                  {unit === 'imperial' ? 'Imperial (lb / oz)' : 'Metric (kg / g)'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span>Signed in as {user?.email}</span>
          <button
            type="submit"
            disabled={profileSaving}
            className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
          >
            {profileSaving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            <span>Save Profile</span>
          </button>
        </div>
      </form>

      {/* Body Profile & Measurements */}
      <form
        id="body-profile"
        onSubmit={handleSaveBodyProfile}
        className="scroll-mt-6 space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Ruler className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Body Profile &amp; Measurements
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Powers BMI, BMR, TDEE, Waist-to-Height Ratio, US Navy Body Fat %, and goal weight line
            on the Stats page. Clear any optional measurement to remove it.
          </p>
        </div>

        {bodyErr && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{bodyErr}</span>
          </div>
        )}
        {bodyMsg && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{bodyMsg}</span>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {activeUnitSystem === 'imperial' ? (
            <div>
              <span className={LABEL_CLASS}>Height (ft / in)</span>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="1"
                  min="0"
                  aria-label="Height feet"
                  value={heightFt}
                  onChange={(e) => setHeightFt(e.target.value)}
                  placeholder="ft"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  aria-label="Height inches"
                  value={heightIn}
                  onChange={(e) => setHeightIn(e.target.value)}
                  placeholder="in"
                  className={`${INPUT_CLASS} tabular-nums`}
                />
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor="body-height-cm" className={LABEL_CLASS}>
                Height (cm)
              </label>
              <input
                id="body-height-cm"
                type="number"
                step="0.5"
                min="50"
                max="300"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
                placeholder="e.g., 178"
                className={`${INPUT_CLASS} tabular-nums`}
              />
            </div>
          )}

          <div>
            <label htmlFor="body-birth-year" className={LABEL_CLASS}>
              Birth Year
            </label>
            <input
              id="body-birth-year"
              type="number"
              step="1"
              min="1900"
              max="2025"
              value={birthYear}
              onChange={(e) => setBirthYear(e.target.value)}
              placeholder="e.g., 1990"
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>

          <div>
            <label htmlFor="body-sex" className={LABEL_CLASS}>
              Sex
            </label>
            <select
              id="body-sex"
              value={sex}
              onChange={(e) => setSex(e.target.value as SexOption)}
              className={INPUT_CLASS}
            >
              <option value="unspecified">Unspecified</option>
              <option value="female">Female</option>
              <option value="male">Male</option>
            </select>
          </div>

          <div>
            <label htmlFor="body-goal-weight" className={LABEL_CLASS}>
              Goal Weight ({activeUnitSystem === 'imperial' ? 'lb' : 'kg'})
            </label>
            <input
              id="body-goal-weight"
              type="number"
              step="0.1"
              min="0"
              value={goalWeightInput}
              onChange={(e) => setGoalWeightInput(e.target.value)}
              placeholder={activeUnitSystem === 'imperial' ? 'e.g., 170' : 'e.g., 77'}
              className={`${INPUT_CLASS} tabular-nums`}
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-4">
            <label htmlFor="body-activity" className={LABEL_CLASS}>
              Activity Level
            </label>
            <select
              id="body-activity"
              value={activityLevel}
              onChange={(e) => setActivityLevel(e.target.value as ActivityLevel)}
              className={INPUT_CLASS}
            >
              {ACTIVITY_LEVEL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Optional Tape Measurements */}
        <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
            Optional Tape Measurements ({activeUnitSystem === 'imperial' ? 'in' : 'cm'})
          </h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="body-waist" className={LABEL_CLASS}>
                Waist
              </label>
              <input
                id="body-waist"
                type="number"
                step="0.1"
                min="0"
                value={waistInput}
                onChange={(e) => setWaistInput(e.target.value)}
                placeholder="Optional"
                className={`${INPUT_CLASS} tabular-nums`}
              />
            </div>
            <div>
              <label htmlFor="body-neck" className={LABEL_CLASS}>
                Neck
              </label>
              <input
                id="body-neck"
                type="number"
                step="0.1"
                min="0"
                value={neckInput}
                onChange={(e) => setNeckInput(e.target.value)}
                placeholder="Optional"
                className={`${INPUT_CLASS} tabular-nums`}
              />
            </div>
            <div>
              <label htmlFor="body-hip" className={LABEL_CLASS}>
                Hip {sex === 'female' ? '(for BF%)' : '(optional)'}
              </label>
              <input
                id="body-hip"
                type="number"
                step="0.1"
                min="0"
                value={hipInput}
                onChange={(e) => setHipInput(e.target.value)}
                placeholder="Optional"
                className={`${INPUT_CLASS} tabular-nums`}
              />
            </div>
          </div>
        </div>

        {/* Weight Goal & Pace */}
        <div className="space-y-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
              Weight Goal &amp; Pace
            </h3>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Calculate recommended daily calories, macros, and fiber from your TDEE and chosen
              monthly pace.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { value: 'lose', label: 'Lose Weight' },
                { value: 'maintain', label: 'Maintain' },
                { value: 'gain', label: 'Gain Weight' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setGoalType(opt.value)}
                className={[
                  'rounded-md border px-3 py-2 text-xs font-medium transition-colors',
                  goalType === opt.value
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {goalType !== 'maintain' && (
              <div className="space-y-2">
                <label htmlFor="body-pace" className={LABEL_CLASS}>
                  Monthly Pace ({activeUnitSystem === 'imperial' ? 'lb/month' : 'kg/month'})
                </label>
                <input
                  id="body-pace"
                  type="number"
                  step="0.1"
                  min="0"
                  max={activeUnitSystem === 'imperial' ? 22 : 10}
                  value={paceInput}
                  onChange={(e) => setPaceInput(e.target.value)}
                  placeholder={activeUnitSystem === 'imperial' ? 'e.g., 4' : 'e.g., 2'}
                  className={`${INPUT_CLASS} tabular-nums`}
                />
                <div className="flex flex-wrap gap-1.5">
                  {(activeUnitSystem === 'imperial'
                    ? PACE_PRESETS_IMPERIAL
                    : PACE_PRESETS_METRIC
                  ).map((preset) => {
                    const presetUnit = activeUnitSystem === 'imperial' ? 'lb/mo' : 'kg/mo';
                    const isSelected = Number(paceInput) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setPaceInput(String(preset))}
                        className={[
                          'rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors',
                          isSelected
                            ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800',
                        ].join(' ')}
                      >
                        {preset} {presetUnit}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className={goalType === 'maintain' ? 'sm:col-span-2' : ''}>
              <label htmlFor="body-macro-preset" className={LABEL_CLASS}>
                Macro Strategy
              </label>
              <select
                id="body-macro-preset"
                value={macroPreset}
                onChange={(e) => setMacroPreset(e.target.value as MacroPreset)}
                className={INPUT_CLASS}
              >
                {MACRO_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} — {opt.hint}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-zinc-800 dark:text-zinc-200">
            <input
              type="checkbox"
              checked={autoSyncGoals}
              onChange={(e) => setAutoSyncGoals(e.target.checked)}
              className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600"
            />
            <span>Auto-update daily calorie &amp; macro goals when I log weight or edit biometrics</span>
          </label>

          {/* Recommended Daily Targets Preview */}
          {(() => {
            const rec = bodyProfileQuery.data?.goal_plan.recommended;
            if (!rec) return null;
            if (!rec.available) {
              return (
                <div className="rounded-md border border-dashed border-zinc-300 bg-zinc-50 p-3 text-xs text-zinc-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
                  Add missing inputs ({formatMissingInputs(rec.missing_inputs)}) and save to
                  calculate recommended daily targets.
                </div>
              );
            }
            const delta = Math.round(rec.daily_calorie_delta ?? 0);
            const deltaText = delta === 0 ? '± 0' : delta > 0 ? `+ ${delta}` : `− ${Math.abs(delta)}`;
            const etaDate = formatGoalDate(rec.estimated_goal_date);
            return (
              <div className="space-y-3 rounded-md border border-emerald-600/30 bg-emerald-50/50 p-3.5 dark:border-emerald-500/30 dark:bg-emerald-950/20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                      Recommended Daily Targets (saved plan)
                    </p>
                    <p className="mt-0.5 text-xs tabular-nums text-zinc-700 dark:text-zinc-300">
                      TDEE {Math.round(rec.tdee_kcal ?? 0).toLocaleString()} {deltaText} ={' '}
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {Math.round(rec.calories_kcal ?? 0).toLocaleString()} kcal/day
                      </span>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleApplyRecommendedGoals(true)}
                    disabled={applyingGoals || bodyProfileMutation.isPending}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {applyingGoals && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Apply Recommended Goals</span>
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-2 rounded-md border border-zinc-200 bg-white p-2.5 text-center text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <div>
                    <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                      Protein
                    </p>
                    <p className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {Math.round(rec.protein_g ?? 0)}g
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                      Carbs
                    </p>
                    <p className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {Math.round(rec.carbs_g ?? 0)}g
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                      Fat
                    </p>
                    <p className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {Math.round(rec.fat_g ?? 0)}g
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-medium uppercase text-zinc-500 dark:text-zinc-400">
                      Fiber
                    </p>
                    <p className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {Math.round(rec.fiber_g ?? 0)}g
                    </p>
                  </div>
                </div>

                {rec.estimated_months_to_goal !== null &&
                  rec.estimated_months_to_goal !== undefined && (
                    <p className="text-xs tabular-nums text-zinc-600 dark:text-zinc-400">
                      Timeline to goal weight: ~{rec.estimated_months_to_goal.toFixed(1)} mo
                      {etaDate ? ` · Est. ${etaDate}` : ''}
                    </p>
                  )}

                {rec.warning && (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>{rec.warning}</span>
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Visible Metrics Toggles */}
        <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">
            Visible Metrics on Stats Page
          </h3>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Body Metrics
              </p>
              <div className="grid grid-cols-2 gap-2">
                {BODY_METRIC_TOGGLES.map((item) => (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-center gap-2 text-xs text-zinc-800 dark:text-zinc-200"
                  >
                    <input
                      type="checkbox"
                      checked={visibleMetricsDraft[item.key] !== false}
                      onChange={(e) =>
                        setVisibleMetricsDraft((prev) => ({
                          ...prev,
                          [item.key]: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600"
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Nutrition KPIs
              </p>
              <div className="grid grid-cols-2 gap-2">
                {NUTRITION_KPI_TOGGLES.map((item) => (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-center gap-2 text-xs text-zinc-800 dark:text-zinc-200"
                  >
                    <input
                      type="checkbox"
                      checked={visibleMetricsDraft[item.key] !== false}
                      onChange={(e) =>
                        setVisibleMetricsDraft((prev) => ({
                          ...prev,
                          [item.key]: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 rounded-sm border-zinc-300 text-emerald-600 accent-emerald-600"
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={bodyProfileMutation.isPending || bodyProfileQuery.isPending}
            className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
          >
            {bodyProfileMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            <span>Save Body Profile</span>
          </button>
        </div>
      </form>

      {/* Sharing with Other Users */}
      <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <div className="border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Sharing with Other Users
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Let other Ration users view, log, and reuse your recipes and updated foods. Your diary
            and weight logs remain private.
          </p>
        </div>

        {sharingErr && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{sharingErr}</span>
          </div>
        )}

        {sharingQuery.isPending ? (
          <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
            <span>Loading users…</span>
          </div>
        ) : sharingQuery.isError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{getErrorMessage(sharingQuery.error, 'Failed to load sharing settings.')}</span>
          </div>
        ) : (sharingQuery.data?.users.length ?? 0) === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            No other accounts exist on this server yet. Once another user registers, they will
            appear here.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {sharingQuery.data?.users.map((other) => {
              const isBusy = togglingUserId === other.id;
              return (
                <li
                  key={other.id}
                  className="flex flex-col justify-between gap-3 px-4 py-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {other.display_name}
                      </p>
                      {other.shared_with_me && (
                        <span className="rounded-sm border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                          Shares with you
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                      {other.email}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <span className="text-xs text-zinc-600 dark:text-zinc-400">
                      Share my recipes &amp; updated foods
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={other.sharing_with_them}
                      aria-label={`Share my recipes and updated foods with ${other.display_name}`}
                      disabled={isBusy}
                      onClick={() =>
                        toggleShareMutation.mutate({
                          targetUserId: other.id,
                          enabled: !other.sharing_with_them,
                        })
                      }
                      className={[
                        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-600/40 disabled:cursor-not-allowed disabled:opacity-60',
                        other.sharing_with_them
                          ? 'bg-emerald-600'
                          : 'bg-zinc-300 dark:bg-zinc-700',
                      ].join(' ')}
                    >
                      <span
                        className={[
                          'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform',
                          other.sharing_with_them ? 'translate-x-5' : 'translate-x-0',
                        ].join(' ')}
                      />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Change Password */}
      <form
        onSubmit={(e) => void handleChangePassword(e)}
        className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <KeyRound className="h-4 w-4 text-zinc-500" />
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Change Password
          </h2>
        </div>

        {passwordErr && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{passwordErr}</span>
          </div>
        )}
        {passwordMsg && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{passwordMsg}</span>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="pw-current" className={LABEL_CLASS}>
              Current Password
            </label>
            <input
              id="pw-current"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label htmlFor="pw-new" className={LABEL_CLASS}>
              New Password
            </label>
            <input
              id="pw-new"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label htmlFor="pw-confirm" className={LABEL_CLASS}>
              Confirm New Password
            </label>
            <input
              id="pw-confirm"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={passwordSaving}
            className="inline-flex items-center gap-2 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {passwordSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>Update Password</span>
          </button>
        </div>
      </form>

      {/* Admin USDA Bulk Import */}
      {isAdmin && (
        <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Admin: USDA FoodData Central Import
            </h2>
          </div>

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Downloads and imports the USDA Foundation and SR Legacy datasets into the shared foods
            table and rebuilds the FTS5 search index.
          </p>

          {startImportMutation.isError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{getErrorMessage(startImportMutation.error, 'Failed to start import.')}</span>
            </div>
          )}

          {usdaStatus && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-zinc-700 dark:text-zinc-300">
                  Status:{' '}
                  <span
                    className={[
                      'uppercase',
                      usdaStatus.state === 'running'
                        ? 'text-amber-600 dark:text-amber-400'
                        : usdaStatus.state === 'completed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : usdaStatus.state === 'error'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-zinc-500 dark:text-zinc-400',
                    ].join(' ')}
                  >
                    {usdaStatus.state}
                  </span>
                </span>
                <span className="tabular-nums text-zinc-600 dark:text-zinc-400">
                  Imported: {usdaStatus.imported_count.toLocaleString()} · Total USDA:{' '}
                  {usdaStatus.total_usda_foods.toLocaleString()}
                </span>
              </div>
              {usdaStatus.message && (
                <p className="mt-1.5 text-zinc-600 dark:text-zinc-400">{usdaStatus.message}</p>
              )}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => startImportMutation.mutate()}
              disabled={importRunning || startImportMutation.isPending}
              className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {importRunning || startImportMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Database className="h-4 w-4" />
              )}
              <span>{importRunning ? 'Import Running…' : 'Start USDA Bulk Import'}</span>
            </button>
          </div>
        </div>
      )}

      {/* App & Session */}
      <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white shadow-xs dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Refresh App</p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Clear cached app files and load the latest version.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleForceRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-2 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh App'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Session</p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Sign out on this device.</p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-2 rounded-md border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-50 dark:border-red-900/60 dark:bg-zinc-950 dark:text-red-300 dark:hover:bg-red-950/50"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
