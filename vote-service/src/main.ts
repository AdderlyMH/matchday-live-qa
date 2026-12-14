import { readConfig } from './config';
import { createVoteService } from './create';

async function main(): Promise<void> {
  const config = readConfig(process.env);
  const { app, link } = await createVoteService(config, { logger: { level: 'info' } });

  if (!config.control && process.env.VOTE_CONTROL) {
    app.log.warn('VOTE_CONTROL is set but not to 1: the control API is off');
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
  link.start();
  app.log.info(
    { liveSimUrl: config.liveSimUrl, store: config.store, control: config.control },
    'vote-service ready',
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
