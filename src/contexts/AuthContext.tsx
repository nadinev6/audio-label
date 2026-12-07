import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { isCloudMode, supabase } from '../lib/supabase';
import type { UserProfile } from '../types';

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  loading: boolean;
  isCloud: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithMagicLink: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const LOCAL_DEV_PROFILE: UserProfile = {
  id: 'local-dev-admin',
  email: 'local@audio-label.dev',
  display_name: 'Local Admin',
  role: 'admin',
  country: 'South Africa',
  dialects: ['South African English'],
  languages: ['South African English'],
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(isCloudMode ? null : LOCAL_DEV_PROFILE);
  const [loading, setLoading] = useState<boolean>(isCloudMode);

  const loadProfile = useCallback(async (authUser: User | null) => {
    if (!supabase || !authUser) {
      setProfile(isCloudMode ? null : LOCAL_DEV_PROFILE);
      return;
    }

    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    if (error || !data) {
      // Fallback profile if trigger hasn't settled yet
      setProfile({
        id: authUser.id,
        email: authUser.email || '',
        display_name: authUser.email?.split('@')[0] || 'Reviewer',
        role: 'labeler',
        country: '',
        dialects: [],
        languages: [],
      });
      return;
    }

    setProfile({
      id: data.id,
      email: data.email,
      display_name: data.display_name || data.email.split('@')[0],
      role: data.role,
      country: typeof data.country === 'string' ? data.country : '',
      dialects: Array.isArray(data.dialects) ? data.dialects : [],
      languages: Array.isArray(data.languages) ? data.languages : [],
    });
  }, []);

  useEffect(() => {
    if (!isCloudMode || !supabase) {
      setLoading(false);
      return;
    }

    let mounted = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      setUser(data.session?.user ?? null);
      await loadProfile(data.session?.user ?? null);
      if (mounted) setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      void loadProfile(nextSession?.user ?? null);
      setLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [loadProfile]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!supabase) return;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }, []);

  const signInWithMagicLink = useCallback(async (email: string) => {
    if (!supabase) return;
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: window.location.origin,
      },
    });
    if (error) throw error;
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    setProfile(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadProfile(user);
  }, [loadProfile, user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        loading,
        isCloud: isCloudMode,
        signIn,
        signInWithMagicLink,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
