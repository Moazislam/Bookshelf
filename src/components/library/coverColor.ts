type ColorBucket = { red: number; green: number; blue: number; weight: number };

export function dominantCoverColor(pixels: Uint8ClampedArray): string | null {
  const buckets = new Map<number, ColorBucket>();
  let dominant: ColorBucket | undefined;

  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [red, green, blue, alpha] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    if (!alpha) continue;

    // Group nearby colours so small variations in a cover's background count together.
    const key = (red >> 5) * 64 + (green >> 5) * 8 + (blue >> 5);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { red: 0, green: 0, blue: 0, weight: 0 };
      buckets.set(key, bucket);
    }
    bucket.red += red * alpha;
    bucket.green += green * alpha;
    bucket.blue += blue * alpha;
    bucket.weight += alpha;
    if (!dominant || bucket.weight > dominant.weight) dominant = bucket;
  }

  if (!dominant) return null;
  const { red, green, blue, weight } = dominant;
  const hex = [red, green, blue].map((channel) =>
    Math.round(channel / weight)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${hex.join("")}`;
}

type CachedColor = { version: number; color: string | null };
const recentColors = new Map<string, CachedColor>();
const storageKey = (id: string) => `bookshelf.coverColor.${id}`;

export function readCoverColor(id: string, version: number): string | null | undefined {
  const cached = recentColors.get(id);
  if (cached?.version === version) return cached.color;
  try {
    const stored = localStorage.getItem(storageKey(id));
    const [storedVersion, color] = stored?.split(":") ?? [];
    if (storedVersion === String(version) && /^#[0-9a-f]{6}$/.test(color)) return color;
  } catch {
    // The current session's cache also works in webviews with storage disabled.
  }
}

export function cacheCoverColor(id: string, version: number, image: HTMLImageElement) {
  if (readCoverColor(id, version) !== undefined) return;

  let color: string | null = null;
  if (image.crossOrigin === "anonymous") {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 16;
      const context = canvas.getContext("2d");
      if (context) {
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        color = dominantCoverColor(context.getImageData(0, 0, canvas.width, canvas.height).data);
      }
    } catch (error) {
      console.warn("Could not read cover colour", error);
    }
  }

  recentColors.set(id, { color, version });
  if (color) {
    try {
      localStorage.setItem(storageKey(id), `${version}:${color}`);
    } catch {
      // The colour remains available for this session if storage is full or disabled.
    }
  }
}
