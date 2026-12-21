const Anthropic = require('@anthropic-ai/sdk');
const config = require('../../config');
const logger = require('../../utils/logger');

/*
 * Claude (Anthropic API) provider. Takes the same chat payload the build
 * pipeline already prepares for LM Studio ({ messages: [{ role, content }] })
 * and returns the same result shape ({ ok, content, durationMs, ... }).
 *
 * Credentials: ANTHROPIC_API_KEY, or a local `ant auth login` profile (the
 * SDK reads both). Nothing is called at startup.
 */

const AnthropicClient = Anthropic.default || Anthropic;

// Models that accept server-side refusal fallbacks ("default" routing).
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

let client = null;
const getClient = () => {
  if (!client) {
    client = new AnthropicClient({
      ...(config.anthropicApiKey ? { apiKey: config.anthropicApiKey } : {}),
      maxRetries: 0,
    });
  }
  return client;
};

/**
 * OpenAI-style messages -> Messages API: system messages become the
 * top-level system prompt, the others keep their order.
 */
const toClaudeRequest = (requestPayload = {}) => {
  const messages = Array.isArray(requestPayload.messages) ? requestPayload.messages : [];
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content || ''))
    .filter(Boolean)
    .join('\n\n');
  const conversation = messages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({ role: message.role, content: String(message.content || '') }));

  return { system, messages: conversation };
};

const extractText = (message) => (message?.content || [])
  .filter((block) => block.type === 'text')
  .map((block) => block.text)
  .join('');

const classifyError = (error) => {
  if (error instanceof AnthropicClient.APIConnectionTimeoutError) return { code: 'TIMEOUT', message: 'Claude a mis trop de temps à répondre.' };
  if (error instanceof AnthropicClient.AuthenticationError) return { code: 'CONFIGURATION_MISSING', message: 'Clé Claude invalide ou absente (ANTHROPIC_API_KEY).' };
  if (error instanceof AnthropicClient.PermissionDeniedError) return { code: 'CONFIGURATION_MISSING', message: 'Ce compte Claude n\'a pas accès à ce modèle.' };
  if (error instanceof AnthropicClient.NotFoundError) return { code: 'MODEL_NOT_CONFIGURED', message: `Modèle Claude inconnu : ${config.claudeModel}.` };
  if (error instanceof AnthropicClient.RateLimitError) return { code: 'RATE_LIMITED', message: 'Limite de requêtes Claude atteinte, réessaie dans un moment.' };
  if (error instanceof AnthropicClient.BadRequestError) return { code: 'HTTP_ERROR', status: 400, message: `Requête refusée par Claude : ${error.message}` };
  if (error instanceof AnthropicClient.APIError && error.status) return { code: 'HTTP_ERROR', status: error.status, message: `Claude a renvoyé une erreur ${error.status}.` };
  if (error instanceof AnthropicClient.APIConnectionError) return { code: 'REQUEST_FAILED', message: 'Impossible de joindre l\'API Claude.' };
  return { code: 'REQUEST_FAILED', message: 'La requête Claude a échoué.' };
};

const generateWithClaude = async (requestPayload, options = {}) => {
  if (process.env.ALLOW_PAID_AI !== 'true' || !config.anthropicApiKey) {
    return { ok: false, code: 'PAID_DISABLED', message: 'Appels payants désactivés.' };
  }
  const startedAt = Date.now();
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : config.claudeTimeoutMs;
  const model = config.claudeModel;
  const { system, messages } = toClaudeRequest(requestPayload);

  if (!messages.length) {
    return { ok: false, code: 'INVALID_REQUEST', durationMs: 0, timeoutMs, message: 'Aucun message à envoyer à Claude.' };
  }

  const useFallbacks = FALLBACK_MODELS.has(model);
  const body = {
    model,
    max_tokens: Math.min(config.claudeMaxTokens, 32000),
    ...(system ? { system } : {}),
    messages,
    output_config: { effort: config.claudeEffort },
    ...(useFallbacks ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {}),
  };

  try {
    // Streaming keeps long template generations clear of HTTP timeouts.
    const stream = useFallbacks
      ? getClient().beta.messages.stream(body, { timeout: timeoutMs })
      : getClient().messages.stream(body, { timeout: timeoutMs });
    const message = await stream.finalMessage();
    const durationMs = Date.now() - startedAt;
    const content = extractText(message);
    const usage = message.usage || {};

    if (message.stop_reason === 'refusal') {
      logger.warn('Claude declined the request', { model: message.model, category: message.stop_details?.category || null, durationMs });
      return { ok: false, code: 'REFUSED', durationMs, timeoutMs, message: 'Claude a refusé cette demande.' };
    }

    if (message.stop_reason === 'max_tokens') {
      logger.warn('Claude response hit max_tokens', { model: message.model, maxTokens: config.claudeMaxTokens, durationMs });
      return { ok: false, code: 'TRUNCATED', durationMs, timeoutMs, message: `Réponse Claude coupée (limite CLAUDE_MAX_TOKENS=${config.claudeMaxTokens}).` };
    }

    if (!content) {
      return { ok: false, code: 'INVALID_RESPONSE', durationMs, timeoutMs, message: 'Claude n\'a renvoyé aucun texte.' };
    }

    logger.info('Claude request completed', {
      model: message.model,
      durationMs,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
    });

    return { ok: true, content, durationMs, timeoutMs, model: message.model };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const classified = classifyError(error);
    logger.warn('Claude request failed', { model, code: classified.code, status: classified.status, durationMs });
    return { ok: false, ...classified, durationMs, timeoutMs };
  }
};

module.exports = {
  generateWithClaude,
  toClaudeRequest,
};
