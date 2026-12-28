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

## Direct receipt printing (1.2.0)

Some receipt printer drivers (Epson TM-T20III on Windows) ignore the page length the app asks for: on
80 x 297 mm paper long receipts are cut off, on 80 x 3276 mm a long blank strip feeds out. With
**Settings › Desktop & Printers › Print receipts directly** turned on, receipts are drawn as a picture at the
printer's resolution (576 dots = 72 mm) and sent to the receipt printer as ESC/POS commands (image, feed,
cut), so every receipt is exactly as long as it is on any driver. Leave the driver's paper size at
80 x 297 mm.

- `receipt-render.cjs` draws the page (offscreen window, zoomed so 72 mm = 576 px, captured in tiles).
- `escpos.cjs` turns the picture into GS v 0 raster bands, feed and partial cut (tested in `test/escpos.test.cjs`). The picture is fitted into 512 dots (64 mm, with 1 mm clear each side) and centred with ESC a 1, because Epson TM printers can be set to a 576- or 512-dot print area and a 576-dot picture loses its right side on 512 (1.2.1). Blank space of 8+ rows is sent as paper feeds (ESC J) and the picture goes in 64-row bands, so the printer feeds gaps at full speed and doesn't stop and start (1.2.2; about 40% less data).
- `rawprint.cjs` sends the bytes: Windows spooler "RAW" via PowerShell + winspool, Mac/Linux `lp -o raw`. On Windows one PowerShell helper is started when the app opens (or the setting is turned on) and kept running, taking one JSON line per job, so receipts don't wait for PowerShell to start (1.2.1); if it stops answering, the one-off way is used.
- The cash drawer pulse (ESC p) is sent with each receipt (the driver's "open drawer" setting is skipped in
  RAW mode); "Open cash drawer" sends the pulse directly too.
- Only on the receipt printer chosen in Settings (never a fallback printer); if direct printing fails, the
  receipt prints the normal way.

## Price tags straight to a Zebra (1.3.0)

Settings › Desktop & Printers › **Print price tags directly (Zebra)**. Tags for the 2.4" × 1.3" Zebra label are drawn at 203 dpi (`tag-render.cjs`) and sent as ZPL (`zpl.cjs`: one compressed `^GFA` graphic per label, `^PW487 ^LL264`, tear-off `^MMT`) through the same raw printing as receipts, so the driver's label size can't cut the right side off and every tag, the last included, feeds out to the tear bar. **Tag position** moves the print left/right in dots (`tagShiftDots`). Anything that fails prints the normal way.
