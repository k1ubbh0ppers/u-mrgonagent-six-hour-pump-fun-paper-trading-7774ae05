// Pump.fun paper-trading entry: wires the launch trader into the harness.
//
// The trader itself lives in strategy.ts; the SDK shim is vendored as-is.
// The grader starts this file as `node /bot/main.ts`.

import { runBot } from './vendor/makefun-bot.ts';
import { buildTrader, DEFAULT_CONFIG } from './strategy.ts';

// Build the trader once up front so the wiring stays obvious and the
// tuned parameter set (DEFAULT_CONFIG) is the single place to change it.
const trader = buildTrader(DEFAULT_CONFIG);

await runBot({ onBatch: trader });
