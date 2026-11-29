import { defineConfig, devices } from '@playwright/test'

const existing = process.env.ATLAS_E2E_URL
const baseURL = existing || 'http://127.0.0.1:3314'
export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 45000,
  expect: { timeout: 9000 },
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: existing ? undefined : {
    command: 'node scripts/e2e-server.mjs',
    url: baseURL + '/api/health',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'android', use: { ...devices['Pixel 7'] } },
    { name: 'iphone', use: { ...devices['iPhone 13'] } },
    { name: 'ipad', use: { ...devices['iPad (gen 7)'] } },
  ],
})
