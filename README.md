# PerfectPOS Desktop

The Windows and Mac app for PerfectPOS. It opens the live PerfectPOS site
(www.perfectpos.store) in its own window and adds what a browser can't do:
silent printing to a chosen printer per document type, the cash drawer, register
(full-screen lock) mode and starting with the computer.

The POS itself is always the live website, so new PerfectPOS features never
need a new install. This repo only changes when the window, printing or updates
change.

## Download

- Windows: https://github.com/MassMobileApps/perfectpos-desktop/releases/latest/download/PerfectPOS-Setup.exe
- Mac (Apple Silicon and Intel): https://github.com/MassMobileApps/perfectpos-desktop/releases/latest/download/PerfectPOS-Mac.dmg

Install steps for stores: https://www.perfectpos.store/download

## Release a new version

1. Change `version` in `package.json` (for example 1.1.0 → 1.1.1) and commit.
2. GitHub → Actions → **Build and publish installers** → **Run workflow**.
3. About 10 minutes later the new installers are live at the links above.
   Installed apps offer the update within six hours.

## Develop

```
npm install
npm run check      # syntax + unit tests
npm start          # opens www.perfectpos.store
npm run dev        # opens http://localhost:8080 (PerfectPOS running locally)
```

The installers are not code-signed yet, so Windows shows "Windows protected
your PC" (More info → Run anyway) and a Mac asks once in System Settings →
Privacy & Security → Open Anyway. A Windows code-signing certificate (for
example Azure Trusted Signing) and an Apple Developer ID remove those warnings;
add them as repository secrets and set them in `electron-builder.yml`.
