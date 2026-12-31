import { Link } from 'react-router-dom';
import { Settings2 } from 'lucide-react';
import type { BodyProfileOut } from '../api/types';
import { displayWeightValue } from '../utils/units';

export interface BodyMetricsPanelProps {
  profile: BodyProfileOut | undefined;
  unitSystem: 'imperial' | 'metric';
  onCustomize?: () => void;
}

const BODY_METRIC_KEYS = [
  'bmi',
  'bmr',
  'tdee',
  'goal_weight',
  'whtr',
  'body_fat',
  'protein_per_weight',
] as const;

type BodyMetricKey = (typeof BODY_METRIC_KEYS)[number];

function fmtWeight(kg: number, unitSystem: 'imperial' | 'metric'): string {
  const val = displayWeightValue(kg, unitSystem);
  const unit = unitSystem === 'imperial' ? 'lb' : 'kg';
  return `${val.toFixed(1)} ${unit}`;
}

function fmtSignedWeight(deltaKg: number, unitSystem: 'imperial' | 'metric'): string {
  const val = displayWeightValue(Math.abs(deltaKg), unitSystem);
  const unit = unitSystem === 'imperial' ? 'lb' : 'kg';
  if (Math.abs(deltaKg) < 0.05) return `0.0 ${unit}`;
  const sign = deltaKg > 0 ? '+' : '−';
  return `${sign}${val.toFixed(1)} ${unit}`;
}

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
  const month = MONTH_ABBR[Number(parts[1]) - 1];
  return month ? `${month} ${parts[0]}` : isoDate;
}

function formatPlanLine(
  goalPlan: BodyProfileOut['goal_plan'],
  unitSystem: 'imperial' | 'metric',
): string {
  if (goalPlan.goal_type === 'maintain') {
    return 'Plan: Maintain';
  }
  const verb = goalPlan.goal_type === 'lose' ? 'Lose' : 'Gain';
  const paceVal =
    unitSystem === 'imperial' ? goalPlan.pace_lb_per_month : goalPlan.pace_kg_per_month;
  const unit = unitSystem === 'imperial' ? 'lb' : 'kg';
  const delta = Math.round(goalPlan.recommended.daily_calorie_delta ?? 0);
  const deltaStr = delta === 0 ? '0 kcal/day' : delta > 0 ? `+${delta} kcal/day` : `−${Math.abs(delta)} kcal/day`;
  return `Plan: ${verb} ${Number(paceVal.toFixed(1))} ${unit}/mo (${deltaStr})`;
}

function MissingPrompt({ label }: { label: string }) {
  return (
    <Link
      to="/settings#body-profile"
      className="mt-2 inline-block text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
    >
      {label} →
    </Link>
  );
}

export function BodyMetricsPanel({ profile, unitSystem, onCustomize }: BodyMetricsPanelProps) {
  const visible = profile?.visible_metrics ?? {};
  const enabledKeys: BodyMetricKey[] = BODY_METRIC_KEYS.filter((key) => visible[key] !== false);

  if (enabledKeys.length === 0) {
    return null;
  }

  const computed = profile?.computed;
  const hasAnyBaseInput = Boolean(
    profile?.height_cm ||
      profile?.birth_year ||
      profile?.goal_weight_kg ||
      profile?.waist_cm ||
      profile?.neck_cm ||
      profile?.hip_cm ||
      computed?.latest_weight_kg,
  );

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Body Metrics</h2>
          {computed?.latest_weight_date && (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Based on weigh-in from {computed.latest_weight_date}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          {onCustomize && (
            <button
              type="button"
              onClick={onCustomize}
              className="text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              Show / Hide
            </button>
          )}
          <Link
            to="/settings#body-profile"
            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span>Edit Body Profile</span>
          </Link>
        </div>
      </div>

      {!hasAnyBaseInput ? (
        <div className="rounded-md border border-dashed border-zinc-300 bg-zinc-50 p-4 text-center dark:border-zinc-700 dark:bg-zinc-950">
          <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
            Configure your body profile to unlock estimates
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Add height, birth year, activity level, goal weight, or optional tape measurements.
          </p>
          <Link
            to="/settings#body-profile"
            className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
          >
            Set up Body Profile
          </Link>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {enabledKeys.includes('bmi') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                BMI
              </p>
              {computed?.bmi !== null && computed?.bmi !== undefined ? (
                <>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {computed.bmi.toFixed(1)}
                    </span>
                    {computed.bmi_category && (
                      <span className="rounded-sm border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {computed.bmi_category}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    Screening estimate only — ignores muscle mass
                  </p>
                </>
              ) : (
                <MissingPrompt label="Add height & weight" />
              )}
            </div>
          )}

          {enabledKeys.includes('bmr') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                BMR (Mifflin-St Jeor)
              </p>
              {computed?.bmr_kcal !== null && computed?.bmr_kcal !== undefined ? (
                <>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {Math.round(computed.bmr_kcal).toLocaleString()}{' '}
                    <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                      kcal/day
                    </span>
                  </p>
                  {computed.bmr_note && (
                    <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                      {computed.bmr_note}
                    </p>
                  )}
                </>
              ) : (
                <MissingPrompt label="Add height, birth year & weight" />
              )}
            </div>
          )}

          {enabledKeys.includes('tdee') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Est. TDEE
              </p>
              {computed?.tdee_kcal !== null && computed?.tdee_kcal !== undefined ? (
                <>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {Math.round(computed.tdee_kcal).toLocaleString()}{' '}
                    <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                      kcal/day
                    </span>
                  </p>
                  {computed.calorie_goal_vs_tdee !== null &&
                    computed.calorie_goal_vs_tdee !== undefined && (
                      <span
                        className={[
                          'mt-1.5 inline-flex rounded-sm border px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
                          computed.calorie_goal_vs_tdee < 0
                            ? 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300'
                            : computed.calorie_goal_vs_tdee > 0
                              ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300',
                        ].join(' ')}
                      >
                        {computed.calorie_goal_vs_tdee === 0
                          ? 'Maintenance vs goal'
                          : computed.calorie_goal_vs_tdee < 0
                            ? `${Math.round(computed.calorie_goal_vs_tdee)} kcal deficit vs goal`
                            : `+${Math.round(computed.calorie_goal_vs_tdee)} kcal surplus vs goal`}
                      </span>
                    )}
                  {profile?.goal_plan.recommended.available && (
                    <p className="mt-1.5 text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                      {formatPlanLine(profile.goal_plan, unitSystem)}
                    </p>
                  )}
                </>
              ) : (
                <MissingPrompt label="Add height, birth year & weight" />
              )}
            </div>
          )}

          {enabledKeys.includes('goal_weight') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Goal Weight
              </p>
              {profile?.goal_weight_kg !== null && profile?.goal_weight_kg !== undefined ? (
                <>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {fmtWeight(profile.goal_weight_kg, unitSystem)}
                  </p>
                  {computed?.goal_weight_delta_kg !== null &&
                  computed?.goal_weight_delta_kg !== undefined ? (
                    <p className="mt-1.5 text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                      Delta: {fmtSignedWeight(computed.goal_weight_delta_kg, unitSystem)} from
                      latest
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      Log a weigh-in to see delta
                    </p>
                  )}
                  {profile.goal_plan.recommended.estimated_months_to_goal !== null &&
                    profile.goal_plan.recommended.estimated_months_to_goal !== undefined && (
                      <p className="mt-1 text-[11px] tabular-nums text-emerald-700 dark:text-emerald-400">
                        ~{profile.goal_plan.recommended.estimated_months_to_goal.toFixed(1)} mo
                        {formatGoalDate(profile.goal_plan.recommended.estimated_goal_date)
                          ? ` · Est. ${formatGoalDate(profile.goal_plan.recommended.estimated_goal_date)}`
                          : ''}
                      </p>
                    )}
                </>
              ) : (
                <MissingPrompt label="Set goal weight" />
              )}
            </div>
          )}

          {enabledKeys.includes('whtr') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Waist-to-Height Ratio
              </p>
              {computed?.waist_to_height_ratio !== null &&
              computed?.waist_to_height_ratio !== undefined ? (
                <>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {computed.waist_to_height_ratio.toFixed(2)}
                    </span>
                    {computed.whtr_category && (
                      <span className="rounded-sm border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {computed.whtr_category}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    &lt;0.50 target
                  </p>
                </>
              ) : (
                <MissingPrompt label="Add height & waist" />
              )}
            </div>
          )}

          {enabledKeys.includes('body_fat') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                {computed?.body_fat_source === 'manual'
                  ? 'Body Fat % (Manual)'
                  : 'Est. Body Fat % (US Navy)'}
              </p>
              {computed?.body_fat_pct !== null && computed?.body_fat_pct !== undefined ? (
                <>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {computed.body_fat_pct.toFixed(1)}%
                  </p>
                  {computed.lean_mass_kg !== null && computed.lean_mass_kg !== undefined && (
                    <p className="mt-1.5 text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                      Lean mass: {fmtWeight(computed.lean_mass_kg, unitSystem)}
                    </p>
                  )}
                </>
              ) : (
                <MissingPrompt label="Add sex, height & tape measurements" />
              )}
            </div>
          )}

          {enabledKeys.includes('protein_per_weight') && (
            <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Protein Goal / Weight
              </p>
              {computed?.protein_goal_g_per_lb !== null &&
              computed?.protein_goal_g_per_lb !== undefined &&
              computed?.protein_goal_g_per_kg !== null &&
              computed?.protein_goal_g_per_kg !== undefined ? (
                <>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {unitSystem === 'imperial'
                      ? `${computed.protein_goal_g_per_lb.toFixed(2)} g/lb`
                      : `${computed.protein_goal_g_per_kg.toFixed(2)} g/kg`}
                  </p>
                  <p className="mt-1.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                    {unitSystem === 'imperial'
                      ? `${computed.protein_goal_g_per_kg.toFixed(2)} g/kg`
                      : `${computed.protein_goal_g_per_lb.toFixed(2)} g/lb`}
                  </p>
                </>
              ) : (
                <MissingPrompt label="Log a weigh-in" />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
