// Capacitor config of the Android shell (docs/ANDROID.md), read by `cap sync` and baked into the APK. Two build settings:
//   WV_SERVER_URL  an app made for this one server; without it the app asks for the address on its first start
//   WV_APP_ID      the id Android knows the app by
import type { CapacitorConfig } from '@capacitor/cli';
import { parseServerUrl } from '../shared/src/version';

const DEFAULT_APP_ID = 'io.github.svenbuild.wealthview';

const serverUrl = process.env.WV_SERVER_URL ? parseServerUrl(process.env.WV_SERVER_URL).origin : undefined;

const config: CapacitorConfig = {
  // Never change the app id of an app that is in use (like its signing key): Android treats another id as another app.
  appId: process.env.WV_APP_ID || DEFAULT_APP_ID,
  appName: 'WealthView',
  // The APK bundles only the offline page; everything else comes from the server.
  webDir: 'android/shell-web',
  // Behind every page (web/src/styles/tokens.css --bg): no white flash while one loads.
  backgroundColor: '#000000',
  server: {
    url: serverUrl,
    // No allowNavigation: Capacitor keeps only the server origin inside the app (other links go to the system browser)
    // and gives the plugin bridge to exactly that origin.
    // Shown when the server cannot be reached.
    errorPath: 'index.html',
  },
};

export default config;
