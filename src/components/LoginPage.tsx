import React, { useState } from 'react';
import { getLoginOverlay, getAppShell } from '../auth.js';
import { getAccessToken } from '../auth.js';

function LoginPage() {
  const [showOverlay, setShowOverlay] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async (email, password) => {
    try {
      const { data, error } = await getAccessToken();
      if (error) {
        setError(error.message || 'Authentication failed');
        return;
      }
      setShowOverlay(true);
    } catch (err) {
      setError(err.message || 'An unexpected error occurred');
    }
  };

  const handleLogout = async () => {
    // Clear session
    setShowOverlay(false);
  };

  return (
    <div className="login-overlay">
      <div className="login-frame">
        <div className="login-card">
          <h2>Login to Label Studio</h2>
          <form onSubmit={(e) => {
            e.preventDefault();
            const formData = new FormData(e.target);
            const email = formData.get('email');
            const password = formData.get('password');
            if (email && password) {
              handleLogin(email, password);
            }
          }}>
            <div className="input-group">
              <label htmlFor="login-email">Email</label>
              <input
                id="login-email"
                type="email"
                placeholder="Enter your email"
                required
              />
            </div>
            <div className="input-group">
              <label htmlFor="login-password">Password</label>
              <input
                id="login-password"
                type="password"
                placeholder="Enter your password"
                required
              />
            </div>
            {error && <div className="login-error">{error}</div>}
            <button type="submit" className="btn-primary">Sign In</button>
          </form>
          <div className="login-actions">
            <button onClick={handleLogout} className="btn-sm-text">Log Out</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default LoginPage;