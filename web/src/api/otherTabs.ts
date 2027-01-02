// What the tabs of one browser tell each other (localStorage).
export const LOGOUT_KEY = 'wealthview.logout';

/** Tell other open tabs about a logout. A rejected login in another tab must not close this one. */
export function notifyLogout(): void {
  try {
    localStorage.setItem(LOGOUT_KEY, '1');
    localStorage.removeItem(LOGOUT_KEY);
  } catch {
    // Storage blocked: the server session has still ended.
  }
}
