import { useState, type FormEvent } from 'react';
import { AudioWaveform, KeyRound, Mail, Sparkles } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

export function LoginPage() {
  const { signIn, signInWithMagicLink } = useAuth();
  const [mode, setMode] = useState<'password' | 'magic'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [magicSent, setMagicSent] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMagicSent(false);
    setSubmitting(true);
    try {
      if (mode === 'magic') {
        await signInWithMagicLink(email.trim());
        setMagicSent(true);
      } else {
        await signIn(email.trim(), password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-4">
      <div className="clay-card max-w-md w-full p-8 space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-[18px] bg-primary text-primary-foreground flex items-center justify-center shadow-[var(--clay-shadow-primary)]">
            <AudioWaveform className="w-6 h-6" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold tracking-tight">Audio Label</h1>
            <p className="text-xs text-muted-foreground">
              Labeler, Voice Artist &amp; QA Workspace
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-muted shadow-[var(--clay-shadow-inset)]">
          <button
            type="button"
            onClick={() => {
              setMode('password');
              setError(null);
              setMagicSent(false);
            }}
            className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              mode === 'password'
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            Password
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('magic');
              setError(null);
              setMagicSent(false);
            }}
            className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              mode === 'magic'
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Magic Link
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="block text-xs font-medium text-foreground">
              Email address
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-muted text-sm text-foreground border border-border/70 focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          {mode === 'password' && (
            <div className="space-y-1.5">
              <label htmlFor="login-password" className="block text-xs font-medium text-foreground">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-muted text-sm text-foreground border border-border/70 focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-destructive/10 border border-destructive/30 px-3.5 py-2.5 text-xs text-destructive">
              {error}
            </div>
          )}

          {magicSent && (
            <div className="rounded-xl bg-primary/10 border border-primary/30 px-3.5 py-2.5 text-xs text-primary">
              Check your inbox! We sent a one-click sign-in link to <strong>{email}</strong>.
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="clay-btn-primary w-full py-2.5 text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {submitting
              ? 'Signing in...'
              : mode === 'magic'
              ? 'Send Sign-In Link'
              : 'Sign In'}
          </button>
        </form>

        <p className="text-[11px] text-muted-foreground text-center leading-relaxed">
          Invite-only workspace. Contact your project coordinator if you need a labeler or voice
          artist account.
        </p>
      </div>
    </div>
  );
}

export default LoginPage;
