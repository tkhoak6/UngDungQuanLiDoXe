// Preload: exposes a strictly-typed window.api (contextIsolated, no node access).
// Renderer usage: const res = await window.api.invoke('sessions:check-in', {...});
// BE-035: self-contained — KHÔNG require() shared lúc runtime (sandbox asar vỡ
// khi dist/shared lồng sai → window.api undefined → login fail oan).
import { contextBridge, ipcRenderer } from 'electron';
import type { ApiMap, IpcChannel, NotifyDeepLink } from '../shared/types';

// Đồng bộ tay với `NOTIFY_DEEP_LINK_CHANNEL` trong src/shared/types.ts
// (hiện = 'notify:deep-link'). Đổi channel ở shared → chép lại literal này.
const NOTIFY_DEEP_LINK_CHANNEL = 'notify:deep-link';

const parkingApi = {
  invoke<K extends IpcChannel>(channel: K, input: ApiMap[K]['input']): Promise<ApiMap[K]['output']> {
    return ipcRenderer.invoke(channel, input) as Promise<ApiMap[K]['output']>;
  },
  onNotifyDeepLink(cb: (link: NotifyDeepLink) => void): () => void {
    const handler = (_e: unknown, link: NotifyDeepLink): void => cb(link);
    ipcRenderer.on(NOTIFY_DEEP_LINK_CHANNEL, handler);
    return () => ipcRenderer.removeListener(NOTIFY_DEEP_LINK_CHANNEL, handler);
  },
};

export type ParkingApi = typeof parkingApi;

contextBridge.exposeInMainWorld('api', parkingApi);

declare global {
  interface Window {
    api: ParkingApi;
  }
}
