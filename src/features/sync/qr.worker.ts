import jsQR from "jsqr";

/** Reads one camera frame at a time, away from the interface thread. */
self.onmessage = ({ data: frame }: MessageEvent<ImageData>) => {
  let text: string | null = null;
  try {
    text = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: "dontInvert" })?.data || null;
  } catch {
    // A frame the decoder cannot handle is the same as one without a code.
  }
  self.postMessage(text);
};
