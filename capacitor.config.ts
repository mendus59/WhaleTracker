/// <reference types="@capacitor/background-runner" />
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mendus59.whaletracker',
  appName: 'WhaleTracker',
  webDir: 'dist',
  android: {
    // Firebase Auth and Firestore need an https origin; Capacitor serves https://localhost.
    allowMixedContent: false,
  },
  plugins: {
    FirebaseAuthentication: {
      // Native Google sign-in only hands back an ID token; the Firebase JS SDK
      // does the actual sign-in, so web and Android share one auth state.
      skipNativeAuth: true,
      providers: ['google.com'],
    },
    // Drive-time whale alerts while the app is closed (src/runner/driveAlerts.ts).
    // Android runs it about every 15 minutes at best; the OS decides exactly when.
    BackgroundRunner: {
      label: 'com.mendus59.whaletracker.drivealerts',
      src: 'runners/drive-alerts.js',
      event: 'checkDriveAlerts',
      repeat: true,
      interval: 15,
      autoStart: true,
    },
  },
};

export default config;
