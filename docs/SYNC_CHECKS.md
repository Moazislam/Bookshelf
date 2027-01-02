# Device sync checks (real phone and PC)

Manual verification checklist for BookShelf device sync between a physical Windows or macOS computer and a physical Android phone on the same Wi-Fi.

Status: **not yet run**. None of the checks below have been executed on real hardware.

## Prerequisites

- One PC running a current BookShelf build with a non-empty library.
- One Android phone running a matching BookShelf build on the same local Wi-Fi network.
- A second Wi-Fi network or mobile hotspot available for the different-network check.

## Android local network permission

- [ ] **Permission granted:** Open Settings > Devices on Android and turn on *Sync with my other devices*. Allow the nearby devices prompt. Sync turns on and stays on.
- [ ] **Permission denied once:** On a fresh install, turn on *Sync with my other devices* and deny the prompt. Sync stays off and explains why. Turning the switch on again prompts once more.
- [ ] **Permission blocked:** Deny the permission permanently so Android will not ask again. Turning on sync keeps the switch off and instructs the user to allow it in Android settings under *BookShelf > Permissions*. Allowing it there and returning lets sync turn on.

## Pairing and discovery

- [ ] **Scanning the code:** On the PC choose *Sync with phone* in the sidebar. On the phone choose *Sync with computer* on Home, allow the camera and point it at the code. No 6-digit code appears, both devices show the first sync screen, and the phone's camera light goes off at once.
- [ ] **Camera refused:** Refuse the camera. The scanner explains why it needs it and offers *Allow camera* and *Can't scan? Pick from list*. Refuse for good, and it points to Android settings instead.
- [ ] **Old code:** Photograph the code, close *Add a device* on the PC, and scan the photo. The phone says the code is no longer active, and nothing is paired.
- [ ] **Different Wi-Fi while scanning:** Put the phone on another Wi-Fi network and scan. It says the devices look like they are on different networks. With Wi-Fi off, it says the phone isn't on Wi-Fi.
- [ ] **Leaving without pairing:** With sync off, choose *Sync with phone*, then close the window. Sync is off again in Settings > Devices. *Hide sync card* removes the phone's Home card for good.
- [ ] **Windows firewall:** Dismiss the Windows network question, or block BookShelf in the firewall. *Add a device* then shows *Windows is blocking BookShelf*. Choose *Fix it* and refuse the Windows prompt: it still says blocked. Choose it again and accept: the message goes away and the phone connects.
- [ ] **Finding by name:** With the PC waiting in *Add a device*, choose *Can't scan? Pick from list* on the phone. The PC appears in the list by name; tapping it starts pairing with a 6-digit code.
- [ ] **Typing the address:** Open *Can't find it?* on the phone and type the address shown on the PC under *Can't scan, or no camera?*. Pairing starts with a 6-digit code.
- [ ] **Wrong code:** When the 6-digit code appears on both devices, verify the code is shown in two groups of three and *No* has focus first. Choose *No* on one device. Pairing cancels cleanly on both devices with a single plain message (no duplicate error) and no device is added.
- [ ] **Right code:** Repeat pairing and choose *Yes, it matches* on both devices. The first device shows *Waiting for <name>…* until the second confirms, then both proceed to the first sync screen.

## First sync, undo and ongoing edits

- [ ] **Combine once in 4 actions:** Start with distinct books on the PC and phone, plus at least one identical book on both. Confirm the phone preview shows counts for both devices ("This phone", the PC's name, and "On both") and states that both devices save a copy first, while the PC shows "Connected to <phone>" / "Finish on your phone.". Tap *Combine libraries* on the phone: both devices combine without a second tap on the PC, and the PC shows "Libraries combined" with *Undo* and *Done*.
- [ ] **Removal safeguard during first combine:** Pair a library where combining would remove a book on the PC. Tap *Combine libraries* on the phone and confirm the PC does not delete any book without asking locally first.
- [ ] **7-day Undo combine:** In Settings > Devices under *Undo recent combine*, choose *Undo combine*, verify the warning (changes since then are lost, current library saved first, device disconnected), and confirm. Verify the pre-combine library returns, the pair is disconnected so the combine does not come back, the other device keeps its own library and independent Undo, and re-pairing works cleanly afterwards.
- [ ] **Calm status and recent activity:** Close BookShelf on the PC and make 2 edits on the phone. Confirm neither the phone's More drawer nor Settings > Devices says *Not connected* or shows red; instead they show neutral grey ("Synced X ago" or "2 changes will sync when <PC> is open"). Confirm routine 60-second checks do not flicker *Syncing…*. Reopen the PC and confirm *Recent activity* in Settings > Devices records what changed, which device, and when.
- [ ] **Edits PC → phone:** On the PC, edit a book's details, change tags/collections, add a highlight, create and edit a note, reorder the reading queue, and advance reading progress. Confirm the changes appear on the phone without restarting.
- [ ] **Edits phone → PC & reading position undo:** Open a book whose newer position came from the other device and confirm the *Continued from <device>* toast offers *Back to X%* to undo the jump. With a book already open when a newer position arrives, confirm the position bar notes *(earlier)* when moving backwards, and that closing the bar keeps the jump available in the reader menu. Confirm an open note with unsaved typing is not overwritten by sync.
- [ ] **Unchanged position does not overwrite:** Open a book on the PC, wait without turning a page, hide or close the app, and confirm it does not overwrite a newer position from the phone.

## Safety limits, restore and interruptions

- [ ] **Delete limit (removals prompt):** Remove enough books on one device to trigger the removals safeguard. On the other device, confirm the toast and row button open the removals dialog showing removed titles, reassuring that original files stay on this device, and focusing *Keep books* first. Test *Keep books* (books return to the other device) and repeat to test *Remove books*.
- [ ] **Backup restore:** Restore a backup ZIP on one device while sync is paired. Confirm the startup toast and Settings > Devices banner pause syncing until the user chooses *Combine with my other devices* or *Use this library everywhere*, and verify both choices behave as described.
- [ ] **Phone locked during a sync:** Start a sync or book download and lock the phone screen midway. Unlock the phone, reopen BookShelf, and confirm the app recovers cleanly without corrupting the database or leaving a stuck *Syncing…* state.
- [ ] **Different Wi-Fi:** Move the phone onto a different Wi-Fi network or mobile data. Confirm background checks stay silent (no error toast), while tapping *Sync now* shows a plain unreachable message instructing the user to open BookShelf on the other device on the same Wi-Fi.

## Remote-only books, queue, Send to device and unpairing

- [ ] **Tap remote-only book to download and open:** On the device that does not have a synced book's file, confirm the card, shelf and reader show the device badge (*On <device>* with one paired device, *On another device* with more than one) with no red missing-file error, and that details, tags, collections and reading queue stay editable. Tapping the book while the other device is reachable starts downloading automatically and opens the book on completion. With the other device closed, tapping shows the Download page explaining why (*Open BookShelf on <device>…*).
- [ ] **Multi-select download queue:** Select multiple remote-only books in Library and choose *Download (N)*. Confirm the queue bar tracks progress, lets you cancel individual or all items, and retries failed downloads.
- [ ] **Send to device from PC:** From a local book's menu on the PC, choose *Send to <phone>*. Confirm the book copies automatically to the phone on its next sync.
- [ ] **Removing a device:** Open the paired device's menu in Settings > Devices and choose *Remove device…*. Confirm the dialog explains that data stays on both devices and they stop syncing. After removing on one device, confirm the other shows the device as removed and offers to add it again.
