// TypeScript side of the local HomeWidget plugin (web/android/.../widget/HomeWidgetPlugin.kt): the net worth on the
// phone's home screen. An app installed before it has no such plugin: everything here is then left out.
import { isAndroidShell } from './apkUpdater';

export interface WidgetState {
  /** One is on the home screen. */
  placed: boolean;
  /** This phone's home screen lets an app offer its widget. */
  canAdd: boolean;
}

interface HomeWidgetPlugin {
  state(): Promise<WidgetState>;
  add(): Promise<void>;
  hideAmounts(options: { hidden: boolean }): Promise<void>;
  clear(): Promise<void>;
}

let registered: HomeWidgetPlugin | undefined;

/** The plugin (wrapped, see apkUpdater), or null in a browser and in an older app. */
async function homeWidget(): Promise<{ plugin: HomeWidgetPlugin } | null> {
  if (!isAndroidShell()) return null;
  const { Capacitor, registerPlugin } = await import('@capacitor/core');
  if (!Capacitor.isPluginAvailable('HomeWidget')) return null;
  registered ??= registerPlugin<HomeWidgetPlugin>('HomeWidget');
  return { plugin: registered };
}

export async function widgetState(): Promise<WidgetState | null> {
  return (await homeWidget())?.plugin.state() ?? null;
}

/** Android asks where the widget goes. */
export async function addWidget(): Promise<void> {
  await (await homeWidget())?.plugin.add();
}

/** The widget hides its amounts together with the app. */
export async function hideWidgetAmounts(hidden: boolean): Promise<void> {
  await (await homeWidget())?.plugin.hideAmounts({ hidden });
}

/** Signed out: the widget shows no numbers until it has new ones. */
export async function clearWidget(): Promise<void> {
  await (await homeWidget())?.plugin.clear();
}
