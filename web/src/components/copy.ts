// Copying a text. Browsers give the clipboard only to pages over https (and localhost): at home over http the old way is left.

/** `near`: an element of the open sheet, which keeps the focus inside itself. */
export async function copyText(text: string, near: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.className = 'visually-hidden';
    near.parentElement!.append(field);
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    near.focus();
    return copied;
  }
}
