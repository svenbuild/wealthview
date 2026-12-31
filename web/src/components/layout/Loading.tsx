// Shown while the app's start answer or a part of its script loads. `data-loading` lets the screenshot script and the
// tests wait.
export function Loading() {
  return (
    <p className="starting" data-loading="true">
      Loading
    </p>
  );
}
