import { useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Icon } from './icons';

const placeInHistory = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/**
 * Back to where the page of an asset or account was opened from, at its place, also after a sheet or another part of its
 * list was opened on it; opened by an address of its own, to the list.
 */
export function BackLink() {
  const navigate = useNavigate();
  const [opened] = useState(placeInHistory);
  const back = (event: MouseEvent) => {
    if (opened === 0) return;
    event.preventDefault();
    navigate(opened - 1 - placeInHistory());
  };
  return (
    <Link to="/investments" className="back-link" onClick={back}>
      <Icon name="Back" size={16} />
      Back
    </Link>
  );
}
