const {
  AutoModerationActionType,
  ChannelFlags,
  ForumLayoutType,
  SortOrderType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  GuildOnboardingMode,
  GuildOnboardingPromptType,
} = require('discord.js');

/*
 * Native Discord features set up at build time. They keep working when the
 * bot is offline or after the server is handed over, so they suit
 * structure-only servers.
 *
 *   "automod": {
 *     "spam": true,                       // Discord's spam filter
 *     "mentionSpam": 6,                   // block + timeout above N mentions (true = 6)
 *     "invites": true,                    // block invite links to other servers
 *     "words": ["*free nitro*"],          // blocked words (* = wildcard)
 *     "presets": ["profanity", "sexual", "slurs"],
 *     "alertChannelId": "logs",           // staff alert channel (template id)
 *     "exemptRoles": ["admin", "modo"],
 *     "exemptChannels": ["partenaires"],  // e.g. allow invites there
 *     "message": "Message bloqué par la modération automatique."
 *   },
 *   "onboarding": {
 *     "defaultChannels": ["bienvenue", "regles", "general"],
 *     "prompts": [
 *       { "title": "Quels jeux ?", "single": false, "required": false,
 *         "options": [{ "title": "FPS", "emoji": "🎯", "description": "…",
 *                       "roles": ["jeu-fps"], "channels": ["chat-fps"] }] }
 *     ]
 *   }
 *
 * Refs are template ids; the runner turns them into Discord IDs.
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const cleanRefs = (value) => (Array.isArray(value) ? value : [])
  .map((entry) => cleanString(entry))
  .filter(Boolean);
const unique = (values) => Array.from(new Set(values));

const INVITE_PATTERNS = [
  '(?:discord(?:app)?\\.com/invite|discord\\.gg|dsc\\.gg)/[a-zA-Z0-9-]+',
];
const DEFAULT_BLOCK_MESSAGE = 'Message bloqué par la modération automatique du serveur.';
const DEFAULT_MENTION_LIMIT = 6;
const MENTION_TIMEOUT_SECONDS = 10 * 60;
const MAX_KEYWORDS = 1000;
const MAX_KEYWORD_LENGTH = 60;
const MAX_PROMPTS = 15;
const MAX_OPTIONS = 25;

const presetTypes = {
  profanity: AutoModerationRuleKeywordPresetType.Profanity,
  sexual: AutoModerationRuleKeywordPresetType.SexualContent,
  sexual_content: AutoModerationRuleKeywordPresetType.SexualContent,
  slurs: AutoModerationRuleKeywordPresetType.Slurs,
};

/**
 * Turns the template "automod" block into rule specs (still using refs).
 * Discord allows one spam, one mention and one preset rule, and up to six
 * keyword rules; this builds at most two keyword rules (words, invites).
 */
const buildAutomodRules = (automod, warnings = []) => {
  if (automod === undefined || automod === null || automod === false) {
    return [];
  }

  if (!isPlainObject(automod)) {
    warnings.push('automod must be an object and was ignored.');
    return [];
  }

  const alertChannelRef = cleanString(automod.alertChannelId) || null;
  const exemptRoleRefs = unique(cleanRefs(automod.exemptRoles)).slice(0, 20);
  const exemptChannelRefs = unique(cleanRefs(automod.exemptChannels)).slice(0, 50);
  const message = cleanString(automod.message, 150) || DEFAULT_BLOCK_MESSAGE;
  const rules = [];

  const blockActions = ({ timeoutSeconds } = {}) => [
    { type: AutoModerationActionType.BlockMessage, customMessage: message },
    ...(alertChannelRef ? [{ type: AutoModerationActionType.SendAlertMessage, channelRef: alertChannelRef }] : []),
    ...(timeoutSeconds ? [{ type: AutoModerationActionType.Timeout, durationSeconds: timeoutSeconds }] : []),
  ];
  const addRule = (key, name, triggerType, triggerMetadata, actions) => rules.push({
    key,
    name,
    triggerType,
    triggerMetadata,
    actions,
    exemptRoleRefs,
    exemptChannelRefs,
  });

  if (automod.spam === true) {
    // The spam filter cannot time members out.
    addRule('spam', 'Anti-spam', AutoModerationRuleTriggerType.Spam, {}, blockActions());
  }

  if (automod.mentionSpam !== undefined && automod.mentionSpam !== false) {
    const requested = automod.mentionSpam === true ? DEFAULT_MENTION_LIMIT : Number(automod.mentionSpam);

    if (Number.isInteger(requested) && requested >= 1 && requested <= 50) {
      addRule('mentions', 'Anti-mentions de masse', AutoModerationRuleTriggerType.MentionSpam, {
        mentionTotalLimit: requested,
        mentionRaidProtectionEnabled: true,
      }, blockActions({ timeoutSeconds: MENTION_TIMEOUT_SECONDS }));
    } else {
      warnings.push('automod.mentionSpam must be true or a number between 1 and 50; it was ignored.');
    }
  }

  if (automod.invites === true) {
    addRule('invites', 'Anti-invitations', AutoModerationRuleTriggerType.Keyword, {
      regexPatterns: INVITE_PATTERNS,
    }, blockActions());
  }

  const words = unique((Array.isArray(automod.words) ? automod.words : [])
    .map((word) => cleanString(word, MAX_KEYWORD_LENGTH).toLowerCase())
    .filter(Boolean));

  if (Array.isArray(automod.words) && automod.words.length > MAX_KEYWORDS) {
    warnings.push(`automod.words was cut to ${MAX_KEYWORDS} entries.`);
  }

  if (words.length) {
    addRule('words', 'Mots interdits', AutoModerationRuleTriggerType.Keyword, {
      keywordFilter: words.slice(0, MAX_KEYWORDS),
    }, blockActions());
  }

  const presets = unique(cleanRefs(automod.presets).map((preset) => {
    const type = presetTypes[preset.toLowerCase().replace(/[\s-]+/g, '_')];

    if (type === undefined) {
      warnings.push(`automod.presets "${preset}" is unknown (profanity, sexual, slurs) and was ignored.`);
    }

    return type;
  }).filter((type) => type !== undefined));

  if (presets.length) {
    addRule('presets', 'Contenus inappropriés', AutoModerationRuleTriggerType.KeywordPreset, { presets }, blockActions());
  }

  return rules;
};

/**
 * Cleans the template "onboarding" block (still using refs).
 */
const buildOnboardingSpec = (onboarding, warnings = []) => {
  if (onboarding === undefined || onboarding === null || onboarding === false) {
    return null;
  }

  if (!isPlainObject(onboarding)) {
    warnings.push('onboarding must be an object and was ignored.');
    return null;
  }

  const prompts = (Array.isArray(onboarding.prompts) ? onboarding.prompts : [])
    .filter(isPlainObject)
    .slice(0, MAX_PROMPTS)
    .map((prompt, promptIndex) => {
      const options = (Array.isArray(prompt.options) ? prompt.options : [])
        .filter(isPlainObject)
        .slice(0, MAX_OPTIONS)
        .map((option, optionIndex) => ({
          title: cleanString(option.title, 50),
          description: cleanString(option.description, 100) || undefined,
          emoji: cleanString(option.emoji, 32) || undefined,
          roleRefs: unique(cleanRefs(option.roles)),
          channelRefs: unique(cleanRefs(option.channels)),
          path: `onboarding.prompts[${promptIndex}].options[${optionIndex}]`,
        }))
        .filter((option) => {
          if (!option.title) {
            warnings.push(`${option.path} has no title and was ignored.`);
            return false;
          }

          if (!option.roleRefs.length && !option.channelRefs.length) {
            warnings.push(`${option.path} gives no role and no channel; Discord refuses that, so it was ignored.`);
            return false;
          }

          return true;
        });

      return {
        title: cleanString(prompt.title, 100),
        singleSelect: prompt.single === true,
        required: prompt.required === true,
        options,
        path: `onboarding.prompts[${promptIndex}]`,
      };
    })
    .filter((prompt) => {
      if (!prompt.title || !prompt.options.length) {
        warnings.push(`${prompt.path} needs a title and at least one valid option; it was ignored.`);
        return false;
      }

      return true;
    });

  const defaultChannelRefs = unique(cleanRefs(onboarding.defaultChannels));

  if (!prompts.length && !defaultChannelRefs.length) {
    warnings.push('onboarding has no prompt and no default channel; it was ignored.');
    return null;
  }

  return { prompts, defaultChannelRefs };
};

const forumLayouts = { list: ForumLayoutType.ListView, gallery: ForumLayoutType.GalleryView };
const forumSortOrders = { latest: SortOrderType.LatestActivity, activity: SortOrderType.LatestActivity, creation: SortOrderType.CreationDate };
const MAX_FORUM_TAGS = 20;
// A custom emoji would belong to another server: only plain emoji are kept.
const isUnicodeEmoji = (value) => Boolean(value) && !/^<a?:\w+:\d+>$/.test(value) && !/^\d+$/.test(value) && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value);

/**
 * Forum settings of a template channel:
 *   "tags": ["Bug", { "name": "Résolu", "emoji": "✅", "moderated": true }],
 *   "defaultReaction": "👍", "layout": "list | gallery",
 *   "sortOrder": "latest | creation", "requireTag": true
 * Returns undefined when the channel sets none of them.
 */
const buildForumOptions = (channel, warnings = [], pathLabel = 'channel') => {
  if (!isPlainObject(channel)) {
    return undefined;
  }

  const keys = ['tags', 'defaultReaction', 'layout', 'sortOrder', 'requireTag'];

  if (!keys.some((key) => channel[key] !== undefined)) {
    return undefined;
  }

  if (channel.type !== 'forum') {
    warnings.push(`${pathLabel} sets forum options but is not a forum; they were ignored.`);
    return undefined;
  }

  const options = {};
  const rawTags = Array.isArray(channel.tags) ? channel.tags : [];
  const seen = new Set();
  const tags = rawTags
    .map((tag) => (typeof tag === 'string' ? { name: tag } : tag))
    .filter(isPlainObject)
    .map((tag) => ({
      name: cleanString(tag.name, 20),
      emoji: isUnicodeEmoji(cleanString(tag.emoji, 32)) ? cleanString(tag.emoji, 32) : null,
      moderated: tag.moderated === true,
    }))
    .filter((tag) => {
      const key = tag.name.toLowerCase();

      if (!tag.name || seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });

  if (tags.length > MAX_FORUM_TAGS) {
    warnings.push(`${pathLabel}.tags was cut to ${MAX_FORUM_TAGS} tags.`);
  }

  if (tags.length) {
    options.tags = tags.slice(0, MAX_FORUM_TAGS);
  }

  const reaction = cleanString(channel.defaultReaction, 32);

  if (reaction) {
    if (isUnicodeEmoji(reaction)) {
      options.defaultReaction = reaction;
    } else {
      warnings.push(`${pathLabel}.defaultReaction must be a plain emoji; it was ignored.`);
    }
  }

  const layout = cleanString(channel.layout).toLowerCase();

  if (layout) {
    if (forumLayouts[layout] !== undefined) {
      options.layout = forumLayouts[layout];
    } else {
      warnings.push(`${pathLabel}.layout "${channel.layout}" is unknown (list, gallery); it was ignored.`);
    }
  }

  const sortOrder = cleanString(channel.sortOrder).toLowerCase();

  if (sortOrder) {
    if (forumSortOrders[sortOrder] !== undefined) {
      options.sortOrder = forumSortOrders[sortOrder];
    } else {
      warnings.push(`${pathLabel}.sortOrder "${channel.sortOrder}" is unknown (latest, creation); it was ignored.`);
    }
  }

  if (channel.requireTag === true) {
    if (options.tags) {
      options.requireTag = true;
    } else {
      warnings.push(`${pathLabel}.requireTag needs at least one tag; it was ignored.`);
    }
  }

  return Object.keys(options).length ? options : undefined;
};

/** discord.js options for a forum created from buildForumOptions. */
const toForumCreateOptions = (forum) => (forum ? {
  availableTags: forum.tags?.map((tag) => ({ name: tag.name, moderated: tag.moderated, emoji: tag.emoji ? { id: null, name: tag.emoji } : null })),
  defaultReactionEmoji: forum.defaultReaction ? { id: null, name: forum.defaultReaction } : undefined,
  defaultForumLayout: forum.layout,
  defaultSortOrder: forum.sortOrder,
} : {});

const forumFlags = (forum) => (forum?.requireTag ? ChannelFlags.RequireTag : 0);

/** Every ref used by the native features, for validation and dependencies. */
const collectNativeRefs = ({ automodRules = [], onboarding = null }) => {
  const roleRefs = new Set();
  const channelRefs = new Set();

  automodRules.forEach((rule) => {
    rule.exemptRoleRefs.forEach((ref) => roleRefs.add(ref));
    rule.exemptChannelRefs.forEach((ref) => channelRefs.add(ref));
    rule.actions.forEach((action) => action.channelRef && channelRefs.add(action.channelRef));
  });

  if (onboarding) {
    onboarding.defaultChannelRefs.forEach((ref) => channelRefs.add(ref));
    onboarding.prompts.forEach((prompt) => prompt.options.forEach((option) => {
      option.roleRefs.forEach((ref) => roleRefs.add(ref));
      option.channelRefs.forEach((ref) => channelRefs.add(ref));
    }));
  }

  return { roleRefs: Array.from(roleRefs), channelRefs: Array.from(channelRefs) };
};

/**
 * Discord payload for one AutoMod rule, refs replaced by IDs. Refs that
 * could not be resolved are dropped (an alert channel or an exemption is
 * never worth failing the rule for).
 */
const toAutomodRulePayload = (rule, resolveRole, resolveChannel) => ({
  name: rule.name,
  eventType: AutoModerationRuleEventType.MessageSend,
  triggerType: rule.triggerType,
  triggerMetadata: rule.triggerMetadata,
  actions: rule.actions
    .map((action) => {
      if (action.type === AutoModerationActionType.SendAlertMessage) {
        const channel = resolveChannel(action.channelRef);
        return channel ? { type: action.type, metadata: { channel } } : null;
      }

      if (action.type === AutoModerationActionType.Timeout) {
        return { type: action.type, metadata: { durationSeconds: action.durationSeconds } };
      }

      return { type: action.type, metadata: { customMessage: action.customMessage } };
    })
    .filter(Boolean),
  enabled: true,
  exemptRoles: rule.exemptRoleRefs.map(resolveRole).filter(Boolean),
  exemptChannels: rule.exemptChannelRefs.map(resolveChannel).filter(Boolean),
});

/** Discord payload for Guild#editOnboarding, refs replaced by IDs. */
const toOnboardingPayload = (spec, resolveRole, resolveChannel) => ({
  enabled: true,
  mode: GuildOnboardingMode.OnboardingDefault,
  defaultChannels: spec.defaultChannelRefs.map(resolveChannel).filter(Boolean),
  prompts: spec.prompts.map((prompt) => ({
    title: prompt.title,
    singleSelect: prompt.singleSelect,
    required: prompt.required,
    inOnboarding: true,
    type: GuildOnboardingPromptType.MultipleChoice,
    options: prompt.options
      .map((option) => ({
        title: option.title,
        description: option.description,
        emoji: option.emoji,
        roles: option.roleRefs.map(resolveRole).filter(Boolean),
        channels: option.channelRefs.map(resolveChannel).filter(Boolean),
      }))
      .filter((option) => option.roles.length || option.channels.length),
  })).filter((prompt) => prompt.options.length),
});

module.exports = {
  INVITE_PATTERNS,
  buildAutomodRules,
  buildForumOptions,
  forumFlags,
  toForumCreateOptions,
  buildOnboardingSpec,
  collectNativeRefs,
  toAutomodRulePayload,
  toOnboardingPayload,
};
