// Globals provided by @capacitor/background-runner's headless JS context.
// https://github.com/ionic-team/capacitor-background-runner
declare const CapacitorKV: {
  set(key: string, value: string): void;
  get(key: string): { value: string } | string | null | undefined;
  remove(key: string): void;
};
declare const CapacitorNotifications: {
  schedule(options: { id: number; title: string; body: string; autoCancel?: boolean; group?: string }[]): void;
};
declare const CapacitorGeolocation: {
  getCurrentPosition(): { latitude: number; longitude: number; accuracy?: number } | null;
};
