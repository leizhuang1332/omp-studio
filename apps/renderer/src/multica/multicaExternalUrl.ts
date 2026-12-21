/** Open a page outside the app: through the desktop shell when there is one, else a new browser tab. */
export function openExternalUrl(url: string): void {
  const chrome = (globalThis as { ompStudioChrome?: { openUrl?: (args: { url: string }) => unknown } }).ompStudioChrome;
  if (chrome?.openUrl !== undefined) {
    chrome.openUrl({ url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
