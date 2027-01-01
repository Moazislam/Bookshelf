# Device sync checks (real phone and PC)

Manual verification checklist for BookShelf device sync between a physical Windows or macOS computer and a physical Android phone on the same Wi-Fi.

Status: **not yet run**. None of the checks below have been executed on real hardware.

## Prerequisites

- One PC running a current BookShelf build with a non-empty library.
- One Android phone running a matching BookShelf build on the same local Wi-Fi network.
- A second Wi-Fi network or mobile hotspot available for the different-network check.

## Android local network permission

- [ ] **Permission granted:** Open Settings > Devices on Android and turn on *Sync with my other devices*. Allow the local network permission prompt. Sync turns on and stays on.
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

## First sync and ongoing edits

- [ ] **First sync with books on both sides:** Start with distinct books on the PC and phone, plus at least one identical book on both. Confirm the preview lists books to be added, books on both devices, and tags to be combined, states that BookShelf saves a copy first and that each device asks for its own library, and changes nothing until *Combine libraries* is chosen on each device.
- [ ] **Edits PC → phone:** On the PC, edit a book's details, change tags/collections, add a highlight, create and edit a note, reorder the reading queue, and advance reading progress. Confirm the changes appear on the phone without restarting.
- [ ] **Edits phone → PC:** Repeat the same edits on the phone (including opening a book whose newer position came from the PC to verify the *Continued from <device>* toast, and having a book already open when a newer position arrives to verify the reader position bar *Go to X%, read on <device>* without jumping by itself). Confirm an open note with unsaved typing is not overwritten by sync.
- [ ] **Unchanged position does not overwrite:** Open a book on the PC, wait without turning a page, hide or close the app, and confirm it does not overwrite a newer position from the phone.

## Safety limits, restore and interruptions

- [ ] **Delete limit (removals prompt):** Remove enough books on one device to trigger the removals safeguard. On the other device, confirm the toast and row button open the removals dialog showing removed titles, reassuring that original files stay on this device, and focusing *Keep books* first. Test *Keep books* (books return to the other device) and repeat to test *Remove books*.
- [ ] **Backup restore:** Restore a backup ZIP on one device while sync is paired. Confirm the startup toast and Settings > Devices banner pause syncing until the user chooses *Combine with my other devices* or *Use this library everywhere*, and verify both choices behave as described.
- [ ] **Phone locked during a sync:** Start a sync or book download and lock the phone screen midway. Unlock the phone, reopen BookShelf, and confirm the app recovers cleanly without corrupting the database or leaving a stuck *Syncing…* state.
- [ ] **Different Wi-Fi:** Move the phone onto a different Wi-Fi network or mobile data. Confirm background checks stay silent (no error toast), while tapping *Sync now* shows a plain unreachable message instructing the user to open BookShelf on the other device on the same Wi-Fi.

## Remote-only books and unpairing

- [ ] **Downloading a remote-only book:** On the device that does not have a synced book's file, confirm the card, shelf and reader show the cloud-download badge (*On <device>* with one paired device, *On another device* with more than one) with no red missing-file error, and that details, tags, collections and reading queue stay editable. Start *Download*, check live percentage progress and *Cancel*, then download to completion and confirm the book opens automatically when started from the reader page.
- [ ] **Removing a device:** Open the paired device's menu in Settings > Devices and choose *Remove device…*. Confirm the dialog explains that data stays on both devices and they stop syncing. After removing on one device, confirm the other shows the device as removed and offers to add it again.
