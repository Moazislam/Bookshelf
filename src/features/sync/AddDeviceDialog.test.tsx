// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { sync, type SyncPeer, type SyncStatus } from "@/services/sync";
import { resetSyncStore, useSync } from "@/stores/sync";
import { AddDeviceDialog } from "./AddDeviceDialog";

const scanner = vi.hoisted(() => ({ onCode: (_code: string) => {}, mounted: 0 }));
vi.mock("./useQrScanner", async () => {
  const { useEffect } = await import("react");
  return {
    useQrScanner: (onCode: (code: string) => void) => {
      scanner.onCode = onCode;
      useEffect(() => {
        scanner.mounted++;
        return () => void scanner.mounted--;
      }, []);
      return { video: { current: null }, phase: "scanning", foreign: false, retry: () => {} };
    },
  };
});

const desktopStatus: SyncStatus = {
  enabled: true,
  supportsListening: true,
  deviceName: "Desk PC",
  port: 51234,
  addresses: ["192.168.1.12"],
  pairingOpen: false,
  restorePending: false,
  peers: [],
};

const phoneStatus: SyncStatus = {
  ...desktopStatus,
  supportsListening: false,
  deviceName: "My Phone",
  port: null,
  addresses: [],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(sync, "openPairing").mockResolvedValue({ qr: { size: 21, path: "M0 0h7v1h-7z" }, expiresInMs: 180_000 });
  vi.spyOn(sync, "firewallBlocked").mockResolvedValue(false);
  vi.spyOn(sync, "cancelPairing").mockResolvedValue(undefined);
  vi.spyOn(sync, "findDevices").mockResolvedValue([]);
  vi.spyOn(sync, "answerPairing").mockResolvedValue(undefined);
  vi.spyOn(sync, "status").mockResolvedValue(desktopStatus);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderDialog(open = true, onOpenChange = vi.fn()) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <AddDeviceDialog open={open} onOpenChange={onOpenChange} />
      </TooltipProvider>,
    ),
  );
  return onOpenChange;
}

async function openList() {
  await act(async () => buttonByText("Can't scan? Pick from list")!.click());
}

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
}

describe("AddDeviceDialog", () => {
  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("shows the 6-digit code in two groups, focuses No first, and supports Yes and Cancel", async () => {
    useSync.setState({ status: desktopStatus });
    await renderDialog();
    expect(sync.openPairing).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("192.168.1.12:51234");

    await act(async () => {
      useSync.setState({ pairingPrompt: { code: "482917", deviceName: "My Phone", platform: "android" } });
    });

    expect(document.body.textContent).toContain("482 917");
    expect(document.body.textContent).toContain("Code 4, 8, 2, 9, 1, 7");
    expect(document.body.textContent).toContain("Is the same code on My Phone?");

    const noButton = buttonByText("No")!;
    expect(document.activeElement).toBe(noButton);

    await act(async () => {
      buttonByText("Yes, it matches")!.click();
    });
    expect(sync.answerPairing).toHaveBeenCalledWith(true);
    expect(document.body.textContent).toContain("Waiting for My Phone");

    await act(async () => {
      buttonByText("Cancel")!.click();
    });
    expect(sync.cancelPairing).toHaveBeenCalled();
  });

  it("answers false when the user chooses No", async () => {
    useSync.setState({ status: desktopStatus });
    await renderDialog();
    await act(async () => {
      useSync.setState({ pairingPrompt: { code: "111222", deviceName: "Other PC", platform: "windows" } });
    });

    await act(async () => {
      buttonByText("No")!.click();
    });
    expect(sync.answerPairing).toHaveBeenCalledWith(false);
    expect(useSync.getState().pairingPrompt).toBeNull();
  });

  it("shows only one error message when pairWith rejects and sync-pairing-ended also arrives", async () => {
    let rejectPair!: (err: Error) => void;
    vi.spyOn(sync, "pairWith").mockImplementationOnce(
      () =>
        new Promise<SyncPeer>((_, reject) => {
          rejectPair = reject;
        }),
    );
    vi.spyOn(sync, "findDevices").mockResolvedValueOnce([{ name: "Desk PC", address: "192.168.1.12:51234" }]);
    useSync.setState({ status: phoneStatus });

    await renderDialog();
    await openList();
    const deviceBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Desk PC"))!;
    await act(async () => {
      deviceBtn.click();
    });

    await act(async () => {
      useSync.setState({
        pairingEnded: { id: 1, paired: false, message: "The other device rejected the connection." },
      });
    });
    await act(async () => {
      rejectPair(new Error("Connection closed"));
    });

    const alerts = document.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toBe("The other device rejected the connection.");
  });

  it("opens the combine window even though the first sync finishes after pairing", async () => {
    vi.useFakeTimers();
    const peer: SyncPeer = {
      deviceId: "p1",
      name: "My Phone",
      platform: "android",
      lastSyncAt: null,
      state: "idle",
      message: null,
      removals: 0,
    };
    useSync.setState({ status: desktopStatus });
    vi.mocked(sync.status).mockResolvedValue({ ...desktopStatus, peers: [peer] });
    const preview = vi.spyOn(sync, "preview").mockResolvedValue({
      booksAdded: [],
      addedCount: 0,
      booksMatched: 0,
      booksRemoved: [],
      removedCount: 0,
      tagsMerged: [],
      tagsMergedCount: 0,
    });
    await renderDialog();
    await act(async () => useSync.setState({ pairingEnded: { id: 1, paired: true, deviceId: "p1", message: null } }));
    expect(useSync.getState().preview).toMatchObject({ deviceId: "p1", kind: "firstMerge", loading: true });
    expect(preview).not.toHaveBeenCalled();

    vi.mocked(sync.status).mockResolvedValue({ ...desktopStatus, peers: [{ ...peer, state: "firstMerge" }] });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(useSync.getState().preview).toMatchObject({ loading: false, error: null });
    expect(preview).toHaveBeenCalledWith("p1");
  });

  it("says so when the first sync never comes", async () => {
    vi.useFakeTimers();
    const peer: SyncPeer = {
      deviceId: "p1",
      name: "Desk PC",
      platform: "windows",
      lastSyncAt: null,
      state: "offline",
      message: null,
      removals: 0,
    };
    useSync.setState({ status: { ...phoneStatus, peers: [peer] } });
    vi.mocked(sync.status).mockResolvedValue({ ...phoneStatus, peers: [peer] });
    void useSync.getState().openPreview("p1", "firstMerge");
    await vi.advanceTimersByTimeAsync(21_000);
    expect(useSync.getState().preview).toMatchObject({ loading: false, error: expect.stringContaining("Could not reach Desk PC.") });
  });

  it("shows a code, renews it before it expires and gives up after a while", async () => {
    vi.useFakeTimers();
    useSync.setState({ status: { ...desktopStatus, pairingOpen: true } });
    await renderDialog();
    expect(document.querySelector('svg[role="img"] path')?.getAttribute("d")).toBe("M0 0h7v1h-7z");
    for (let opened = 2; opened <= 6; opened++) {
      await advance(120_000);
      expect(sync.openPairing).toHaveBeenCalledTimes(opened);
    }
    await advance(120_000);
    expect(sync.openPairing).toHaveBeenCalledTimes(6);
    expect(sync.cancelPairing).toHaveBeenCalled();
    expect(document.querySelector('svg[role="img"]')).toBeNull();
    await act(async () => buttonByText("Show a new code")!.click());
    expect(sync.openPairing).toHaveBeenCalledTimes(7);
  });

  it("stops instead of renewing when the window closes early, but not when a phone connected", async () => {
    vi.useFakeTimers();
    useSync.setState({ status: { ...desktopStatus, pairingOpen: true } });
    await renderDialog();
    const phone = { deviceId: "phone-1", name: "My Phone" } as SyncPeer;
    await act(async () => useSync.setState({ status: { ...desktopStatus, peers: [phone] } }));
    await advance(5_000);
    expect(document.body.textContent).not.toContain("Pairing stopped");

    await act(async () => useSync.setState({ status: { ...desktopStatus, pairingOpen: true } }));
    await act(async () => useSync.setState({ status: desktopStatus }));
    await advance(5_000);
    expect(document.body.textContent).toContain("Pairing stopped");
    expect(sync.openPairing).toHaveBeenCalledOnce();
  });

  it("keeps the code on screen when a phone fails, and stops when the digits did not match", async () => {
    useSync.setState({ status: { ...desktopStatus, pairingOpen: true } });
    await renderDialog();
    await act(async () => useSync.setState({ pairingEnded: { id: 1, paired: false, message: "x" } }));
    expect(document.body.textContent).toContain("A phone could not connect. Scan the code again.");
    expect(document.querySelector('svg[role="img"]')).not.toBeNull();

    await act(async () => useSync.setState({ pairingPrompt: { code: "111222", deviceName: "My Phone", platform: "android" } }));
    await act(async () => buttonByText("No")!.click());
    expect(document.body.textContent).toContain("You chose No, so nothing was connected.");
    expect(sync.cancelPairing).toHaveBeenCalled();
  });

  it("closes the window when the dialog closes", async () => {
    useSync.setState({ status: desktopStatus });
    await renderDialog();
    expect(sync.cancelPairing).not.toHaveBeenCalled();
    await renderDialog(false);
    expect(sync.cancelPairing).toHaveBeenCalledOnce();
  });

  it("offers to unblock the firewall only when Windows blocks BookShelf", async () => {
    vi.mocked(sync.firewallBlocked).mockResolvedValue(true);
    const allow = vi.spyOn(sync, "allowFirewall").mockRejectedValueOnce(new Error("Still blocked.")).mockResolvedValue(undefined);
    useSync.setState({ status: desktopStatus });
    await renderDialog();
    await act(async () => buttonByText("Fix it")!.click());
    expect(document.body.textContent).toContain("Still blocked.");
    await act(async () => buttonByText("Fix it")!.click());
    expect(allow).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("Windows is blocking BookShelf");
  });

  it("pairs from a scanned code, closes and opens the first sync", async () => {
    const computer = { deviceId: "desk-1", name: "Desk PC", state: "firstMerge" } as SyncPeer;
    vi.spyOn(sync, "pairWithCode").mockResolvedValue({ peer: computer, problem: null, computer: "Desk PC" });
    vi.spyOn(sync, "preview").mockReturnValue(new Promise(() => {}));
    vi.mocked(sync.status).mockResolvedValue({ ...phoneStatus, peers: [computer] });
    useSync.setState({ status: phoneStatus });
    const onOpenChange = await renderDialog();
    expect(sync.findDevices).not.toHaveBeenCalled();
    await act(async () => scanner.onCode("bookshelf://pair?x"));
    expect(sync.pairWithCode).toHaveBeenCalledWith("bookshelf://pair?x");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(useSync.getState().preview?.deviceId).toBe("desk-1");
  });

  it("says what went wrong with a scanned code once, then scans again", async () => {
    vi.spyOn(sync, "pairWithCode").mockResolvedValue({ peer: null, problem: "differentNetwork", computer: "Desk PC" });
    useSync.setState({ status: phoneStatus });
    await renderDialog();
    await act(async () => {
      scanner.onCode("bookshelf://pair?x");
      useSync.setState({ pairingEnded: { id: 1, paired: false, message: "Generic" } });
    });
    const alerts = document.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain("Could not reach Desk PC. The two devices look like they are on different networks.");
    expect(scanner.mounted).toBe(0);
    await act(async () => buttonByText("Scan again")!.click());
    expect(scanner.mounted).toBe(1);
  });

  it("formats the primary address once and lists the alternatives", async () => {
    useSync.setState({ status: { ...desktopStatus, port: 47656, addresses: ["192.168.1.3", "10.0.0.5", "10.1.0.6"] } });
    await renderDialog();
    expect(document.querySelector('details bdi[dir="ltr"]')?.textContent).toBe("192.168.1.3:47656");
    expect(document.body.textContent).toContain("If that does not connect, try 10.0.0.5:47656, 10.1.0.6:47656.");
  });

  const desk = { name: "Late computer", address: "192.168.1.3:47656" };
  it("waits for each search, keeps the empty status and finds a late computer until closed", async () => {
    vi.useFakeTimers();
    useSync.setState({ status: phoneStatus });
    let finish!: (devices: (typeof desk)[]) => void;
    vi.mocked(sync.findDevices)
      .mockResolvedValueOnce([])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    await renderDialog();
    await openList();
    const empty = document.querySelector('[role="status"]');
    expect(empty?.textContent).toContain("No computers found yet");
    await advance(1499);
    expect(sync.findDevices).toHaveBeenCalledOnce();
    await advance(8000);
    expect(sync.findDevices).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="status"]')).toBe(empty);
    await act(async () => finish([desk]));
    expect(document.body.textContent).toContain(desk.name);
    await renderDialog(false);
    await advance(5000);
    expect(sync.findDevices).toHaveBeenCalledTimes(2);
  });

  it("keeps a found device through one missed search and drops it after two", async () => {
    vi.useFakeTimers();
    useSync.setState({ status: phoneStatus });
    vi.mocked(sync.findDevices).mockResolvedValueOnce([desk]).mockResolvedValue([]);
    await renderDialog();
    await openList();
    expect(document.body.textContent).toContain(desk.name);
    await advance(1500);
    expect(sync.findDevices).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain(desk.name);
    await advance(1500);
    expect(sync.findDevices).toHaveBeenCalledTimes(3);
    expect(document.body.textContent).not.toContain(desk.name);
  });

  it("pauses while connecting and preserves the connection error through repeats and a browse failure", async () => {
    vi.useFakeTimers();
    useSync.setState({ status: phoneStatus });
    vi.mocked(sync.findDevices).mockResolvedValue([desk]);
    let reject!: (error: Error) => void;
    vi.spyOn(sync, "pairWith").mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    await renderDialog();
    await openList();
    await act(async () => document.querySelector<HTMLButtonElement>("li button")!.click());
    await advance(5000);
    expect(sync.findDevices).toHaveBeenCalledOnce();
    await act(async () => reject(new Error("Could not connect")));
    await advance(1500);
    expect(sync.findDevices).toHaveBeenCalledTimes(3);
    vi.mocked(sync.findDevices).mockRejectedValueOnce(new Error("Browse failed"));
    await advance(10000);
    expect(sync.findDevices).toHaveBeenCalledTimes(4);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Could not connect");
    expect(document.body.textContent).toContain(desk.name);
    await act(async () => buttonByText("Search again")!.click());
    expect(sync.findDevices).toHaveBeenCalledTimes(5);
  });

  it("ignores a stale browse after changing modes and waits for it before starting another", async () => {
    vi.useFakeTimers();
    useSync.setState({ status: desktopStatus });
    let finish!: (devices: (typeof desk)[]) => void;
    vi.mocked(sync.findDevices).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderDialog();
    await act(async () => buttonByText("Connect to another computer")!.click());
    await act(async () => buttonByText("Show a code for my phone instead")!.click());
    await act(async () => buttonByText("Connect to another computer")!.click());
    expect(sync.findDevices).toHaveBeenCalledOnce();
    await act(async () => finish([desk]));
    expect(sync.findDevices).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain(desk.name);
  });
});
