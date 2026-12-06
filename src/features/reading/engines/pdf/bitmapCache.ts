import { isMobile } from "@/services/api";

const MB = 1024 * 1024;

/** The cache owns its bitmaps. Callers must draw them before yielding. */
export class PdfBitmapCache {
  private readonly bitmaps = new Map<string, ImageBitmap>();
  private bytes = 0;

  constructor(private readonly budget = (isMobile() ? 16 : 40) * MB) {}

  get(key: string): ImageBitmap | undefined {
    const bitmap = this.bitmaps.get(key);
    if (bitmap) {
      this.bitmaps.delete(key);
      this.bitmaps.set(key, bitmap);
    }
    return bitmap;
  }

  set(key: string, bitmap: ImageBitmap) {
    this.evict(key);
    this.bitmaps.set(key, bitmap);
    this.bytes += bitmap.width * bitmap.height * 4;
    for (const oldest of this.bitmaps.keys()) {
      if (this.bytes <= this.budget) break;
      this.evict(oldest);
    }
  }

  clear() {
    for (const bitmap of this.bitmaps.values()) bitmap.close();
    this.bitmaps.clear();
    this.bytes = 0;
  }

  private evict(key: string) {
    const bitmap = this.bitmaps.get(key);
    if (!bitmap) return;
    this.bytes -= bitmap.width * bitmap.height * 4;
    this.bitmaps.delete(key);
    bitmap.close();
  }
}
