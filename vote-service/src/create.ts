import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import type { VoteConfig } from './config';
import { VoteLedger } from './domain/ledger';
import { VoteEngine } from './engine/vote-engine';
import { LiveSimLink } from './link/live-sim-link';
import type { LinkLogger, SocketFactory } from './link/live-sim-link';
import { HttpPollConfigSource } from './link/poll-config-source';
import { realScheduler } from './link/scheduler';
import type { Scheduler } from './link/scheduler';
import { buildApp } from './server/app';
import { TallyHub } from './server/tally-hub';
import { FileVoteStore } from './store/file-store';
import { MemoryVoteStore } from './store/memory-store';
import type { VoteStore } from './store/store';

export interface VoteServiceDeps {
  /** Reconnect timing; tests pass a fake they step by hand. */
  scheduler?: Scheduler;
  socketFactory?: SocketFactory;
  logger?: FastifyServerOptions['logger'];
}

export interface VoteServiceApp {
  app: FastifyInstance;
  engine: VoteEngine;
  link: LiveSimLink;
  hub: TallyHub;
  /** Problems found while loading stored votes (for example a torn last line). */
  warnings: string[];
}

function createStore(config: VoteConfig): VoteStore {
  if (config.store === 'file') {
    if (!config.dataDir) throw new Error('VOTE_DATA_DIR is required when VOTE_STORE=file');
    return new FileVoteStore(config.dataDir);
  }
  return new MemoryVoteStore();
}

/**
 * Wires vote-service from config. The link to live-sim is created but not
 * started: call `link.start()` once the app is listening.
 */
export async function createVoteService(
  config: VoteConfig,
  deps: VoteServiceDeps = {},
): Promise<VoteServiceApp> {
  const ledger = new VoteLedger(createStore(config));
  const warnings = ledger.load();
  const engine = new VoteEngine(ledger, new HttpPollConfigSource(config.liveSimUrl));
  const hub = new TallyHub(engine);
  engine.attach(hub);

  // The link is built before the app, so it logs through the app's logger once it exists.
  const appLog: { current?: FastifyInstance['log'] } = {};
  const logger: LinkLogger = {
    info: (message) => appLog.current?.info(message),
    warn: (message) => appLog.current?.warn(message),
  };
  const link = new LiveSimLink({
    liveSimUrl: config.liveSimUrl,
    handler: engine,
    scheduler: deps.scheduler ?? realScheduler,
    ...(deps.socketFactory ? { socketFactory: deps.socketFactory } : {}),
    logger,
  });

  const app = await buildApp({
    engine,
    link,
    hub,
    control: config.control,
    logger: deps.logger,
  });
  appLog.current = app.log;
  for (const warning of warnings) app.log.warn(`vote store: ${warning}`);
  app.addHook('preClose', () => {
    link.stop();
    hub.closeAll(1001, 'shutting down');
  });

  return { app, engine, link, hub, warnings };
}
