import { contextBridge, ipcRenderer } from "electron";
import { CHANNELS, EVENT_CHANNEL, type UiEvent, type WorkbenchApi } from "../shared/api.ts";

// Expose only named calls. The page never gets ipcRenderer itself.
const api: Record<string, unknown> = {};
for (const ch of CHANNELS) api[ch] = (...args: unknown[]) => ipcRenderer.invoke(`wb:${ch}`, ...args);
api.onEvent = (cb: (e: UiEvent) => void) => {
  const listener = (_: unknown, e: UiEvent) => cb(e);
  ipcRenderer.on(EVENT_CHANNEL, listener);
  return () => ipcRenderer.off(EVENT_CHANNEL, listener);
};

contextBridge.exposeInMainWorld("wb", api as unknown as WorkbenchApi);
