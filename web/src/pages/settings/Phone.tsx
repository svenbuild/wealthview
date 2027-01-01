// The address of this WealthView as a QR code: the Android app asks for it at its first start. The code holds the address
// alone ("https://wealth.example.com"), so the camera of any phone opens it too.
import { isAndroidShell } from '../../update/apkUpdater';
import { SettingsGroup } from './Groups';
import { QrCode } from './QrCode';

/** Only this computer knows itself by these names. */
const isOnlyHere = (hostname: string) => /^(localhost|127\.|\[::1\])/.test(hostname);

export function PhoneSection({ address = window.location }: { address?: Pick<Location, 'origin' | 'hostname'> }) {
  if (isAndroidShell()) return null;
  return (
    <SettingsGroup title="On your phone" info="The Android app asks for this address when you first open it. You can also scan it with your phone's camera to open it in the browser.">
      {isOnlyHere(address.hostname) ? (
        <p className="empty">You opened WealthView at an address that only works on this computer. Open it at its network address to see a QR code here.</p>
      ) : (
        <div className="phone-address">
          <QrCode text={address.origin} label="QR code with this server's address" />
          <span className="mono">{address.origin}</span>
        </div>
      )}
    </SettingsGroup>
  );
}
