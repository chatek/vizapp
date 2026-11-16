/**
 * Ambient surface the VClaw desktop app injects into the guest page. In a plain
 * browser it is absent, which is exactly how the UI knows sharing is off.
 */
interface Window {
  __vizshare?: { port: number; cap: string };
}
