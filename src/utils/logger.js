const formatMeta = (meta = {}) => {
  const entries = Object.entries(meta).filter(([, value]) => value !== undefined && value !== null && value !== '');

  if (!entries.length) {
    return '';
  }

  return ` ${entries.map(([key, value]) => `${key}=${value}`).join(' ')}`;
};

// Told about every line (see ownerAlerts). A listener that fails is ignored.
let listener = null;

const log = (level, message, meta) => {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [${level}] ${message}${formatMeta(meta)}`);

  try {
    listener?.(level, message, meta);
  } catch (error) {
    console.log(`[${timestamp}] [WARN] Log listener failed error=${error.message}`);
  }
};

module.exports = {
  listen: (callback) => { listener = callback; },
  info: (message, meta) => log('INFO', message, meta),
  warn: (message, meta) => log('WARN', message, meta),
  error: (message, meta) => log('ERROR', message, meta),
};