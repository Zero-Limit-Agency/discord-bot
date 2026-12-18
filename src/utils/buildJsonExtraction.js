

const tryParseJsonObject = (content) => {
  try {
    const parsed = JSON.parse(content);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    return parsed;
  } catch (error) {
    return null;
  }
};

const extractFirstJsonObjectSlice = (content) => {
  const startIndex = content.indexOf('{');

  if (startIndex === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let isEscaped = false;

  for (let index = startIndex; index < content.length; index += 1) {
    const character = content[index];

    if (inString) {
      if (isEscaped) {
        isEscaped = false;
      } else if (character === '\\') {
        isEscaped = true;
      } else if (character === '"') {
        inString = false;
      }

      continue;
    }

    if (character === '"') {
      inString = true;
      continue;
    }

    if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      depth -= 1;

      if (depth === 0) {
        return content.slice(startIndex, index + 1);
      }
    }
  }

  return null;
};

const extractStrictJsonObject = (content) => {
  const trimmed = String(content || '').trim();

  if (!trimmed) {
    return {
      ok: false,
      code: 'EMPTY_RESPONSE',
      message: 'LM Studio returned an empty response.',
    };
  }

  const directJson = tryParseJsonObject(trimmed);

  if (directJson) {
    return {
      ok: true,
      json: directJson,
      raw: trimmed,
      extractionMode: 'direct',
    };
  }

  const fencedMatch = trimmed.match(/```json\s*([\s\S]*?)\s*```/i) || trimmed.match(/```\s*([\s\S]*?)\s*```/i);

  if (fencedMatch) {
    const fencedContent = fencedMatch[1].trim();
    const fencedJson = tryParseJsonObject(fencedContent);

    if (fencedJson) {
      return {
        ok: true,
        json: fencedJson,
        raw: fencedContent,
        extractionMode: 'fenced',
      };
    }
  }

  const objectSlice = extractFirstJsonObjectSlice(trimmed);

  if (objectSlice) {
    const parsedSlice = tryParseJsonObject(objectSlice);
    const remainder = trimmed.replace(objectSlice, '').trim();

    if (parsedSlice && !remainder.includes('{')) {
      return {
        ok: true,
        json: parsedSlice,
        raw: objectSlice,
        extractionMode: 'slice',
      };
    }
  }

  return {
    ok: false,
    code: 'INVALID_JSON',
    message: 'LM Studio returned invalid or ambiguous JSON.',
  };
};

module.exports = {
  tryParseJsonObject,
  extractFirstJsonObjectSlice,
  extractStrictJsonObject,
};
