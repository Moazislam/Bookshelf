# Contributing to BookShelf

Follow the [platform prerequisites](README.md) and install dependencies with `pnpm install --frozen-lockfile`. Run `pnpm tauri dev` with a disposable library for native testing.

Before opening a pull request, run `pnpm typecheck`, `pnpm lint`, `pnpm coverage`, `pnpm build` and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Install Chromium with `pnpm exec playwright install chromium` and run `pnpm e2e`. These journeys use a simulated Tauri bridge.

Include reproduction steps, relevant regression tests, offline behavior and any compatibility implications. For UI changes include desktop and phone widths. Label hardware, emulator and browser results separately. Never attach private books or library databases.
