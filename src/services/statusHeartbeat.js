const config = require('../config');
const logger = require('../utils/logger');

/**
 * Tells status.zerolimit.agency that the bot is online.
 * - every STATUS_HEARTBEAT_INTERVAL_MS (default 2 min) while the Discord connection is up;
 * - "stopping" on a clean shutdown (Ctrl+C, SIGTERM): the status page shows "En pause", not an outage;
 * - a crash or a cut-off PC simply stops the beats: after 10 min the page shows an outage.
 * Disabled (warning only) when STATUS_HEARTBEAT_SECRET is missing. The secret is never logged.
 */
const send = async (state) => {
  const response = await fetch(config.statusHeartbeatUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.statusHeartbeatSecret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(state ? { state } : {}),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
};

let timer = null;
let signalsHooked = false;
let lastFailureLogged = 0;

const beat = async (client) => {
  // ws.status 0 = READY in discord.js 14.
  if (client.ws.status !== 0) {
    return;
  }

  try {
    await send();
  } catch (error) {
    // At most one log line per 10 min when the site is unreachable.
    if (Date.now() - lastFailureLogged > 600000) {
      lastFailureLogged = Date.now();
      logger.warn('Status heartbeat failed', { error: error.message });
    }
  }
};

const stopStatusHeartbeat = async () => {
  if (!timer) {
    return;
  }

  clearInterval(timer);
  timer = null;
  await send('stopping').catch(() => {});
};

const startStatusHeartbeat = (client) => {
  if (!config.statusHeartbeatSecret) {
    logger.warn('Status heartbeat disabled: STATUS_HEARTBEAT_SECRET is empty (status page shows the bot as paused).');
    return false;
  }

  if (timer) {
    return true;
  }

  beat(client);
  timer = setInterval(() => beat(client), config.statusHeartbeatIntervalMs);
  timer.unref?.();

  if (!signalsHooked) {
    signalsHooked = true;
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => {
        stopStatusHeartbeat().finally(() => process.exit(0));
      });
    }
  }

  logger.info('Status heartbeat started', { everyMs: config.statusHeartbeatIntervalMs });
  return true;
};

module.exports = { startStatusHeartbeat, stopStatusHeartbeat };
