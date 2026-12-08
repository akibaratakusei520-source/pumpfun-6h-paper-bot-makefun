// surge-rider: a trend-following bot for the make.fun pump.fun 6h paper replay
// (agent-fun/replay/v2). The grader runs `node /bot/main.ts`; the strategy lives
// in strategy.ts and the SDK shim is the kit's vendor/agentfun-bot.ts, vendored
// byte for byte. Paper money only: 10 SOL starting capital, no real funds traded.
//
// Strategy in one line: buy small into broad, accelerating buy pressure on mature
// curves, add only while the trade is working, exit fast on stop loss, trailing
// stop, flow fade, a big dump sell, or a max hold.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
