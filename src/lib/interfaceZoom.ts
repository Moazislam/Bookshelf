/** Suppress only WebView zoom. Reader handlers still receive the original events. */
export function lockInterfaceZoom(win: Window) {
  const root = win.document.documentElement;
  const previous = root.style.touchAction;
  root.style.touchAction = "pan-x pan-y";

  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
    if (["+", "=", "-", "0"].includes(event.key)) event.preventDefault();
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) event.preventDefault();
  };
  const gesture = (event: Event) => event.preventDefault();

  win.addEventListener("keydown", key);
  win.addEventListener("wheel", wheel, { passive: false });
  win.addEventListener("gesturestart", gesture, { passive: false });
  return () => {
    root.style.touchAction = previous;
    win.removeEventListener("keydown", key);
    win.removeEventListener("wheel", wheel);
    win.removeEventListener("gesturestart", gesture);
  };
}
