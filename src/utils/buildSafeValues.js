

const safeCount = (value, fallback = 0) => {
  if (Number.isFinite(value)) {
    return value;
  }

  return fallback;
};

const safeNumberLabel = (value, fallback = 'N/A') => {
  if (Number.isFinite(value)) {
    return String(value);
  }

  return fallback;
};

const safeString = (value, fallback = 'N/A') => {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  return fallback;
};

const safeFieldValue = (value, fallback = 'N/A') => {
  if (Array.isArray(value)) {
    const normalized = value
      .map((item) => safeString(item, ''))
      .filter(Boolean)
      .join('\n')
      .trim();

    return normalized || fallback;
  }

  return safeString(value, fallback);
};

module.exports = {
  safeCount,
  safeNumberLabel,
  safeString,
  safeFieldValue,
};
