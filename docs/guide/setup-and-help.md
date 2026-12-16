# Toolchain, updates and help

**Toolchain check** (`wb doctor` in a terminal): git and long paths on Windows, your name on commits, the Node version the project asks for, its package manager, installed packages, uv and the Python env, and folder problems on Windows (OneDrive, spaces, non-ASCII, long paths). Each problem has a fix that runs through a card (winget or Homebrew, never sudo). After installing a tool, restart Workbench so it sees the new PATH.

**Updates** (Settings): *Ask me* checks and waits for your click to download and restart; *Automatic* downloads and installs when you quit; *Off* never checks. A running step is never cut off.

**Crash reports** (Settings): off by default. Crashes are saved on your computer with secrets, paths, names and URL credentials removed. Read any report exactly as it would be sent; turn sending on only if you want to.

**Help** (Settings): **Copy diagnostics** puts your version, system, toolchain and agent status on the clipboard (no paths, names or keys); **Report a problem** opens the issue page.
