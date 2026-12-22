// Starts Jest for the browser accessibility check. Run it with
// `node --experimental-vm-modules` (npm run test:a11y does): Puppeteer 26 is
// ESM-only, and Jest loads ESM in its sandbox only with that flag (the same
// launcher as tv-web/e2e/jest.cjs; a file instead of NODE_OPTIONS keeps the
// npm script the same in PowerShell and bash).
require('jest/bin/jest');
