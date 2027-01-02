// Ends the session (POST /api/auth/logout) and returns to the login page.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { notifyLogout } from '../../api/otherTabs';
import { ApiError, apiRequest } from '../../api/client';
import { Icon } from './icons';

export function LogoutButton() {
  const navigate = useNavigate();
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  async function logout() {
    setState('busy');
    try {
      await apiRequest('logout', { body: {} });
    } catch (error) {
      // 401: the session had ended already. Anything else: still logged in, so stay.
      if (!(error instanceof ApiError && error.status === 401)) {
        setState('failed');
        return;
      }
    }
    notifyLogout();
    navigate('/login', { replace: true });
  }
  return (
    <button type="button" className="app-logout" disabled={state === 'busy'} onClick={() => void logout()}>
      <Icon name="Log out" />
      <span>{state === 'failed' ? 'Log out failed, try again' : 'Log out'}</span>
    </button>
  );
}
