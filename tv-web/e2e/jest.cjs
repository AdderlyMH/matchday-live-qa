// Starts Jest for the e2e suite. Run it with `node --experimental-vm-modules`
// (the npm scripts do): Puppeteer 26 is ESM-only, and Jest can load ESM
// inside its module sandbox only with that flag. A launcher file instead of
// NODE_OPTIONS keeps the npm scripts the same in PowerShell and bash.
// `--headed` (npm run e2e:headed) is the same as HEADED=1: show the browser.
const headed = process.argv.indexOf('--headed');
if (headed !== -1) {
  process.argv.splice(headed, 1);
  process.env.HEADED = '1';
}
require('jest/bin/jest');
