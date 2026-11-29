/**
 * Copies text to the clipboard. The Clipboard API exists only on HTTPS (and localhost) and can be
 * refused; a wiki reached by plain HTTP in the LAN still copies through a hidden text field.
 * Returns whether it worked, so the button never claims "copied" when nothing was.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refused: try the old way */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  // inside an open modal dialog, or the text field would sit outside it and can't be selected
  (document.querySelector("dialog[open]") ?? document.body).appendChild(ta);
  const focused = document.activeElement as HTMLElement | null;
  try {
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
    focused?.focus?.({ preventScroll: true });
  }
}
