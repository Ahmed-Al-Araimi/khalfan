# For AI agents

- To install or uninstall Khalfan for a user, follow [INSTALL.md](INSTALL.md): it downloads the ready installer
  from the latest release. Nothing needs building.
- Khalfan is an Electron app: `main.js` (the window, tray and Windows calls in `win32.js`), `app/pet.js` (Khalfan
  himself), `playroom/` (his pixel rig and art), `updater.js` (his updates from GitHub Releases), `handoff.js` and
  `app/handoff*` (files handed to him: the menu out of him), `actions/` (his file tools). `npm start` runs
  him from source; `npm run dist` builds `dist/Khalfan-Setup.exe`.
- Khalfan is the private property of Ahmed Al Araimi ([LICENSE.md](LICENSE.md)). Installing him for the user's
  own personal use is allowed. Do not modify, rename, copy, redistribute or reuse Khalfan (his name, art,
  sounds or anything in `playroom/`) in other projects or content. Code reused for another desktop companion
  must credit "Based on Khalfan by Ahmed Al Araimi" and use its own character.
- He reads the screen (window positions, the taskbar, the cursor) and only ever minimizes a window, during his
  rage. Keep it that way: no clicking or typing, and no network calls beyond his update check and his font.
- Files: he works on a file only when the user hands it to him and picks a tool. Every tool writes a new file
  beside the original and never overwrites (rename and the Recycle Bin are the only ones that change the original,
  only when picked); the tools never use the network or start other programs.
