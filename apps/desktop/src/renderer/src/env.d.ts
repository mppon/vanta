import type { VantaBridge } from '../../shared/ipc'

declare global {
  interface Window {
    vanta: VantaBridge
  }
}

export {}
