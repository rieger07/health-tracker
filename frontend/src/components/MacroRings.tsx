import type { DailyDiaryOut, UserGoals } from '../api/types';

export interface MacroRingsProps {
  totals: DailyDiaryOut['totals'];
  goals: UserGoals;
}

interface MetricBarConfig {
  key: string;
  label: string;
  value: number;
  goal: number;
  unit: string;
  barClass: string;
  overBarClass?: string;
  isLimit?: boolean;
  sublabel?: string;
}

function formatMetric(value: number, unit: string): string {
  if (unit === 'mg') {
    return `${Math.round(value).toLocaleString()}`;
  }
  return value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, '');
}

export function MacroRings({ totals, goals }: MacroRingsProps) {
  const calorieGoal = Math.max(goals.calories_kcal || 0, 1);
  const calories = Math.max(totals.calories_kcal || 0, 0);
  const diff = Math.round(goals.calories_kcal - calories);
  const isOver = diff < 0;
  const pct = Math.min((calories / calorieGoal) * 100, 100);

  const radius = 50;
  const strokeWidth = 10;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pct / 100);

  const ringStrokeClass = isOver
    ? 'stroke-red-500 dark:stroke-red-400'
    : pct >= 90
      ? 'stroke-emerald-500 dark:stroke-emerald-400'
      : 'stroke-emerald-600 dark:stroke-emerald-500';

  const isNetCarbs = goals.carb_mode === 'net';

  const metrics: MetricBarConfig[] = [
    {
      key: 'protein',
      label: 'Protein',
      value: totals.protein_g,
      goal: goals.protein_g,
      unit: 'g',
      barClass: 'bg-emerald-600 dark:bg-emerald-500',
    },
    {
      key: 'carbs',
      label: isNetCarbs ? 'Net Carbs' : 'Carbs',
      value: isNetCarbs ? totals.net_carbs_g : totals.carbs_g,
      goal: goals.carbs_g,
      unit: 'g',
      barClass: 'bg-sky-600 dark:bg-sky-500',
      sublabel: isNetCarbs ? `Total: ${formatMetric(totals.carbs_g, 'g')} g` : undefined,
    },
    {
      key: 'fat',
      label: 'Fat',
      value: totals.fat_g,
      goal: goals.fat_g,
      unit: 'g',
      barClass: 'bg-amber-500 dark:bg-amber-400',
    },
    {
      key: 'fiber',
      label: 'Fiber',
      value: totals.fiber_g,
      goal: goals.fiber_g,
      unit: 'g',
      barClass: 'bg-teal-600 dark:bg-teal-500',
    },
    {
      key: 'sugar',
      label: 'Sugar',
      value: totals.sugar_g,
      goal: goals.sugar_g,
      unit: 'g',
      barClass: 'bg-violet-500 dark:bg-violet-400',
      overBarClass: 'bg-red-500 dark:bg-red-400',
      isLimit: true,
    },
    {
      key: 'sodium',
      label: 'Sodium',
      value: totals.sodium_mg,
      goal: goals.sodium_mg,
      unit: 'mg',
      barClass: 'bg-zinc-600 dark:bg-zinc-400',
      overBarClass: 'bg-red-500 dark:bg-red-400',
      isLimit: true,
    },
  ];

  return (
    <div className="grid grid-cols-1 items-center gap-6 sm:grid-cols-[164px_1fr]">
      {/* Calorie Progress Ring */}
      <div className="flex flex-col items-center justify-center">
        <div className="relative h-36 w-36">
          <svg
            viewBox="0 0 120 120"
            className="h-full w-full -rotate-90"
            role="img"
            aria-label={`${Math.round(calories)} of ${Math.round(goals.calories_kcal)} kilocalories consumed`}
          >
            <circle
              cx="60"
              cy="60"
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              className="stroke-zinc-200 dark:stroke-zinc-800"
            />
            <circle
              cx="60"
              cy="60"
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className={`transition-[stroke-dashoffset] duration-300 ${ringStrokeClass}`}
            />
          </svg>

          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            <span
              className={[
                'tabular-nums text-2xl font-bold tracking-tight',
                isOver ? 'text-red-600 dark:text-red-400' : 'text-zinc-900 dark:text-zinc-100',
              ].join(' ')}
            >
              {Math.abs(diff).toLocaleString()}
            </span>
            <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {isOver ? 'kcal over' : 'kcal left'}
            </span>
          </div>
        </div>

        <p className="tabular-nums mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="font-medium text-zinc-900 dark:text-zinc-100">
            {Math.round(calories).toLocaleString()}
          </span>{' '}
          / {Math.round(goals.calories_kcal).toLocaleString()} kcal
        </p>
      </div>

      {/* Macro & Limit Bars */}
      <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2">
        {metrics.map((metric) => {
          const safeGoal = metric.goal > 0 ? metric.goal : 0;
          const ratio = safeGoal > 0 ? (metric.value / safeGoal) * 100 : 0;
          const clamped = Math.min(Math.max(ratio, 0), 100);
          const overLimit = Boolean(metric.isLimit && safeGoal > 0 && metric.value > safeGoal);

          return (
            <div key={metric.key} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-700 dark:text-zinc-300">{metric.label}</span>
                <span
                  className={[
                    'tabular-nums',
                    overLimit
                      ? 'font-semibold text-red-600 dark:text-red-400'
                      : 'text-zinc-500 dark:text-zinc-400',
                  ].join(' ')}
                >
                  <span
                    className={
                      overLimit
                        ? 'text-red-600 dark:text-red-400'
                        : 'font-medium text-zinc-900 dark:text-zinc-100'
                    }
                  >
                    {formatMetric(metric.value, metric.unit)}
                  </span>{' '}
                  / {formatMetric(safeGoal, metric.unit)} {metric.unit}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
                <div
                  className={[
                    'h-full rounded-full transition-[width] duration-300',
                    overLimit && metric.overBarClass ? metric.overBarClass : metric.barClass,
                  ].join(' ')}
                  style={{ width: `${clamped}%` }}
                />
              </div>
              {metric.sublabel && (
                <p className="tabular-nums text-[10px] text-zinc-400 dark:text-zinc-500">
                  {metric.sublabel}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
