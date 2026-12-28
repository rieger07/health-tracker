import { useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { AlertCircle, Loader2 } from 'lucide-react';
import { ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';

type Mode = 'login' | 'register';

export function LoginPage() {
  const { user, config, isLoading, login, register } = useAuth();
  const location = useLocation();
  const [mode, setMode] = useState<Mode>('login');
  const [allowFirstUserSetup, setAllowFirstUserSetup] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [unitSystem, setUnitSystem] = useState<'imperial' | 'metric'>('imperial');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registrationOpen = config?.allow_registration !== false;
  const showRegisterTab = registrationOpen || allowFirstUserSetup;
  const activeMode: Mode = mode === 'register' && !showRegisterTab ? 'login' : mode;

  if (!isLoading && user) {
    const redirectTo = (location.state as { from?: string } | null)?.from || '/';
    return <Navigate to={redirectTo} replace />;
  }

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (activeMode === 'login') {
        await login({ email: email.trim(), password });
      } else {
        await register({
          email: email.trim(),
          password,
          display_name: displayName.trim(),
          unit_system: unitSystem,
        });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Authentication failed. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-10 dark:bg-zinc-950">
      <div className="w-full max-w-sm">
        {/* Branding */}
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-lg border border-emerald-600/70 bg-zinc-950 text-xl font-bold tracking-tight text-zinc-100">
            R
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {config?.app_name ?? 'Ration'}
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Calorie, macro, and micronutrient tracking
          </p>
        </div>

        {/* Auth Card */}
        <div className="rounded-lg border border-zinc-200 bg-white p-6 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
          {showRegisterTab ? (
            <div
              className="mb-5 grid grid-cols-2 gap-1 rounded-md border border-zinc-200 bg-zinc-100 p-1 dark:border-zinc-800 dark:bg-zinc-950"
              role="tablist"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === 'login'}
                onClick={() => switchMode('login')}
                className={[
                  'rounded-sm px-3 py-1.5 text-sm font-medium transition-colors',
                  activeMode === 'login'
                    ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                ].join(' ')}
              >
                Sign In
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeMode === 'register'}
                onClick={() => switchMode('register')}
                className={[
                  'rounded-sm px-3 py-1.5 text-sm font-medium transition-colors',
                  activeMode === 'register'
                    ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                ].join(' ')}
              >
                Create Account
              </button>
            </div>
          ) : (
            <h2 className="mb-5 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Sign In
            </h2>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {activeMode === 'register' && (
              <div>
                <label
                  htmlFor="display-name"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
                >
                  Display Name
                </label>
                <input
                  id="display-name"
                  type="text"
                  required
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="email"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
              >
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400"
              >
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                minLength={activeMode === 'register' ? 8 : undefined}
                autoComplete={activeMode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={activeMode === 'register' ? 'Minimum 8 characters' : '••••••••'}
                className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-500"
              />
            </div>

            {activeMode === 'register' && (
              <div>
                <span className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-zinc-600 dark:text-zinc-400">
                  Units
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(['imperial', 'metric'] as const).map((unit) => (
                    <button
                      key={unit}
                      type="button"
                      onClick={() => setUnitSystem(unit)}
                      className={[
                        'rounded-md border px-3 py-2 text-xs font-medium capitalize transition-colors',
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
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-600/40 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:focus:ring-offset-zinc-900"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{activeMode === 'login' ? 'Sign In' : 'Create Account'}</span>
            </button>
          </form>

          {!registrationOpen && !allowFirstUserSetup && (
            <div className="mt-4 border-t border-zinc-200 pt-3 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              Registration is disabled by the administrator.{' '}
              <button
                type="button"
                onClick={() => {
                  setAllowFirstUserSetup(true);
                  switchMode('register');
                }}
                className="font-medium text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400"
              >
                First-time setup?
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
