import { defineConfig } from "vitest/config";

export default defineConfig({
  // Vite >= 8 resolves tsconfig `paths` natively. Verified 2026-08-23
  // against vite@8.1.4 with a controlled probe: `@/` imports pass with
  // this option, fail with no mechanism, and also pass with the old
  // vite-tsconfig-paths plugin — which Vite now explicitly flags as
  // redundant. Keep this option; do not reintroduce the plugin.
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Dummy secrets — encryption.ts / webhook-signature.ts read these
    // at module load. Tests never hit a real Meta/Supabase service, so
    // any 32-byte hex / non-empty string will do; keep them lexically
    // identical to the CI build env so behaviour matches.
    env: {
      ENCRYPTION_KEY:
        "0000000000000000000000000000000000000000000000000000000000000000",
      META_APP_SECRET: "test-meta-app-secret",
    },
    clearMocks: true,
    // Verified 2026-08-23 (Windows, Node v24.19.0, vitest@4.1.10):
    // the default `threads` pool runs the entire suite green,
    // including vi.mock interception. An earlier note claimed the
    // pool was broken on Node >= 24 and that vmThreads was required;
    // that no longer holds on current versions. The live RLS suites
    // remain opt-in — they self-skip unless Supabase credentials are
    // present in the environment.
  },
});