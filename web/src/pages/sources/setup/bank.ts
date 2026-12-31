// To the page of a bank and back: the bank sends the browser back without what was open here.

/** Kept in this tab while the user is at the bank: only then the address holds the bank's answer, not words from somebody's link. */
const ASKED = 'wv-asked-bank';
/** The setups that wait meanwhile (?next=...). */
const WAITING = 'wv-setup-waiting';

export function leaveForBank(url: string): void {
  sessionStorage.setItem(ASKED, '1');
  const waiting = new URLSearchParams(window.location.search).get('next');
  if (waiting === null) sessionStorage.removeItem(WAITING);
  else sessionStorage.setItem(WAITING, waiting);
  window.location.assign(url);
}

export const isBackFromBank = (): boolean => sessionStorage.getItem(ASKED) !== null;
export const forgetBank = (): void => sessionStorage.removeItem(ASKED);

/** What waited; null: nothing. Tells it once. */
export function backFromBank(): string | null {
  const waiting = sessionStorage.getItem(WAITING);
  sessionStorage.removeItem(WAITING);
  return waiting;
}
