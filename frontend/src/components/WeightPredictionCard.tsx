import { Link } from 'react-router-dom';
import { Activity, TrendingDown, TrendingUp } from 'lucide-react';
import type {
  WeightBehaviorStatus,
  WeightPrediction,
  WeightPredictionConfidence,
} from '../api/types';
import { KG_TO_LB } from '../utils/units';

export interface WeightPredictionCardProps {
  prediction: WeightPrediction | undefined;
  unitSystem: 'metric' | 'imperial';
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

function formatShortDate(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const month = MONTH_ABBR[Number(parts[1]) - 1];
  return month ? `${month} ${Number(parts[2])}, ${parts[0]}` : isoDate;
}

function convertKg(kg: number, unitSystem: 'metric' | 'imperial'): number {
  return unitSystem === 'imperial' ? kg * KG_TO_LB : kg;
}

function formatSignedRate(
  kgValue: number | null,
  unitSystem: 'metric' | 'imperial',
  periodLabel: string,
): string {
  if (kgValue === null || !Number.isFinite(kgValue)) return '—';
  const val = convertKg(kgValue, unitSystem);
  const unit = unitSystem === 'imperial' ? 'lb' : 'kg';
  if (Math.abs(val) < 0.05) return `0.0 ${unit}/${periodLabel}`;
  const sign = val > 0 ? '+' : '−';
  return `${sign}${Math.abs(val).toFixed(1)} ${unit}/${periodLabel}`;
}

function formatSignedChange(kgValue: number | null, unitSystem: 'metric' | 'imperial'): string {
  if (kgValue === null || !Number.isFinite(kgValue)) return '—';
  const val = convertKg(kgValue, unitSystem);
  const unit = unitSystem === 'imperial' ? 'lb' : 'kg';
  if (Math.abs(val) < 0.05) return `0.0 ${unit}`;
  const sign = val > 0 ? '+' : '−';
  return `${sign}${Math.abs(val).toFixed(1)} ${unit}`;
}

function confidenceMeta(confidence: WeightPredictionConfidence): {
  label: string;
  className: string;
} {
  switch (confidence) {
    case 'high':
      return {
        label: 'High confidence',
        className:
          'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300',
      };
    case 'medium':
      return {
        label: 'Moderate',
        className:
          'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300',
      };
    case 'low':
      return {
        label: 'Early',
        className:
          'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
      };
    case 'insufficient':
      return {
        label: 'Need more data',
        className:
          'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
      };
  }
}

function statusMeta(status: WeightBehaviorStatus): { label: string; className: string } {
  switch (status) {
    case 'ahead':
      return {
        label: 'Ahead of pace',
        className:
          'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300',
      };
    case 'on_track':
      return {
        label: 'On track',
        className:
          'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300',
      };
    case 'slower':
      return {
        label: 'Slower than predicted',
        className:
          'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300',
      };
    case 'opposite':
      return {
        label: 'Opposite trend',
        className:
          'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300',
      };
    case 'insufficient_data':
      return {
        label: 'Need more data',
        className:
          'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
      };
  }
}

export function WeightPredictionCard({ prediction, unitSystem }: WeightPredictionCardProps) {
  if (!prediction) return null;

  const conf = confidenceMeta(prediction.confidence);
  const status = statusMeta(prediction.behavior_status);

  if (
    prediction.behavior_status === 'insufficient_data' ||
    prediction.confidence === 'insufficient'
  ) {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-600 dark:text-sky-400" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Actual vs. Predicted Trend
            </h2>
          </div>
          <span
            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${conf.className}`}
          >
            {conf.label}
          </span>
        </div>
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          {prediction.behavior_summary ||
            'Log at least 2 weigh-ins spanning 3+ days to compare your actual trend against your calorie-predicted trajectory.'}
        </p>
      </div>
    );
  }

  const refWeeklyKg =
    prediction.predicted_basis === 'calories'
      ? prediction.predicted_rate_kg_per_week
      : prediction.planned_rate_kg_per_week;
  const refMonthlyKg =
    prediction.predicted_basis === 'calories'
      ? prediction.predicted_rate_kg_per_month
      : prediction.planned_rate_kg_per_month;
  const basisLabel =
    prediction.predicted_basis === 'calories'
      ? 'From logged calories'
      : prediction.predicted_basis === 'plan'
        ? 'From goal plan'
        : 'No baseline yet';

  const projectedDateLabel = formatShortDate(prediction.projected_goal_date);
  const plannedDateLabel = formatShortDate(prediction.planned_goal_date);
  const variance = prediction.tdee_variance_kcal;

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="h-4 w-4 text-sky-600 dark:text-sky-400" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Actual vs. Predicted Trend
            </h2>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${conf.className}`}
            >
              {conf.label}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${status.className}`}
            >
              {status.label}
            </span>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">{prediction.behavior_summary}</p>
        </div>

        <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
          {prediction.weight_entries_count} weigh-ins · {prediction.calorie_logged_days} kcal days
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Actual Pace */}
        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Actual Pace
          </p>
          <p className="mt-1 flex items-center gap-1 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {(prediction.actual_rate_kg_per_week ?? 0) < 0 ? (
              <TrendingDown className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (prediction.actual_rate_kg_per_week ?? 0) > 0 ? (
              <TrendingUp className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            ) : null}
            <span>{formatSignedRate(prediction.actual_rate_kg_per_week, unitSystem, 'wk')}</span>
          </p>
          <p className="mt-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            {formatSignedRate(prediction.actual_rate_kg_per_month, unitSystem, 'mo')} ·{' '}
            {formatSignedChange(prediction.observed_change_kg, unitSystem)} over{' '}
            {prediction.span_days}d
          </p>
        </div>

        {/* Predicted / Planned Pace */}
        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            {prediction.predicted_basis === 'calories' ? 'Predicted Pace' : 'Planned Pace'}
          </p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatSignedRate(refWeeklyKg, unitSystem, 'wk')}
          </p>
          <p className="mt-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            {formatSignedRate(refMonthlyKg, unitSystem, 'mo')} · {basisLabel}
          </p>
        </div>

        {/* Observed vs. Formula TDEE */}
        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Observed TDEE
          </p>
          {prediction.observed_tdee_kcal !== null ? (
            <>
              <p className="mt-1 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {Math.round(prediction.observed_tdee_kcal).toLocaleString()}{' '}
                <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                  kcal/day
                </span>
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                {prediction.formula_tdee_kcal !== null && (
                  <span className="text-zinc-500 dark:text-zinc-400">
                    Formula: {Math.round(prediction.formula_tdee_kcal).toLocaleString()}
                  </span>
                )}
                {variance !== null && (
                  <span
                    className={[
                      'rounded-sm border px-1.5 py-px text-[10px] font-medium',
                      variance > 0
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : variance < 0
                          ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300'
                          : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
                    ].join(' ')}
                  >
                    {variance > 0 ? '+' : variance < 0 ? '−' : ''}
                    {Math.abs(Math.round(variance))} kcal/day
                  </span>
                )}
              </div>
            </>
          ) : (
            <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              Needs 7+ day span, 3+ weigh-ins, and 4+ logged meal days to estimate.
            </p>
          )}
        </div>

        {/* Projected Goal Date */}
        <div className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Projected Goal Date
          </p>
          {projectedDateLabel ? (
            <>
              <p className="mt-1 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {projectedDateLabel}
              </p>
              <p className="mt-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {prediction.projected_months_to_goal !== null
                  ? `~${prediction.projected_months_to_goal.toFixed(1)} mo`
                  : ''}
                {plannedDateLabel ? ` · Plan: ${plannedDateLabel}` : ''}
              </p>
            </>
          ) : plannedDateLabel ? (
            <>
              <p className="mt-1 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Not moving toward goal yet
              </p>
              <p className="mt-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                Planned: {plannedDateLabel}
              </p>
            </>
          ) : (
            <Link
              to="/settings#body-profile"
              className="mt-2 inline-block text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
            >
              Set goal weight →
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
