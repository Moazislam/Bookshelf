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

  // Portals can stop propagation before an event reaches the window. Cancel
  // browser defaults there in capture, without swallowing reader gestures.
  const popupZoom = (event: Event) => {
    if (
      !(event.target instanceof Element) ||
      !event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
    )
      return;
    if (event instanceof WheelEvent) wheel(event);
    else if (event.type === "touchstart") {
      if ((event as TouchEvent).touches.length > 1) event.preventDefault();
    } else gesture(event);
  };
  const popupEvents = ["touchstart", "wheel", "gesturestart", "gesturechange"];
  for (const name of popupEvents) win.addEventListener(name, popupZoom, { capture: true, passive: false });
  win.addEventListener("keydown", key, true);
  win.addEventListener("wheel", wheel, { passive: false });
  win.addEventListener("gesturestart", gesture, { passive: false });
  return () => {
    root.style.touchAction = previous;
    for (const name of popupEvents) win.removeEventListener(name, popupZoom, true);
    win.removeEventListener("keydown", key, true);
    win.removeEventListener("wheel", wheel);
    win.removeEventListener("gesturestart", gesture);
  };
}
