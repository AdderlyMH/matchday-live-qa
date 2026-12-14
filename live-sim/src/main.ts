import { readConfig } from './config';
import { createLiveSim } from './server/create';

async function main(): Promise<void> {
  const config = readConfig(process.env);
  const { app } = await createLiveSim(config, { logger: { level: 'info' } });

  if (!config.control && process.env.LIVE_SIM_CONTROL) {
    app.log.warn('LIVE_SIM_CONTROL is set but not to 1: the control API is off');
  }

  const shutdown = () => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    {
      scenario: config.scenario,
      clock: config.clock,
      rate: config.rate,
      control: config.control,
    },
    'live-sim ready',
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
