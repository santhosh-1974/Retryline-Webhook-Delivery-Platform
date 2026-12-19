import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiClientError, apiRequest, type UserDto } from '../api.js';
import { PublicLayout } from '../components/Layout.js';

function getSafeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/app';
  return raw;
}

function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest<{ user: UserDto }>(`/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      navigate(getSafeNextPath(searchParams.get('next')), { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Unable to reach the server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicLayout>
      <div className="auth-column">
        <h1>{mode === 'signup' ? 'Create account' : 'Log in'}</h1>
        {error && (
          <div className="banner-error" role="alert">
            {error}
          </div>
        )}
        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              className="input"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                id="auth-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
                minLength={mode === 'signup' ? 12 : 1}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {mode === 'signup' && (
              <span className="muted" style={{ fontSize: '14px' }}>
                Use 12 to 128 characters.
              </span>
            )}
          </div>

          {mode === 'signup' && (
            <p className="muted" style={{ fontSize: '14px' }}>
              By creating an account, you agree to the <Link to="/terms">Terms</Link> and{' '}
              <Link to="/privacy">Privacy Policy</Link>.
            </p>
          )}

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? mode === 'signup'
                ? 'Creating account...'
                : 'Logging in...'
              : mode === 'signup'
                ? 'Create account'
                : 'Log in'}
          </button>
        </form>

        <p style={{ marginTop: '24px', fontSize: '14px' }}>
          {mode === 'signup' ? (
            <>
              Already have an account? <Link to="/login">Log in</Link>
            </>
          ) : (
            <>
              Need an account? <Link to="/signup">Create account</Link>
            </>
          )}
        </p>
      </div>
    </PublicLayout>
  );
}

export function SignupPage() {
  return <AuthForm mode="signup" />;
}

export function LoginPage() {
  return <AuthForm mode="login" />;
}
