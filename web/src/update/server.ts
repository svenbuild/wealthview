// TypeScript side of the local Server plugin (web/android/.../server/ServerPlugin.kt): which server the Android app opens.
// Null in a browser, in an app made for one server and in an older app. A page can only open the question: the address is
// typed, checked and kept in the app itself.
import { useEffect, useState } from 'react';
import { isAndroidShell } from './apkUpdater';

interface ServerPlugin {
  state(): Promise<{ address: string; canChange: boolean }>;
  change(): Promise<void>;
}

let registered: ServerPlugin | undefined;

async function server(): Promise<{ plugin: ServerPlugin } | null> {
  if (!isAndroidShell()) return null;
  const { Capacitor, registerPlugin } = await import('@capacitor/core');
  if (!Capacitor.isPluginAvailable('Server')) return null;
  registered ??= registerPlugin<ServerPlugin>('Server');
  return { plugin: registered };
}

export async function changeServer(): Promise<void> {
  await (await server())?.plugin.change();
}

/** "wealth.example.org", when it can be changed. */
export function useChosenServer(): string | null {
  const [host, setHost] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void server()
      .then((found) => found?.plugin.state())
      .then((state) => active && state?.canChange && setHost(new URL(state.address).host))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return host;
}
