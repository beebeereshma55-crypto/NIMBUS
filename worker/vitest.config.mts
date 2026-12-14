import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          ADMIN_AUTH_SECRET: 'test-only-local-admin-hmac-secret-32b',
          ADMIN_BOOTSTRAP_PASSWORD: 'TestAdminPassword!2026',
          ALLOWED_ORIGINS:
            'http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173',
        },
      },
    }),
  ],
  test: {
    include: ['test-do/**/*.do.test.ts'],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
