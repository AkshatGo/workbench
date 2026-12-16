# Cleanup

Cleanup finds junk in JavaScript, TypeScript and Python projects: unused files, exports, code and packages, missing packages, copy-pasted blocks, debug prints, commented-out code, unfinished stubs, unused env vars, and **AI leftovers** (files an agent created that nothing uses, `utils_old.py`-style abandoned attempts).

Each finding says why Workbench thinks so and what could make it wrong. Safe fixes are pre-selected; code you marked as yours never is. **Keep** tells Workbench a finding is not junk, for good.

**Clean on a branch** applies the chosen fixes on a separate branch, runs your own tests and build there, and merges only if they pass, as one step you can undo. A check that already failed before the cleanup is reported but does not block it.
