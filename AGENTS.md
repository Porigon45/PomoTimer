# PomoTimer desktop

TypeScript / React / Electron. This is an independent port of the user-provided Muse source; no Muse SDK is required. Keep application data local and never commit user records, credentials, or generated binaries.
- npm ci
- npm run typecheck
- npm test
- npm run build
- npm run dist:win (on Windows)
The renderer must not have direct Node access. Expose only typed IPC, validate inputs in the store, and keep the HTTP API authenticated and loopback-only by default.
