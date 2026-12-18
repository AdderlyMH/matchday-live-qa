/**
 * A network switch for a session that has none (the chaos experiments cut the
 * network with Toxiproxy instead): any use rejects with an error that says so.
 */
import type { NetSwitch } from '@matchday/net-switch';

export function noNetSwitch(): NetSwitch {
  const fail = () =>
    Promise.reject(
      new Error(
        'this session has no network switch (tools/net-switch): cut the network another way, for example with a Toxiproxy toxic',
      ),
    );
  return { down: fail, up: fail, state: fail };
}
