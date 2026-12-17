/** The `x-contract` annotation every generated schema carries (no provider imports here). */
export type Provider = 'live-sim' | 'vote-service';
export type Direction = 'sent' | 'received';
export type Transport = 'ws' | 'http';

export type Variant = 'strict' | 'loose';

/** The compatibility check reads `direction` from it. */
export interface ContractInfo {
  provider: Provider;
  transport: Transport;
  direction: Direction;
  variant: Variant;
}

export const INFO_KEYWORD = 'x-contract';
