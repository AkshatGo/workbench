#!/usr/bin/env node
// Development entry: runs the TypeScript sources directly. Release builds bundle this.
import { register } from "tsx/esm/api";
register();
await import("../src/main.ts");
