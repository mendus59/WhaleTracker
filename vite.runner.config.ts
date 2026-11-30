import { defineConfig } from 'vite';

// The Android background runner script (src/runner/driveAlerts.ts) as one
// self-contained file, next to the web build so `cap sync` ships it.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist/runners',
    emptyOutDir: false,
    target: 'es2020',
    minify: false,
    lib: {
      entry: 'src/runner/driveAlerts.ts',
      formats: ['iife'],
      name: 'WhaleTrackerDriveAlerts',
      fileName: () => 'drive-alerts.js',
    },
  },
});
