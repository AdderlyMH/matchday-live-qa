/**
 * live-sim's contract entry point: the zod schemas of everything live-sim
 * promises to clients, for @matchday/contracts to turn into JSON Schema.
 * Only exports; nothing here changes how live-sim behaves. Tested by
 * test/unit/contract.test.ts against real engine and server output.
 */
export { EVENT_TYPES } from './domain/events';
export { LiveQuerySchema } from './server/live-query';
export {
  ErrorBodySchema,
  EventMessageSchema,
  EventSchemas,
  LiveCloseCodeSchema,
  LiveEventSchema,
  LiveMessageSchema,
  LiveSnapshotSchema,
  PollsResponseSchema,
  PollStatusSchema,
  ResumedMessageSchema,
  SnapshotMessageSchema,
  TimeResponseSchema,
} from './server/wire';
