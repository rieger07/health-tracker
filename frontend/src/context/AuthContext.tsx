import { createContext, useCallback, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  fetchAppConfig,
  fetchCurrentUser,
  loginUser,
  logoutUser,
  registerUser,
} from '../api/client';
import type { AppConfig, LoginInput, RegisterInput, User } from '../api/types';

interface AuthContextValue {
  user: User | null;
  config: AppConfig | null;
  isLoading: boolean;
  login: (input: LoginInput) => Promise<User>;
  register: (input: RegisterInput) => Promise<User>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
  refreshConfig: () => Promise<AppConfig | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const CONFIG_QUERY_KEY = ['app-config'] as const;
const ME_QUERY_KEY = ['auth-me'] as const;

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const configQuery = useQuery<AppConfig>({
    queryKey: CONFIG_QUERY_KEY,
    queryFn: fetchAppConfig,
    staleTime: 60_000,
    retry: 1,
  });

  const meQuery = useQuery<User | null>({
    queryKey: ME_QUERY_KEY,
    queryFn: async () => {
      try {
        return await fetchCurrentUser();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return null;
        }
        throw err;
      }
    },
    staleTime: 60_000,
    retry: false,
  });

  const login = useCallback(
    async (input: LoginInput): Promise<User> => {
      const user = await loginUser(input);
      queryClient.setQueryData(ME_QUERY_KEY, user);
      return user;
    },
    [queryClient],
  );

  const register = useCallback(
    async (input: RegisterInput): Promise<User> => {
      const user = await registerUser(input);
      queryClient.setQueryData(ME_QUERY_KEY, user);
      await queryClient.invalidateQueries({ queryKey: CONFIG_QUERY_KEY });
      return user;
    },
    [queryClient],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await logoutUser();
    } finally {
      queryClient.setQueryData(ME_QUERY_KEY, null);
      queryClient.removeQueries({
        predicate: (query) =>
          query.queryKey[0] !== CONFIG_QUERY_KEY[0] && query.queryKey[0] !== ME_QUERY_KEY[0],
      });
    }
  }, [queryClient]);

  const refreshUser = useCallback(async (): Promise<User | null> => {
    const result = await meQuery.refetch();
    return result.data ?? null;
  }, [meQuery]);

  const refreshConfig = useCallback(async (): Promise<AppConfig | null> => {
    const result = await configQuery.refetch();
    return result.data ?? null;
  }, [configQuery]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: meQuery.data ?? null,
      config: configQuery.data ?? null,
      isLoading: configQuery.isPending || meQuery.isPending,
      login,
      register,
      logout,
      refreshUser,
      refreshConfig,
    }),
    [
      meQuery.data,
      meQuery.isPending,
      configQuery.data,
      configQuery.isPending,
      login,
      register,
      logout,
      refreshUser,
      refreshConfig,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
