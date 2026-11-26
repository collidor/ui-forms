import { defineConfig, devices } from '@playwright/test'

const PORT = 4173

// Chrome (the system one) always runs. `E2E_BROWSERS=all` adds Firefox and WebKit, or list them:
// `E2E_BROWSERS=chrome,firefox`. CI sets `all`; locally they need `playwright install firefox webkit`.
// `E2E_FIREFOX_PATH` / `E2E_WEBKIT_PATH` point at an already installed build instead.
const wanted = (process.env.E2E_BROWSERS ?? 'chrome').split(',').map((name) => name.trim())
const runs = (name: string) => wanted.includes('all') || wanted.includes(name)
const executable = (path: string | undefined) => (path ? { launchOptions: { executablePath: path } } : {})

const projects = [
  // the system Google Chrome: no browser download needed
  { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
  { name: 'firefox', use: { ...devices['Desktop Firefox'], ...executable(process.env.E2E_FIREFOX_PATH) } },
  { name: 'webkit', use: { ...devices['Desktop Safari'], ...executable(process.env.E2E_WEBKIT_PATH) } },
].filter((project) => runs(project.name))

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // one retry absorbs rare CPU-contention flakes (a cold dev server, many parallel dialogs)
  retries: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  projects,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `./node_modules/.bin/vite --config e2e/vite.config.ts --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
