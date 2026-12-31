// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { sync, type SyncPeer, type SyncStatus } from "@/services/sync";
import { resetSyncStore, useSync } from "@/stores/sync";
import { AddDeviceDialog } from "./AddDeviceDialog";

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
  vi.spyOn(sync, "openPairing").mockResolvedValue(undefined);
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

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
}

describe("AddDeviceDialog", () => {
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

  it("shows Pairing stopped with Try again when the pairing window expires in listen mode", async () => {
    useSync.setState({ status: desktopStatus });
    await renderDialog();

    await act(async () => {
      useSync.setState({ status: { ...desktopStatus, pairingOpen: true } });
    });
    expect(document.body.textContent).toContain("Waiting for your other device…");

    await act(async () => {
      useSync.setState({ status: { ...desktopStatus, pairingOpen: false } });
    });
    expect(document.body.textContent).toContain("Pairing stopped");
    expect(document.body.textContent).toContain("No device connected in time.");

    await act(async () => {
      buttonByText("Try again")!.click();
    });
    expect(sync.openPairing).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("Waiting for your other device…");
  });

  it("does not show the timeout message when pairingOpen turns false after choosing No", async () => {
    useSync.setState({ status: desktopStatus });
    await renderDialog();

    await act(async () => {
      useSync.setState({ status: { ...desktopStatus, pairingOpen: true } });
    });
    await act(async () => {
      useSync.setState({ pairingPrompt: { code: "111222", deviceName: "My Phone", platform: "android" } });
    });
    await act(async () => {
      buttonByText("No")!.click();
    });
    await act(async () => {
      useSync.setState({ status: { ...desktopStatus, pairingOpen: false } });
    });

    expect(document.body.textContent).not.toContain("No device connected in time.");
  });

  it("formats the primary address once and lists the alternatives", async () => {
    useSync.setState({ status: { ...desktopStatus, port: 47656, addresses: ["192.168.1.3", "10.0.0.5", "10.1.0.6"] } });
    await renderDialog();
    expect(document.querySelector('bdi[dir="ltr"]')?.textContent).toBe("192.168.1.3:47656");
    expect(document.body.textContent).toContain("If that does not connect, try 10.0.0.5:47656, 10.1.0.6:47656.");
  });

  const desk = { name: "Late computer", address: "192.168.1.3:47656" };
  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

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
    const empty = document.querySelector('[role="status"]');
    expect(empty?.textContent).toContain("No devices found");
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
    await act(async () => buttonByText("Wait for another device instead")!.click());
    await act(async () => buttonByText("Connect to another computer")!.click());
    expect(sync.findDevices).toHaveBeenCalledOnce();
    await act(async () => finish([desk]));
    expect(sync.findDevices).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain(desk.name);
  });
});
