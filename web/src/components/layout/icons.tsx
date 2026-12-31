// Line icons of the navigation (24 x 24, drawn with the text color).
import type { ReactNode } from 'react';

const PATHS = {
  Investments: <path d="M4 17.5 9.5 12l3.5 3.5L20 8M15 8h5v5" />,
  Money: (
    <>
      <path d="M18.5 8.5V6.5a2 2 0 0 0-2-2h-10a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a1.5 1.5 0 0 0 1.5-1.5v-8a1.5 1.5 0 0 0-1.5-1.5H6.5" />
      <circle cx="16" cy="14" r="1.2" />
    </>
  ),
  Plan: <path d="M6 20.5V4.5h12l-3 4 3 4H6" />,
  Transactions: <path d="M4 8.5h15l-3.5-3.5M20 15.5H5l3.5 3.5" />,
  Overview: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4v8h8" />
    </>
  ),
  Assets: (
    <>
      <ellipse cx="12" cy="6.5" rx="7" ry="2.8" />
      <path d="M5 6.5v5c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-5" />
      <path d="M5 11.5v5.5c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-5.5" />
    </>
  ),
  Activity: <path d="M4 8.5h15l-3.5-3.5M20 15.5H5l3.5 3.5" />,
  Fund: <polyline points="4,17 9.5,11.5 13,14.5 20,7" />,
  Stock: <path d="M5 19V11M10 19V6M15 19v-9M20 19V4" />,
  Gold: <path d="M4 17l2.2-7h11.6L20 17z" />,
  Savings: (
    <>
      <ellipse cx="12" cy="7" rx="7" ry="3" />
      <path d="M5 7v10c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
    </>
  ),
  Daily: (
    <>
      <rect x="3.5" y="6" width="17" height="12" rx="2" />
      <path d="M3.5 10.5h17" />
    </>
  ),
  Shared: (
    <>
      <circle cx="8.5" cy="8.5" r="3" />
      <circle cx="16" cy="9.5" r="2.5" />
      <path d="M3 19c0-3.3 2.4-5.5 5.5-5.5S14 15.700 14 19M15.500 14.200c3 0 5 1.800 5 4.800" />
    </>
  ),
  Futures: <path d="M8 19V5M4.500 8.500L8 5l3.500 3.500M16 5v14M12.500 15.500L16 19l3.500-3.500" />,
  Gear: (
    <>
      <circle cx="12" cy="12" r="2.6" />
      <circle cx="12" cy="12" r="6.2" />
      <path d="M12 5.8V3.5M12 20.5v-2.3M18.2 12h2.3M3.5 12h2.3M16.4 7.6 18 6M6 18l1.6-1.6M16.4 16.4 18 18M6 6l1.6 1.6" />
    </>
  ),
  More: (
    <>
      <circle cx="5.5" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="18.5" cy="12" r="1.3" />
    </>
  ),
  Sources: <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  Reconciliation: (
    <>
      <circle cx="12" cy="12" r="8" />
      <polyline points="8.5,12.2 11,14.6 15.5,9.6" />
    </>
  ),
  Settings: (
    <>
      <path d="M4 7.5h9M17 7.5h3M4 16.5h3M11 16.5h9" />
      <circle cx="15" cy="7.5" r="2" />
      <circle cx="9" cy="16.5" r="2" />
    </>
  ),
  Taxes: <path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8M14 3.5 18.5 8M14 3.5V8h4.5M9 12.5h6M9 16h4" />,
  'Log out': <path d="M14 4.5h3.5a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H14M10 16l-4-4 4-4M6 12h10" />,
  Calendar: (
    <>
      <rect x="4.5" y="5.5" width="15" height="14" rx="2" />
      <path d="M4.5 10h15M9 3.5v4M15 3.5v4" />
    </>
  ),
  Chevron: <polyline points="9,6 15,12 9,18" />,
  Filter: <path d="M4 6.5h16M7 12h10M10 17.5h4" />,
  Outside: <path d="M13.5 5H19v5.5M19 5l-8 8M10 6H6.500a1.500 1.500 0 0 0-1.500 1.500v10A1.500 1.500 0 0 0 6.500 19h10a1.500 1.500 0 0 0 1.500-1.500V14" />,
  Download: <path d="M12 4.5v10M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />,
  Sync: <path d="M19 12a7 7 0 0 1-12.2 4.7M5 12a7 7 0 0 1 12.2-4.7M17.5 3.8v3.6h-3.6M6.5 20.2v-3.6h3.6" />,
  Edit: <path d="M5 19l.8-3.6L15.6 5.6a1.9 1.9 0 0 1 2.8 2.8L8.6 18.2 5 19zM13.8 7.4l2.8 2.8" />,
  Check: <polyline points="5.5,12.5 10,17 18.5,7.5" />,
  Close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  Plus: <path d="M12 5.5v13M5.5 12h13" />,
  Eye: (
    <>
      <path d="M2.8 12s3.4-6 9.2-6 9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  EyeOff: <path d="M4 4l16 16M10.2 6.2A9.6 9.6 0 0 1 12 6c5.8 0 9.2 6 9.2 6a15 15 0 0 1-2.6 3.3M6.4 7.6A15.4 15.4 0 0 0 2.8 12s3.4 6 9.2 6a9 9 0 0 0 4.1-1M9.9 10a2.6 2.6 0 0 0 3.8 3.6" />,
  Back: <polyline points="15,6 9,12 15,18" />,
  Move: <path d="M12 4v16M4 12h16M9.5 6.5 12 4l2.5 2.5M9.5 17.5 12 20l2.5-2.5M6.5 9.5 4 12l2.5 2.5M17.5 9.5 20 12l-2.5 2.5" />,
  Card: (
    <>
      <rect x="3.5" y="6" width="17" height="12" rx="2" />
      <path d="M3.5 10h17M7 14.5h3" />
    </>
  ),
  Phone: (
    <>
      <rect x="7.5" y="3.5" width="9" height="17" rx="2" />
      <path d="M11 17.5h2" />
    </>
  ),
  Cash: (
    <>
      <rect x="3.5" y="7" width="17" height="10" rx="1.5" />
      <circle cx="12" cy="12" r="2.2" />
    </>
  ),
  Food: <path d="M7 4v6M5 4v4a2 2 0 0 0 4 0V4M7 10v10M16.5 20v-7M16.5 13c-2 0-2.5-2-2.5-4.5S15 4 16.5 4z" />,
  Transport: (
    <>
      <rect x="5.5" y="4" width="13" height="12.5" rx="2.5" />
      <path d="M5.5 11h13M9 14h.01M15 14h.01M8.5 16.5 6.5 20M15.5 16.5l2 3.5" />
    </>
  ),
  Shopping: <path d="M5.5 8.5h13L17.5 20h-11zM9 8.5V7a3 3 0 0 1 6 0v1.5" />,
  Leisure: <path d="M4 9V6.5h16V9a3 3 0 0 0 0 6v2.5H4V15a3 3 0 0 0 0-6zM14 7v2M14 11v2M14 15v2" />,
  Home: <path d="M4.5 11 12 4.5l7.5 6.5M6.5 9.5V19.5h11V9.5M10 19.5v-5h4v5" />,
  // Generic types of sources, for kinds without their own logo.
  Exchange: (
    <>
      <path d="M8 4.5v15M16 4.5v15" />
      <rect x="5.5" y="8" width="5" height="7" rx="1" />
      <rect x="13.5" y="6.5" width="5" height="6.5" rx="1" />
    </>
  ),
  Wallet: (
    <>
      <path d="M18.5 8.5V6.5a2 2 0 0 0-2-2h-10a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a1.5 1.5 0 0 0 1.5-1.5v-8a1.5 1.5 0 0 0-1.5-1.5H6.5" />
      <circle cx="16" cy="14" r="1.2" />
    </>
  ),
  Bank: (
    <>
      <path d="M4 9.5 12 4.5l8 5M5 19.5h14M6.5 10.5v6.5M10 10.5v6.5M14 10.5v6.5M17.5 10.5v6.5" />
    </>
  ),
  Broker: (
    <>
      <rect x="4" y="7.5" width="16" height="11.5" rx="2" />
      <path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M7.5 15.5l3-3 2 2 4-4" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
