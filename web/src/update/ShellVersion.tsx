// Version of the installed Android app (shell) for the Settings page (DESIGN.md 2.9); a browser has none.
import { useEffect, useState } from 'react';
import { shellInfo, type ShellInfo } from './apkUpdater';

export function ShellVersion() {
  const [shell, setShell] = useState<ShellInfo | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void shellInfo().then((info) => active && setShell(info));
    return () => {
      active = false;
    };
  }, []);
  if (!shell) return null;
  return (
    <>
      {shell.versionName} <span className="muted">· build {shell.versionCode}</span>
    </>
  );
}
