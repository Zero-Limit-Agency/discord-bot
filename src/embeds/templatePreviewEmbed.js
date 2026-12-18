const { EmbedBuilder } = require('discord.js');
const config = require('../config');
const {
  countDiagnostics,
  getPrimaryIssue,
  inferTemplateStatus,
  summarizeDiagnostics,
} = require('../utils/templateDiagnostics');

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

const getTemplateWarnings = (diagnostics = {}) => [
  ...(diagnostics.normalizationWarnings || []),
  ...(diagnostics.repairWarnings || []),
  ...(diagnostics.validationWarnings || []),
];

const createTemplatePreviewEmbed = (slug, plan) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle('TEMPLATE PREVIEW')
  .setDescription(plan.description)
  .addFields(
    { name: 'Template', value: `${plan.templateName} (\`${slug}\`)`, inline: false },
    { name: 'Status', value: inferTemplateStatus(plan.templateDiagnostics), inline: true },
    {
      name: 'Warnings',
      value: String(countDiagnostics([
        ...getTemplateWarnings(plan.templateDiagnostics),
        ...(plan.mapping?.warnings || []),
      ])),
      inline: true,
    },
    {
      name: 'Summary',
      value: [
        `Roles: ${plan.summary.roleCount}`,
        `Categories: ${plan.summary.categoryCount}`,
        `Channels: ${plan.summary.channelCount}`,
        `Embeds: ${plan.summary.welcomeEmbedCount}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Primary Issue',
      value: getPrimaryIssue(plan.blockingErrors, plan.mapping?.errors, getTemplateWarnings(plan.templateDiagnostics), plan.mapping?.warnings) || 'None detected.',
      inline: false,
    },
    {
      name: 'Top Diagnostics',
      value: summarizeDiagnostics(
        [
          ...(plan.blockingErrors || []),
          ...(plan.mapping?.errors || []),
          ...getTemplateWarnings(plan.templateDiagnostics),
          ...(plan.mapping?.warnings || []),
        ],
        { fallback: 'None detected.', limit: 4 },
      ),
      inline: false,
    },
  );

const createTemplateExecutionPlanEmbed = (slug, result) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle('TEMPLATE EXECUTION PLAN')
  .setDescription(result.template.description || 'No description provided.')
  .addFields(
    { name: 'Template', value: `${result.template.name} (\`${slug}\`)`, inline: false },
    { name: 'Status', value: result.plan.status, inline: true },
    { name: 'Phases', value: String(result.plan.summary.phaseCount), inline: true },
    { name: 'Total Steps', value: String(result.plan.summary.totalSteps), inline: true },
    {
      name: 'Phase Breakdown',
      value: asBulletList(
        result.plan.phases.map((phase) => `${phase.name} - ${phase.label}: ${phase.steps.length} steps`),
        'No phases generated.',
      ),
      inline: false,
    },
    {
      name: 'Dependencies',
      value: asBulletList(result.plan.dependencies, 'None detected.'),
      inline: false,
    },
    {
      name: 'Blocking Errors',
      value: asBulletList(result.plan.blockingErrors, 'None detected.'),
      inline: false,
    },
    {
      name: 'Warnings',
      value: asBulletList(result.plan.warnings, 'None detected.'),
      inline: false,
    },
    {
      name: 'Debug File',
      value: result.debugFilePath || 'Not written (production mode).',
      inline: false,
    },
  );

const createTemplateDryRunEmbed = (slug, result) => {
  const warnings = [
    ...getTemplateWarnings(result.templateDiagnostics),
    ...(result.plan?.warnings || []),
    ...(result.dryRun?.warnings || []),
  ];
  const status = inferTemplateStatus(result.templateDiagnostics, {
    blocked: result.dryRun.finalStatus !== 'success',
    failed: result.dryRun.summary.failedCount > 0,
  });

  return new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle('TEMPLATE DRY RUN')
    .setDescription(result.template.description || 'No description provided.')
    .addFields(
      { name: 'Template', value: `${result.template.name} (\`${slug}\`)`, inline: false },
      { name: 'Status', value: status, inline: true },
      { name: 'Run Result', value: result.dryRun.finalStatus, inline: true },
      { name: 'Warnings', value: String(countDiagnostics(warnings)), inline: true },
      {
        name: 'Run Summary',
        value: [
          `Steps: ${result.dryRun.summary.totalSteps}`,
          `Success: ${result.dryRun.summary.successCount}`,
          `Blocked: ${result.dryRun.summary.blockedCount}`,
          `Failed: ${result.dryRun.summary.failedCount}`,
        ].join('\n'),
        inline: false,
      },
      {
        name: 'Primary Issue',
        value: getPrimaryIssue(result.dryRun.blockingErrors, warnings) || 'None detected.',
        inline: false,
      },
      {
        name: 'Top Diagnostics',
        value: summarizeDiagnostics(
          [...(result.dryRun.blockingErrors || []), ...warnings],
          { fallback: 'None detected.', limit: 4 },
        ),
        inline: false,
      },
      {
        name: 'Debug File',
        value: result.debugFilePath || 'Not written (production mode).',
        inline: false,
      },
    );
};

module.exports = {
  createTemplatePreviewEmbed,
  createTemplateExecutionPlanEmbed,
  createTemplateDryRunEmbed,
};
