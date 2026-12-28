// Radix keeps closing surfaces mounted when their animation name changes.
export const overlayMotion =
  "data-[state=open]:animate-[fade-in_var(--motion-normal)_var(--motion-ease)] data-[state=closed]:animate-[fade-out_var(--motion-fast)_var(--motion-ease)_forwards]";
export const surfaceMotion =
  "data-[state=open]:animate-[scale-in_var(--motion-normal)_var(--motion-ease)] data-[state=closed]:animate-[scale-out_var(--motion-fast)_var(--motion-ease)_forwards] data-[state=closed]:pointer-events-none";
