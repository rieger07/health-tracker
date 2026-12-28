import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  LogOut,
  Save,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
} from 'lucide-react';
import {
  ApiError,
  changePassword,
  fetchGoals,
  fetchUsdaImportStatus,
  startUsdaImport,
  updateGoals,
  updateProfile,
} from '../api/client';
import type { UserGoals } from '../api/types';
import { useAuth } from '../context/AuthContext';

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error) return err.message;
  return fallback;
}

const INPUT_CLASS =
  'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500';
const LABEL_CLASS =
  'mb-1 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400';

interface GoalDraft {
  calories_kcal: string;
  protein_g: string;
  carbs_g: string;
  fat_g: string;
  fiber_g: string;
  sodium_mg: string;
  sugar_g: string;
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
      void queryClient.invalidateQueries({ queryKey: ['diary'] });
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

    const parsed = {
      calories_kcal: Number(goalDraft.calories_kcal),
      protein_g: Number(goalDraft.protein_g),
      carbs_g: Number(goalDraft.carbs_g),
      fat_g: Number(goalDraft.fat_g),
      fiber_g: Number(goalDraft.fiber_g),
      sodium_mg: Number(goalDraft.sodium_mg),
      sugar_g: Number(goalDraft.sugar_g),
    };

    if (Object.values(parsed).some((v) => !Number.isFinite(v) || v < 0)) {
      setGoalsErr('All goal values must be non-negative numbers.');
      return;
    }

    goalsMutation.mutate(parsed);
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
              Carbs (g)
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

      {/* Sign Out */}
      <div className="flex items-center justify-between rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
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
  );
}
