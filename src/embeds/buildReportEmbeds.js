const {
  EmbedBuilder,
} = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { getProviderLabel } = require('../services/ai/aiClient');
const {
  createTemplatePreviewEmbed,
  createTemplateExecutionPlanEmbed,
  createTemplateDryRunEmbed,
} = require('../embeds/templatePreviewEmbed');
const {
  countDiagnostics,
  getPrimaryIssue,
  inferTemplateStatus,
  summarizeDiagnostics,
  uniqueDiagnostics,
} = require('../utils/templateDiagnostics');
const path = require('node:path');
const {
  safeCount,
  safeNumberLabel,
  safeString,
  safeFieldValue,
} = require('../utils/buildSafeValues');

const DISCORD_EMBED_TOTAL_CHARACTER_LIMIT = 6000;

const BUILD_EMBED_TOTAL_CHARACTER_BUDGET = 5800;

const safeEmbedTitle = (value, fallback = 'BUILD REPORT') => safeString(value, fallback);

const safeEmbedDescription = (value, fallback = 'No description available.') => safeString(value, fallback);

const safeEmbedField = (name, value, inline = false) => ({
  name: safeString(name, 'Details'),
  value: safeFieldValue(value, 'N/A'),
  inline: Boolean(inline),
});

const safeLimitedEmbedField = (name, value, inline = false, maxLength = 700) => {
  const normalizedValue = safeFieldValue(value, 'N/A');
  const truncated = truncateFieldValue(normalizedValue, maxLength);

  return safeEmbedField(name, truncated.value, inline);
};

const asBulletList = (items, fallback, limit = 6) => {
  if (!items.length) {
    return fallback;
  }

  const visibleItems = items.slice(0, limit).map((item) => `- ${item}`);

  if (items.length > limit) {
    visibleItems.push(`- ...and ${items.length - limit} more`);
  }

  return visibleItems.join('\n');
};

const truncateFieldValue = (value, maxLength = 1024) => {
  if (value.length <= maxLength) {
    return {
      value,
      truncated: false,
    };
  }

  return {
    value: `${value.slice(0, Math.max(0, maxLength - 20))}\n- ...truncated`,
    truncated: true,
  };
};

const summarizePermissionList = (permissionBits) => {
  const normalized = typeof permissionBits === 'string' ? permissionBits : String(permissionBits || '');
  return normalized === '0' ? 'none' : normalized;
};

const createPermissionOverviewEmbed = (slug, template, payloadResult, reportDebugFilePath) => {
  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle(safeEmbedTitle('PERMISSION OVERVIEW'))
    .setDescription(safeEmbedDescription(`Permission summary for \`${slug}\`.`));

  const channels = Array.isArray(template.channels) ? template.channels : [];
  const categoryNames = Object.fromEntries(
    (Array.isArray(template.categories) ? template.categories : [])
      .map((category) => [category.id || category.key, category.name]),
  );

  let truncated = false;

  payloadResult.payloads.channels.slice(0, 6).forEach((channelPayload, index) => {
    const originalChannel = channels.find((channel) => (channel.id || channel.key) === channelPayload.templateChannelId);
    const overwriteLines = (channelPayload.discordPayload.permissionOverwrites || []).map((overwrite) => {
      const targetLabel = overwrite.roleRef || '@everyone';
      return `${targetLabel}: allow=${summarizePermissionList(overwrite.allow)} | deny=${summarizePermissionList(overwrite.deny)}`;
    });

    const categoryLabel = originalChannel?.categoryId
      ? categoryNames[originalChannel.categoryId] || originalChannel.categoryId
      : 'No category';

    const rawValue = overwriteLines.length
      ? overwriteLines.join('\n')
      : 'No explicit overwrites.';
    const truncatedValue = truncateFieldValue(rawValue, 900);

    truncated = truncated || truncatedValue.truncated;

    embed.addFields(safeEmbedField(
      `${originalChannel?.name || channelPayload.templateChannelId} (${categoryLabel})`,
      truncatedValue.value,
      false,
    ));
  });

  if (payloadResult.payloads.channels.length > 6) {
    truncated = true;
  }

  if (truncated) {
    embed.addFields(safeEmbedField(
      'Details',
      reportDebugFilePath
        ? `The permission overview was summarized. Full report written to ${reportDebugFilePath}.`
        : 'The permission overview was summarized to stay within Discord limits.',
      false,
    ));
  }

  return embed;
};

const createPostBuildPreviewEmbed = (slug, plan) => createTemplatePreviewEmbed(slug, plan)
  .setTitle('BUILD PREVIEW');

const createPostBuildExecutionPlanEmbed = (slug, executionPlanResult, payloadResult) => createTemplateExecutionPlanEmbed(slug, executionPlanResult)
  .setTitle('BUILD EXECUTION PLAN')
  .spliceFields(1, 0, safeEmbedField(
    'Payload Summary',
    [
      `Role payloads: ${payloadResult.summary.rolePayloadCount}`,
      `Category payloads: ${payloadResult.summary.categoryPayloadCount}`,
      `Channel payloads: ${payloadResult.summary.channelPayloadCount}`,
      `Embed payloads: ${payloadResult.summary.embedPayloadCount}`,
    ].join('\n'),
    false,
  ));

const createPostBuildDryRunEmbed = (slug, dryRunResult) => createTemplateDryRunEmbed(slug, dryRunResult)
  .setTitle('BUILD DRY RUN');

const createProcessingFallbackEmbed = (title, description, details = []) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle(safeEmbedTitle(title))
  .setDescription(safeEmbedDescription(description))
  .addFields(safeEmbedField(
    'Details',
    asBulletList(details, 'No additional details.'),
    false,
  ));

const createReportErrorEmbed = ({ pipelineMode, generatedTemplate, errorMessage }) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle(safeEmbedTitle('BUILD COMPLETED WITH REPORT ERROR'))
  .setDescription(safeEmbedDescription('The template build completed, but the extended report could not be rendered safely.'))
  .addFields(
    safeEmbedField('Pipeline Mode', pipelineMode || 'single', true),
    safeEmbedField('Draft Saved', generatedTemplate?.saved ? 'Yes' : 'No', true),
    safeEmbedField('JSON Valid', generatedTemplate?.valid ? 'Yes' : 'No', true),
    safeEmbedField('Error', errorMessage || 'Report generation failed.', false),
  );

const createTimeoutEmbed = (result, lmStudio) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle(safeEmbedTitle('BUILD TIMEOUT'))
  .setDescription(safeEmbedDescription(`${getProviderLabel()} a mis trop de temps à répondre.`))
  .addFields(
    safeEmbedField('Provider', result?.request?.target?.provider || 'lm-studio', true),
    safeEmbedField('LM Studio Call', 'Timeout', true),
    safeEmbedField('Duration', `${safeNumberLabel(lmStudio?.durationMs, 'N/A')} ms`, true),
    safeEmbedField('Advice', 'Reduce the prompt, use AI_SKILLS_MODE=minimal/off, or increase LMSTUDIO_TIMEOUT_MS.', false),
  );

const summarizeAgentStatuses = (agentRuns) => {
  if (!Array.isArray(agentRuns) || !agentRuns.length) {
    return 'N/A';
  }

  return agentRuns
    .slice(0, 4)
    .map((agentRun) => `${agentRun.agent || agentRun.agentName || 'unknown'}:${agentRun.status || 'unknown'}`)
    .join(' | ');
};

const summarizeAgentRetries = (agentRuns) => {
  if (!Array.isArray(agentRuns) || !agentRuns.length) {
    return 'None';
  }

  const retriedAgents = agentRuns
    .filter((agentRun) => safeCount(agentRun.retriesUsed, 0) > 0)
    .slice(0, 4)
    .map((agentRun) => `${agentRun.agent || agentRun.agentName || 'unknown'}:${safeNumberLabel(agentRun.retriesUsed, '0')}`);

  return retriedAgents.length ? retriedAgents.join(' | ') : 'None';
};

const summarizeAgentRepairs = (agentRuns) => {
  if (!Array.isArray(agentRuns) || !agentRuns.length) {
    return 'None';
  }

  const repairedAgents = agentRuns
    .filter((agentRun) => (agentRun.retriesUsed || 0) > 0 || (agentRun.agentWarnings || []).length > 0 || (agentRun.guardWarnings || []).length > 0)
    .slice(0, 4)
    .map((agentRun) => {
      const warningCount = (agentRun.agentWarnings || []).length + (agentRun.guardWarnings || []).length;
      return `${agentRun.agent || agentRun.agentName || 'unknown'}: retries=${safeNumberLabel(agentRun.retriesUsed, '0')}, warnings=${warningCount}`;
    });

  return repairedAgents.length ? repairedAgents.join(' | ') : 'None';
};

const summarizeImportantAgentWarnings = (agentRuns) => {
  if (!Array.isArray(agentRuns) || !agentRuns.length) {
    return 'None';
  }

  const collected = [];

  agentRuns.forEach((agentRun) => {
    const agentName = agentRun.agent || agentRun.agentName || 'unknown';
    const warnings = [...(agentRun.agentWarnings || []), ...(agentRun.guardWarnings || [])];
    warnings.slice(0, 2).forEach((warning) => {
      collected.push(`${agentName}: ${warning}`);
    });
  });

  return collected.length ? collected.slice(0, 6).join('\n') : 'None';
};

const summarizeDebugAssets = ({ debugFilePath, finalPromptDebugFilePath, pipelineMeta, generatedTemplate }) => {
  const debugEntries = [
    debugFilePath ? 'request' : null,
    finalPromptDebugFilePath ? 'prompt' : null,
    generatedTemplate?.debugFilePath ? 'template' : null,
    generatedTemplate?.qualityDebugFilePath ? 'quality' : null,
    pipelineMeta?.debugFolderPath ? 'agents' : null,
  ].filter(Boolean);

  return debugEntries.length ? debugEntries.join(', ') : 'None';
};

const trimEmbedFields = (embed, maxFields = 25) => {
  if (!embed?.data?.fields || embed.data.fields.length <= maxFields) {
    return embed;
  }

  const keptFields = embed.data.fields.slice(0, maxFields - 1);
  const removedCount = embed.data.fields.length - keptFields.length;
  embed.data.fields = [
    ...keptFields,
    safeEmbedField('More Details', `+ ${removedCount} more fields were omitted. See the debug folder for full details.`, false),
  ];
  return embed;
};

const truncateEmbedText = (value, maxLength) => {
  const normalized = String(value || '');

  if (normalized.length <= maxLength) {
    return normalized;
  }

  const suffix = '...';
  return `${normalized.slice(0, Math.max(0, maxLength - suffix.length))}${suffix}`;
};

const countEmbedCharacters = (embed) => {
  const data = embed?.data || {};
  const fields = Array.isArray(data.fields) ? data.fields : [];

  return [
    data.title,
    data.description,
    data.author?.name,
    data.footer?.text,
    ...fields.flatMap((field) => [field?.name, field?.value]),
  ].reduce((total, value) => total + String(value || '').length, 0);
};

const countEmbedsCharacters = (embeds) => embeds
  .reduce((total, embed) => total + countEmbedCharacters(embed), 0);

const prioritizeBuildSummaryFields = (fields) => {
  const preferredNames = [
    'Pipeline Mode',
    'Template Status',
    'Dry Run Status',
    'Brief Fidelity',
    'Actions Planned',
    'Payload Count',
    'Draft Saved',
    'JSON Valid',
    'Agents',
    'Main Cause',
    'Top Diagnostics',
    'Debug',
  ];
  const preferred = preferredNames
    .map((name) => fields.find((field) => field?.name === name))
    .filter(Boolean);
  const remaining = fields.filter((field) => !preferred.includes(field));

  return [...preferred, ...remaining].slice(0, 12);
};

const compactEmbedComponents = (embed, index) => {
  const data = embed?.data;

  if (!data) {
    return embed;
  }

  if (data.title) {
    data.title = truncateEmbedText(data.title, 256);
  }

  if (data.description) {
    data.description = truncateEmbedText(data.description, index === 0 ? 500 : 320);
  }

  if (data.author?.name) {
    data.author.name = truncateEmbedText(data.author.name, 256);
  }

  if (data.footer?.text) {
    data.footer.text = truncateEmbedText(data.footer.text, 512);
  }

  if (Array.isArray(data.fields)) {
    const selectedFields = index === 0
      ? prioritizeBuildSummaryFields(data.fields)
      : data.fields.slice(0, 6);

    data.fields = selectedFields.map((field) => ({
      ...field,
      name: truncateEmbedText(field?.name || 'Details', 256),
      value: truncateEmbedText(field?.value || 'N/A', index === 0 ? 420 : 320),
    }));
  }

  return embed;
};

const fitEmbedsWithinTotalCharacterBudget = (
  embeds,
  characterBudget = BUILD_EMBED_TOTAL_CHARACTER_BUDGET,
) => {
  let totalCharacters = countEmbedsCharacters(embeds);

  while (totalCharacters > characterBudget) {
    let longestValue = null;

    embeds.forEach((embed) => {
      const data = embed?.data;

      if (!data) {
        return;
      }

      if (typeof data.description === 'string' && data.description.length > 80) {
        if (!longestValue || data.description.length > longestValue.value.length) {
          longestValue = { target: data, key: 'description', value: data.description };
        }
      }

      (data.fields || []).forEach((field) => {
        if (typeof field?.value === 'string' && field.value.length > 80) {
          if (!longestValue || field.value.length > longestValue.value.length) {
            longestValue = { target: field, key: 'value', value: field.value };
          }
        }
      });
    });

    if (!longestValue) {
      break;
    }

    const requiredReduction = totalCharacters - characterBudget;
    const nextLength = Math.max(80, longestValue.value.length - requiredReduction - 3);
    longestValue.target[longestValue.key] = truncateEmbedText(longestValue.value, nextLength);
    totalCharacters = countEmbedsCharacters(embeds);
  }

  return embeds;
};

const resolveBuildDebugFolder = ({ pipelineMeta, generatedTemplate, buildReport }) => {
  if (pipelineMeta?.debugFolderPath) {
    return pipelineMeta.debugFolderPath;
  }

  const candidatePath = buildReport?.debugReportFilePath
    || generatedTemplate?.qualityDebugFilePath
    || generatedTemplate?.debugFilePath
    || generatedTemplate?.repairedDebugFilePath
    || generatedTemplate?.normalizedDebugFilePath
    || null;

  return candidatePath ? path.dirname(candidatePath) : null;
};

const createMultiAgentFailureEmbed = ({ failedAgent, pipelineMeta, lmStudio }) => {
  const completedAgents = (pipelineMeta?.agentRuns || [])
    .filter((agentRun) => agentRun.success)
    .map((agentRun) => agentRun.agent || agentRun.agentName || 'unknown');
  const failedRun = (pipelineMeta?.agentRuns || [])
    .find((agentRun) => (agentRun.agent || agentRun.agentName) === failedAgent);

  return new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle(safeEmbedTitle('BUILD PIPELINE FAILED'))
    .setDescription(safeEmbedDescription('The multi-agent build pipeline stopped before the final template could be assembled.'))
    .addFields(
      safeEmbedField('Pipeline Mode', pipelineMeta?.mode || 'multi', true),
      safeEmbedField('Failed Agent', failedAgent || 'Unknown', true),
      safeEmbedField('Timeout', failedRun?.timeout ? 'Yes' : 'No', true),
      safeEmbedField('Completed Agents', asBulletList(completedAgents, 'None'), false),
      safeEmbedField('Agent Statuses', summarizeAgentStatuses(pipelineMeta?.agentRuns), false),
      safeEmbedField('Agent Retries', summarizeAgentRetries(pipelineMeta?.agentRuns), false),
      safeEmbedField('Agent Repairs', summarizeAgentRepairs(pipelineMeta?.agentRuns), false),
      safeEmbedField('Error', failedRun?.error || lmStudio?.errorMessage || 'Unknown error', false),
      safeEmbedField('Duration', `${safeNumberLabel(failedRun?.durationMs, 'N/A')} ms`, true),
      safeEmbedField('Raw Response', failedRun?.rawResponsePath || 'Not written (production mode)', false),
      safeEmbedField('Parsed JSON', failedRun?.parsedJsonPath || 'Not available', false),
      safeEmbedField('Extraction Debug', failedRun?.extractionPath || 'Not written (production mode)', false),
      safeEmbedField('Error Debug', failedRun?.errorPath || 'Not written (production mode)', false),
    );
};

const createBuildEmbed = (result, report = null) => {
  const {
    request,
    debugFilePath,
    finalPromptDebugFilePath,
    attachmentWarnings,
    skillsMeta,
    lmStudio,
    generatedTemplate,
    pipelineMeta,
    briefMeta,
  } = result;
  const extractedCharacters = request.source.attachment
    ? safeNumberLabel(safeCount(request.source.attachment.text?.length, 0), '0')
    : '0';
  const templateSummary = generatedTemplate?.summary;
  const validationErrors = [
    ...(generatedTemplate?.errors || []),
    ...(generatedTemplate?.storeError ? [generatedTemplate.storeError] : []),
  ];
  const normalizationWarnings = generatedTemplate?.normalizationWarnings || [];
  const repairWarnings = generatedTemplate?.repairWarnings || [];
  const validationWarnings = generatedTemplate?.warnings || [];
  const qualityEvaluation = generatedTemplate?.qualityEvaluation || null;
  const draftSaved = generatedTemplate?.saved ? 'Yes' : 'No';
  const draftPath = generatedTemplate?.savedPath || 'Not saved';
  const payloadSummary = report?.payloadResult?.summary;
  const dryRunStatus = report?.dryRunResult?.dryRun?.finalStatus || 'Not run';
  const importantWarnings = uniqueDiagnostics([
    ...attachmentWarnings,
    ...(briefMeta?.warning ? [briefMeta.warning] : []),
    ...(briefMeta?.contradictions || []),
    ...normalizationWarnings,
    ...repairWarnings,
    ...validationWarnings,
    ...(qualityEvaluation?.warnings || []),
    ...(qualityEvaluation?.missingSignals || []).map((signal) => `Missing brief signal: ${signal}.`),
    ...(qualityEvaluation?.contradictions || []),
    ...(report?.executionPlanResult?.plan?.warnings || []),
    ...(report?.dryRunResult?.dryRun?.warnings || []),
  ]);
  const importantErrors = uniqueDiagnostics([
    ...validationErrors,
    ...(report?.executionPlanResult?.plan?.blockingErrors || []),
    ...(report?.dryRunResult?.dryRun?.blockingErrors || []),
    ...(lmStudio.errorMessage ? [lmStudio.errorMessage] : []),
  ]);
  const templateStatus = generatedTemplate
    ? inferTemplateStatus({
      normalizationWarnings,
      repairWarnings,
    }, {
      blocked: generatedTemplate.valid === false || dryRunStatus === 'blocked',
      failed: dryRunStatus === 'partial' || dryRunStatus === 'failed',
    })
    : (lmStudio.called && !lmStudio.success ? 'failed' : 'valid');
  const totalActions = templateSummary
    ? safeCount(templateSummary.roles)
      + safeCount(templateSummary.categories)
      + safeCount(templateSummary.channels)
      + safeCount(templateSummary.embeds)
    : 0;
  const totalPayloads = payloadSummary
    ? safeCount(payloadSummary.rolePayloadCount)
      + safeCount(payloadSummary.categoryPayloadCount)
      + safeCount(payloadSummary.channelPayloadCount)
      + safeCount(payloadSummary.embedPayloadCount)
    : 0;
  const debugFolder = resolveBuildDebugFolder({
    pipelineMeta,
    generatedTemplate,
    buildReport: report,
  });

  return new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle(safeEmbedTitle('BUILD PREPARED'))
    .setDescription(safeEmbedDescription(
      lmStudio.enabled
        ? `${getProviderLabel()} a généré le modèle. Il a été vérifié (aperçu, plan, payloads et simulation) sans rien toucher sur le serveur.`
        : 'La requête est prête, mais aucune IA n\'est configurée : rien n\'a été généré.',
    ))
    .addFields(
      ...(generatedTemplate?.featureNotes?.length
        ? [safeEmbedField('Fonctions branchées', generatedTemplate.featureNotes.map((note) => `• ${note}`).join('\n'), false)]
        : []),
      safeEmbedField('Pipeline Mode', pipelineMeta?.mode || 'single', true),
      safeEmbedField('Template Status', templateStatus, true),
      safeEmbedField('Dry Run Status', dryRunStatus || 'Not run', true),
      safeEmbedField('Brief', briefMeta?.mode === 'normalized' ? 'normalized' : 'fallback', true),
      safeEmbedField('Server Type', briefMeta?.serverType || 'general', true),
      safeEmbedField('Assumptions', safeNumberLabel(briefMeta?.assumptionsCount, '0'), true),
      safeEmbedField('Contradictions', safeNumberLabel(briefMeta?.contradictionsCount, '0'), true),
      safeEmbedField('Warnings', String(countDiagnostics(importantWarnings)), true),
      safeEmbedField(
        'Brief Fidelity',
        qualityEvaluation ? `${qualityEvaluation.status} (${safeCount(qualityEvaluation.score)}/100)` : 'Not checked',
        true,
      ),
      safeEmbedField('Actions Planned', totalActions ? String(totalActions) : 'Not available', true),
      safeEmbedField('Payload Count', totalPayloads ? String(totalPayloads) : 'Not available', true),
      safeEmbedField('Draft Saved', draftSaved, true),
      safeEmbedField('JSON Valid', generatedTemplate ? (generatedTemplate.valid ? 'Yes' : 'No') : 'Not checked', true),
      safeEmbedField(
        'Request',
        [
          `Provider: ${request.target.provider || 'lm-studio'}`,
          `Model: ${request.target.model || 'Not configured'}`,
          `Prompt: ${request.source.prompt ? 'Provided' : 'Not provided'}`,
          `File: ${request.source.attachment ? request.source.attachment.filename : 'Not provided'}`,
          `Chars: ${extractedCharacters}`,
        ].join('\n'),
        false,
      ),
      safeEmbedField(
        'LM Studio',
        [
          `Enabled: ${lmStudio.enabled ? 'Yes' : 'No'}`,
          `Call: ${lmStudio.called ? (lmStudio.success ? 'Success' : 'Failed') : 'Not attempted'}`,
          `Duration: ${lmStudio.called ? `${safeNumberLabel(lmStudio.durationMs, 'N/A')} ms` : 'Not attempted'}`,
          `JSON Extraction: ${lmStudio.jsonExtraction || 'Not attempted'}`,
        ].join('\n'),
        false,
      ),
      safeEmbedField(
        'Brief Context',
        briefMeta?.sourceMetadata
          ? [
            `Original: ${safeNumberLabel(briefMeta.sourceMetadata.originalCharacters, '0')} chars`,
            `Prepared: ${safeNumberLabel(briefMeta.sourceMetadata.preparedCharacters, '0')} chars`,
            `Duplicates removed: ${safeNumberLabel(briefMeta.sourceMetadata.duplicateChunksRemoved, '0')}`,
            `Truncated: ${briefMeta.sourceMetadata.truncated ? 'Yes' : 'No'}`,
          ].join('\n')
          : 'Not available',
        false,
      ),
      safeEmbedField(
        'Skills',
        [
          `Enabled: ${skillsMeta?.skillsEnabled ? 'Yes' : 'No'}`,
          `Mode: ${skillsMeta?.skillsMode || 'N/A'}`,
          `Loaded: ${safeNumberLabel(skillsMeta?.skillsLoaded, '0')}`,
        ].join('\n'),
        false,
      ),
      safeEmbedField(
        'Agents',
        [
          `Statuses: ${summarizeAgentStatuses(pipelineMeta?.agentRuns)}`,
          `Retries: ${summarizeAgentRetries(pipelineMeta?.agentRuns)}`,
          `Repairs: ${summarizeAgentRepairs(pipelineMeta?.agentRuns)}`,
        ].join('\n'),
        false,
      ),
      safeLimitedEmbedField(
        'Template Summary',
        templateSummary
          ? [
            `Roles: ${safeCount(templateSummary.roles)}`,
            `Categories: ${safeCount(templateSummary.categories)}`,
            `Channels: ${safeCount(templateSummary.channels)}`,
            `Embeds: ${safeCount(templateSummary.embeds)}`,
          ].join('\n')
          : 'Not available',
        false,
        320,
      ),
      safeLimitedEmbedField(
        'Payload Summary',
        payloadSummary
          ? [
            `Roles: ${safeCount(payloadSummary.rolePayloadCount)}`,
            `Categories: ${safeCount(payloadSummary.categoryPayloadCount)}`,
            `Channels: ${safeCount(payloadSummary.channelPayloadCount)}`,
            `Embeds: ${safeCount(payloadSummary.embedPayloadCount)}`,
          ].join('\n')
          : 'Not available',
        false,
        320,
      ),
      safeLimitedEmbedField('Main Cause', getPrimaryIssue(importantErrors, importantWarnings) || 'None detected.', false, 320),
      safeLimitedEmbedField(
        'Top Diagnostics',
        summarizeDiagnostics(
          [...importantErrors, ...importantWarnings],
          { fallback: 'None detected.', limit: 3 },
        ),
        false,
        520,
      ),
      safeLimitedEmbedField('Agent Warnings', summarizeImportantAgentWarnings(pipelineMeta?.agentRuns), false, 420),
      safeEmbedField(
        'Debug',
        [
          `Folder: ${debugFolder || 'Not written (production mode)'}`,
          `Assets: ${summarizeDebugAssets({ debugFilePath, finalPromptDebugFilePath, pipelineMeta, generatedTemplate })}`,
          `Brief: ${briefMeta?.debugFilePath || 'Not written (production mode)'}`,
          `Draft: ${draftPath || 'Not saved'}`,
        ].join('\n'),
        false,
      ),
    );
};

const logEmbedsBeforeReply = (embeds) => {
  logger.info('Build embed payload prepared', {
    embedCount: Array.isArray(embeds) ? embeds.length : 0,
    embedCharacters: Array.isArray(embeds) ? countEmbedsCharacters(embeds) : 0,
    embedCharacterLimit: DISCORD_EMBED_TOTAL_CHARACTER_LIMIT,
    embedFieldNames: Array.isArray(embeds)
      ? embeds.map((embed, index) => ({
        index,
        title: embed?.data?.title || 'Untitled',
        fields: Array.isArray(embed?.data?.fields)
          ? embed.data.fields.map((field) => field?.name || 'Unnamed field')
          : [],
      }))
      : [],
  });
};

const normalizeEmbedsForDiscord = (embeds) => {
  if (!Array.isArray(embeds)) {
    return embeds;
  }

  const normalized = embeds
    .map((embed) => trimEmbedFields(embed))
    .map((embed, index) => compactEmbedComponents(embed, index));

  return fitEmbedsWithinTotalCharacterBudget(normalized);
};

const summarizeFatalError = (error) => ({
  name: safeString(error?.name, 'UnknownError'),
  message: safeString(error?.message, 'No error message'),
  cause: safeString(error?.cause?.message || error?.cause, 'None'),
  stack: safeString(error?.stack, 'No stack available.'),
});

module.exports = {
  DISCORD_EMBED_TOTAL_CHARACTER_LIMIT,
  BUILD_EMBED_TOTAL_CHARACTER_BUDGET,
  safeEmbedTitle,
  safeEmbedDescription,
  safeEmbedField,
  safeLimitedEmbedField,
  asBulletList,
  truncateFieldValue,
  summarizePermissionList,
  createPermissionOverviewEmbed,
  createPostBuildPreviewEmbed,
  createPostBuildExecutionPlanEmbed,
  createPostBuildDryRunEmbed,
  createProcessingFallbackEmbed,
  createReportErrorEmbed,
  createTimeoutEmbed,
  summarizeAgentStatuses,
  summarizeAgentRetries,
  summarizeAgentRepairs,
  summarizeImportantAgentWarnings,
  summarizeDebugAssets,
  trimEmbedFields,
  truncateEmbedText,
  countEmbedCharacters,
  countEmbedsCharacters,
  prioritizeBuildSummaryFields,
  compactEmbedComponents,
  fitEmbedsWithinTotalCharacterBudget,
  resolveBuildDebugFolder,
  createMultiAgentFailureEmbed,
  createBuildEmbed,
  logEmbedsBeforeReply,
  normalizeEmbedsForDiscord,
  summarizeFatalError,
};
