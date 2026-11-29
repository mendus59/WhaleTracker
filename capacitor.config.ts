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
  },
};

export default config;
