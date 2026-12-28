import { describe, expect, it, vi } from "vitest";
import { createReadAloudPlayback, EMPTY_READ_ALOUD_PLAYBACK, type ReadAloudPage } from "./playback";
import type { SpeechBackend, SpeechEvent, SpeechRequest } from "./speech";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((pass, fail) => {
    resolve = pass;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Options = Omit<Parameters<typeof createReadAloudPlayback>[0], "backend" | "onChange" | "getSpeechOptions">;

function setup({ nativePause = false, ...options }: Options & { nativePause?: boolean } = {}) {
  let listener: ((event: SpeechEvent) => void) | undefined;
  let state = EMPTY_READ_ALOUD_PLAYBACK;
  let rate = 1;
  const backend = {
    kind: nativePause ? "windows" : "android",
    supportsPause: nativePause,
    getVoices: async () => [],
    subscribeVoices: () => () => {},
    subscribe: (handler: (event: SpeechEvent) => void) => {
      listener = handler;
      return () => {
        listener = undefined;
      };
    },
    speak: vi.fn(async (_request: SpeechRequest) => {}),
    stop: vi.fn(async () => {}),
    pause: vi.fn(),
    resume: vi.fn(),
    dispose: vi.fn(),
  } satisfies SpeechBackend;
  const player = createReadAloudPlayback({
    ...options,
    backend,
    getSpeechOptions: () => ({ rate }),
    onChange: (snapshot) => {
      state = snapshot;
    },
  });
  return {
    player,
    backend,
    get state() {
      return state;
    },
    get requests() {
      return backend.speak.mock.calls.map(([request]) => request);
    },
    setRate(value: number) {
      rate = value;
    },
    emit(type: SpeechEvent["type"], id = backend.speak.mock.lastCall?.[0].id, message?: string) {
      if (id) listener?.({ type, id, message });
    },
  };
}

describe("read aloud playback", () => {
  it("starts at the sentence containing the viewport offset and retains the source range", () => {
    const playback = setup();
    const page = { text: "First sentence. \n  Second sentence. Third sentence.", start: 24 };
    playback.player.setPage(page);
    playback.player.play();
    expect(playback.state.page).toBe(page);
    expect(playback.state.index).toBe(1);
    const { start, end } = playback.state.sentence!;
    expect(page.text.slice(start, end)).toBe("Second sentence.");
    expect(playback.requests[0].text).toBe("Second sentence.");
  });

  it("advances through sentences and readable pages, including a change of language", async () => {
    const secondPage = { text: "هل تقرأ الكتاب؟ نعم، أقرأه.", language: "ar-EG" };
    const loadNextPage = vi
      .fn<NonNullable<Options["loadNextPage"]>>()
      .mockResolvedValueOnce({ text: "\n --- " })
      .mockResolvedValueOnce(secondPage)
      .mockResolvedValue(null);
    const playback = setup({ loadNextPage });
    playback.player.setPage({ text: "Der Hund ist hier. Das ist das Buch.", language: "de" });
    playback.player.play();
    playback.emit("end");
    expect(playback.requests.map(({ text }) => text)).toEqual(["Der Hund ist hier.", "Das ist das Buch."]);
    expect(playback.state.index).toBe(1);
    playback.emit("end");
    expect(playback.state.status).toBe("loading");
    await vi.waitFor(() => expect(playback.state.page).toBe(secondPage));
    expect(playback.requests.at(-1)).toMatchObject({ text: "هل تقرأ الكتاب؟", lang: "ar-EG" });
    playback.emit("end");
    expect(playback.requests.at(-1)?.text).toBe("نعم، أقرأه.");
    playback.emit("end");
    await vi.waitFor(() => expect(playback.state.status).toBe("finished"));
    expect(loadNextPage).toHaveBeenCalledTimes(3);
  });

  it("chooses Arabic for an Arabic sentence inside an English page", () => {
    const playback = setup();
    playback.player.setPage({ text: "The first sentence. هل تقرأ الكتاب؟ The last sentence.", language: "en-US" });
    playback.player.play();
    playback.emit("end");
    expect(playback.state.language).toBe("ar");
    playback.emit("end");
    expect(playback.requests.map(({ lang }) => lang)).toEqual(["en-US", "ar", "en-US"]);
  });

  it("moves backward and forward, waiting for stop and ignoring canceled events", async () => {
    const playback = setup();
    const stopping = deferred<void>();
    playback.backend.stop.mockReturnValueOnce(stopping.promise);
    playback.player.setPage({ text: "First sentence. Second sentence. Third sentence." });
    playback.player.play();
    const firstUtterance = playback.requests[0].id;
    playback.player.next();
    playback.player.next();
    playback.emit("end", firstUtterance);
    playback.emit("error", firstUtterance, "Canceled");
    expect(playback.state.index).toBe(2);
    expect(playback.backend.speak).toHaveBeenCalledTimes(1);
    stopping.resolve();
    await vi.waitFor(() => expect(playback.requests.at(-1)?.text).toBe("Third sentence."));
    playback.player.previous();
    await vi.waitFor(() => expect(playback.requests.at(-1)?.text).toBe("Second sentence."));
    expect(playback.requests.map(({ text }) => text)).toEqual(["First sentence.", "Third sentence.", "Second sentence."]);
  });

  it("loads the previous page at its last sentence, keeping playback paused", async () => {
    const previous = { text: "First sentence. Second sentence." };
    const playback = setup({ loadPreviousPage: async () => previous });
    playback.player.setPage({ text: "Last sentence." });
    playback.player.play();
    playback.player.pause();
    playback.player.previous();
    await vi.waitFor(() => expect(playback.state.page).toBe(previous));
    expect(playback.state).toMatchObject({ status: "paused", index: 1 });
    expect(playback.requests.map(({ text }) => text)).toEqual(["Last sentence."]);
    playback.player.resume();
    expect(playback.requests.at(-1)?.text).toBe("Second sentence.");
  });

  it("pauses a pending page transition and speaks the new sentence after resuming", async () => {
    const nextPage = deferred<ReadAloudPage>();
    const playback = setup({ loadNextPage: () => nextPage.promise });
    playback.player.setPage({ text: "First page." });
    playback.player.play();
    playback.emit("end");
    playback.player.pause();
    const next = { text: "Second page." };
    nextPage.resolve(next);
    await vi.waitFor(() => expect(playback.state.page).toBe(next));
    expect(playback.state.status).toBe("paused");
    expect(playback.backend.speak).toHaveBeenCalledTimes(1);
    playback.player.resume();
    expect(playback.requests.at(-1)?.text).toBe("Second page.");
  });

  it("uses native pause when available and restarts after a rate change", async () => {
    const playback = setup({ nativePause: true });
    playback.player.setPage({ text: "First sentence. Second sentence." });
    playback.player.play();
    playback.player.pause();
    playback.player.resume();
    expect(playback.backend.pause).toHaveBeenCalledOnce();
    expect(playback.backend.resume).toHaveBeenCalledOnce();
    expect(playback.backend.stop).not.toHaveBeenCalled();
    expect(playback.backend.speak).toHaveBeenCalledOnce();
    playback.setRate(1.5);
    playback.player.restart();
    await vi.waitFor(() => expect(playback.requests.at(-1)).toMatchObject({ text: "First sentence.", rate: 1.5 }));
    expect(playback.backend.stop).toHaveBeenCalledOnce();
  });

  it("aborts a page transition on close and stops outstanding speech when disposed", async () => {
    const nextPage = deferred<ReadAloudPage>();
    const loadNextPage = vi.fn(() => nextPage.promise);
    const playback = setup({ loadNextPage });
    playback.player.setPage({ text: "First page." });
    playback.player.play();
    playback.emit("end");
    playback.player.setPage(null);
    expect(loadNextPage).toHaveBeenCalledWith(expect.objectContaining({ aborted: true }));
    nextPage.resolve({ text: "Late page." });
    await Promise.resolve();
    expect(playback.state).toEqual(EMPTY_READ_ALOUD_PLAYBACK);
    playback.player.setPage({ text: "Selected text." });
    playback.player.play();
    const stopping = deferred<void>();
    playback.backend.stop.mockReturnValueOnce(stopping.promise);
    playback.player.dispose();
    playback.emit("end");
    expect(playback.backend.stop).toHaveBeenCalledOnce();
    expect(playback.backend.dispose).not.toHaveBeenCalled();
    stopping.resolve();
    await vi.waitFor(() => expect(playback.backend.dispose).toHaveBeenCalledOnce());
    expect(playback.requests.map(({ text }) => text)).toEqual(["First page.", "Selected text."]);
  });

  it("cancels an active utterance on close and ignores its late completion", () => {
    const loadNextPage = vi.fn(async () => null);
    const playback = setup({ loadNextPage });
    playback.player.setPage({ text: "Selected text." });
    playback.player.play();
    playback.player.setPage(null);
    playback.emit("end");
    expect(playback.backend.stop).toHaveBeenCalledOnce();
    expect(loadNextPage).not.toHaveBeenCalled();
    expect(playback.state).toEqual(EMPTY_READ_ALOUD_PLAYBACK);
  });

  it("keeps a long sentence highlighted across chunks and ignores late responses", async () => {
    const playback = setup();
    const firstSpeak = deferred<void>();
    playback.backend.speak.mockReturnValueOnce(firstSpeak.promise);
    const sentence = `${"the text ".repeat(100).trimEnd()}.`;
    playback.player.setPage({ text: `${sentence} Another sentence.` });
    playback.player.play();
    playback.emit("end");
    const [first, second] = playback.requests;
    expect(`${first.text} ${second.text}`).toBe(sentence);
    expect(playback.state.index).toBe(0);
    firstSpeak.reject(new Error("A stale native response"));
    await Promise.resolve();
    expect(playback.state.status).toBe("playing");
    playback.emit("end");
    expect(playback.requests.at(-1)?.text).toBe("Another sentence.");
    playback.emit("error", undefined, "Voice removed");
    expect(playback.state).toMatchObject({ status: "error", error: "Voice removed" });
  });
});
