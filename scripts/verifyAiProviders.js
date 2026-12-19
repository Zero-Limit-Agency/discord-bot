/**
 * Offline checks for the AI provider layer (no network, no key needed).
 *   node scripts/verifyAiProviders.js
 */
const config = require('../src/config');
const aiClient = require('../src/services/ai/aiClient');
const { toClaudeRequest } = require('../src/services/ai/claudeProvider');

const results = [];
const check = async (label, fn) => {
  try {
    await fn();
    results.push({ label, ok: true });
    console.log(`[PASS] ${label}`);
  } catch (error) {
    results.push({ label, ok: false });
    console.log(`[FAIL] ${label}: ${error.message}`);
  }
};
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const withConfig = async (overrides, fn) => {
  const previous = {};
  Object.keys(overrides).forEach((key) => { previous[key] = config[key]; config[key] = overrides[key]; });
  try {
    await fn();
  } finally {
    Object.assign(config, previous);
  }
};

const withProviders = async (stubs, fn) => {
  const previous = {};
  Object.entries(stubs).forEach(([name, generate]) => {
    previous[name] = aiClient.PROVIDERS[name].generate;
    aiClient.PROVIDERS[name].generate = generate;
  });
  try {
    await fn();
  } finally {
    Object.entries(previous).forEach(([name, generate]) => { aiClient.PROVIDERS[name].generate = generate; });
  }
};

const main = async () => {
  await check('chat payloads become a Messages API request (system on top, order kept)', async () => {
    const request = toClaudeRequest({
      model: 'local-model',
      temperature: 0.2,
      messages: [
        { role: 'system', content: 'Tu es architecte Discord.' },
        { role: 'system', content: 'Règles de nommage.' },
        { role: 'user', content: 'Fais un Discord pour une équipe esport.' },
        { role: 'assistant', content: '{"name":"x"}' },
        { role: 'user', content: 'Corrige le JSON.' },
      ],
    });
    assert(request.system === 'Tu es architecte Discord.\n\nRègles de nommage.', request.system);
    assert(request.messages.length === 3 && request.messages[0].role === 'user' && request.messages[2].content === 'Corrige le JSON.', JSON.stringify(request.messages));
    assert(request.temperature === undefined && request.model === undefined, 'local-only fields must not reach Claude');
  });

  await check('provider names are normalized and default to LM Studio', async () => {
    assert(aiClient.normalizeProviderName('Claude') === 'claude' && aiClient.normalizeProviderName('anthropic') === 'claude', 'claude alias');
    assert(aiClient.normalizeProviderName('lm-studio') === 'lmstudio' && aiClient.normalizeProviderName('nope') === null, 'lmstudio alias');
    await withConfig({ aiProvider: 'inconnu' }, async () => {
      assert(aiClient.getActiveProvider() === 'lmstudio', 'unknown provider should fall back to lmstudio');
    });
    assert(config.claudeModel && config.claudeMaxTokens >= 1024, 'claude defaults');
  });

  await check('AI_PROVIDER picks the provider and the fallback only runs on availability errors', async () => {
    const calls = [];
    await withProviders({
      claude: async () => { calls.push('claude'); return { ok: false, code: 'TIMEOUT', message: 'slow' }; },
      lmstudio: async () => { calls.push('lmstudio'); return { ok: true, content: '{}' }; },
    }, async () => {
      await withConfig({ aiProvider: 'claude', aiFallbackProvider: 'lmstudio' }, async () => {
        const result = await aiClient.generateText({ messages: [{ role: 'user', content: 'x' }] });
        assert(result.ok && result.provider === 'lmstudio' && result.fallbackFrom === 'claude', JSON.stringify(result));
      });
      await withConfig({ aiProvider: 'claude', aiFallbackProvider: '' }, async () => {
        const result = await aiClient.generateText({ messages: [{ role: 'user', content: 'x' }] });
        assert(!result.ok && result.provider === 'claude', 'no fallback configured');
      });
    });
    assert(calls.join(',') === 'claude,lmstudio,claude', calls.join(','));

    await withProviders({
      claude: async () => ({ ok: false, code: 'REFUSED', message: 'no' }),
      lmstudio: async () => { throw new Error('fallback must not run after a refusal'); },
    }, async () => {
      await withConfig({ aiProvider: 'claude', aiFallbackProvider: 'lmstudio' }, async () => {
        const result = await aiClient.generateText({ messages: [{ role: 'user', content: 'x' }] });
        assert(result.code === 'REFUSED', JSON.stringify(result));
      });
    });
  });

  await check('/build is available with Claude even when LM Studio is disabled', async () => {
    await withConfig({ aiProvider: 'claude', lmStudioEnabled: false }, async () => assert(aiClient.isAiConfigured(), 'claude should be usable'));
    await withConfig({ aiProvider: 'lmstudio', lmStudioEnabled: false }, async () => assert(!aiClient.isAiConfigured(), 'lmstudio disabled'));
  });

  const passed = results.filter((result) => result.ok).length;
  console.log(`\n${passed}/${results.length} AI provider checks passed.`);
  process.exitCode = passed === results.length ? 0 : 1;
};

main();
