import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PhoneSection } from './Phone';

const at = (href: string) => new URL(href) as unknown as Location;

describe('the QR code for the phone', () => {
  it('holds the address alone, and says so where only works on this computer it', () => {
    render(<PhoneSection address={at('http://192.168.1.10:8080/settings?x=1')} />);
    expect(screen.getByRole('img', { name: /QR code/ })).toBeTruthy();
    expect(screen.getByText('http://192.168.1.10:8080')).toBeTruthy();
    cleanup();
    render(<PhoneSection address={at('http://localhost:8080/settings')} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText(/only works on this computer/)).toBeTruthy();
  });
});
