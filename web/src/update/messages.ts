// TypeScript side of the local Messages plugin (web/android/.../messages/MessagesPlugin.kt): the plan's messages as
// notifications of the phone. An app installed before it has no such plugin: everything here is then left out.
import { isAndroidShell } from './apkUpdater';

export interface MessagesState {
  /** The phone shows messages of this app. */
  allowed: boolean;
}

interface MessagesPlugin {
  state(): Promise<MessagesState>;
  allow(): Promise<MessagesState>;
  refresh(): Promise<void>;
}

let registered: MessagesPlugin | undefined;

/** The plugin (wrapped, see apkUpdater), or null in a browser and in an older app. */
async function messages(): Promise<{ plugin: MessagesPlugin } | null> {
  if (!isAndroidShell()) return null;
  const { Capacitor, registerPlugin } = await import('@capacitor/core');
  if (!Capacitor.isPluginAvailable('Messages')) return null;
  registered ??= registerPlugin<MessagesPlugin>('Messages');
  return { plugin: registered };
}

/** Null in a browser and in an older app. */
export async function messagesState(): Promise<MessagesState | null> {
  return (await messages())?.plugin.state() ?? null;
}

/** Android asks the user, or opens its settings when it does not ask anymore; then whether messages are allowed. */
export async function allowMessages(): Promise<boolean> {
  return (await (await messages())?.plugin.allow())?.allowed ?? false;
}

/** Asks the server now instead of within the next half hour. */
export async function refreshMessages(): Promise<void> {
  await (await messages())?.plugin.refresh();
}
