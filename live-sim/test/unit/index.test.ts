import * as liveSim from '../../src/index';

describe('public entry point (src/index.ts)', () => {
  test('exports what other workspaces need to start a live-sim in-process', () => {
    expect(typeof liveSim.createLiveSim).toBe('function');
    expect(typeof liveSim.readConfig).toBe('function');
    expect(typeof liveSim.DEFAULT_SCENARIOS_DIR).toBe('string');
    expect(liveSim.CLOSE_SCENARIO_RESET).toBe(4001);
  });
});
