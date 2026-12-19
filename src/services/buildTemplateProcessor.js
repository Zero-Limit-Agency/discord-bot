const logger = require('../utils/logger');
const {
  validateTemplate,
} = require('../services/discordTemplateService');
const {
  saveDraftTemplate,
} = require('../services/draftTemplateStore');
const {
  normalizeTemplate,
} = require('../services/templateNormalizer');
const {
  repairTemplate,
} = require('../services/templateRepairService');
const {
  buildServerPlan,
} = require('../services/serverGenerator');
const { planServerFeatures } = require('../services/featurePlanner');
const {
  buildDiscordPayloads,
} = require('../services/discordPayloadBuilder');
const {
  buildExecutionPlan,
} = require('../services/discordServerOrchestrator');
const {
  executeDryRun,
} = require('../services/discordTemplateRunner');
const {
  evaluateBuildTemplateQuality,
  writeBuildTemplateQualityDebugFile,
} = require('../services/buildTemplateQualityEvaluator');
const {
  writeGeneratedTemplateDebugFile,
  writeNormalizedTemplateDebugFile,
  writeRepairedTemplateDebugFile,
  writeBuildReportDebugFile,
} = require('../services/buildDebugFiles');

const processTemplateCandidate = async (templateObject, rawText, normalizedBrief = null, runId = null) => {
  const normalizedResult = normalizeTemplate(templateObject);

  if (!normalizedResult.ok) {
    return {
      generatedTemplate: {
        valid: false,
        name: templateObject?.name || 'Unnamed Template',
        summary: {
          roles: 0,
          categories: 0,
          channels: 0,
          embeds: 0,
        },
        errors: [normalizedResult.message],
        warnings: [],
        normalizationWarnings: normalizedResult.normalizationWarnings,
        normalizationStatus: 'Failed',
        repairWarnings: [],
        repairStatus: 'Not attempted',
        draft: null,
        debugFilePath: null,
        normalizedDebugFilePath: null,
        repairedDebugFilePath: null,
        saved: false,
        savedPath: null,
        storeError: null,
      },
      buildReport: null,
    };
  }

  const normalizedTemplate = normalizedResult.normalizedTemplate;
  const repairResult = repairTemplate(normalizedTemplate);
  // Wires the bot's live features (welcome, tickets, voice hub, role menu,
  // staff and logs) into whatever structure the AI produced.
  const planned = planServerFeatures(repairResult.ok ? repairResult.repairedTemplate : normalizedTemplate, normalizedBrief);
  const repairedTemplate = planned.template;

  if (planned.notes.length) {
    logger.info('Build features planned', { count: planned.notes.length, notes: planned.notes.join(' | ') });
  }
  const validation = validateTemplate(repairedTemplate);
  const qualityEvaluation = evaluateBuildTemplateQuality({
    normalizedBrief,
    template: repairedTemplate,
  });
  const qualityDebugFilePath = writeBuildTemplateQualityDebugFile({
    runId,
    evaluation: qualityEvaluation,
  });
  const debugGeneratedTemplatePath = writeGeneratedTemplateDebugFile(
    repairedTemplate.name || 'generated-template',
    `${JSON.stringify(repairedTemplate, null, 2)}\n`,
  );
  const normalizedDebugFilePath = writeNormalizedTemplateDebugFile(
    normalizedTemplate.name || 'normalized-template',
    normalizedTemplate,
  );
  const repairedDebugFilePath = writeRepairedTemplateDebugFile(
    repairedTemplate.name || 'repaired-template',
    repairedTemplate,
  );
  let draftSave = null;
  let buildReport = null;

  if (validation.isValid) {
    draftSave = saveDraftTemplate(repairedTemplate);

    if (!draftSave.ok) {
      logger.error('Generated template draft could not be saved', {
        code: draftSave.code,
        templateName: repairedTemplate.name || 'Unnamed Template',
      });
    }
  }

  const generatedTemplate = {
    valid: validation.isValid,
    name: repairedTemplate.name || 'Unnamed Template',
    summary: {
      roles: Array.isArray(repairedTemplate.roles) ? repairedTemplate.roles.length : 0,
      categories: Array.isArray(repairedTemplate.categories) ? repairedTemplate.categories.length : 0,
      channels: Array.isArray(repairedTemplate.channels) ? repairedTemplate.channels.length : 0,
      embeds: Array.isArray(repairedTemplate.welcomeEmbeds) ? repairedTemplate.welcomeEmbeds.length : 0,
    },
    errors: validation.errors,
    warnings: validation.warnings,
    normalizationWarnings: normalizedResult.normalizationWarnings,
    normalizationStatus: normalizedResult.normalizationWarnings.length ? 'Applied' : 'Not needed',
    repairWarnings: repairResult.repairWarnings || [],
    featureNotes: planned.notes,
    repairStatus: repairResult.ok
      ? (repairResult.repairWarnings.length ? 'Applied' : 'Not needed')
      : 'Failed',
    draft: repairedTemplate,
    raw: rawText,
    debugFilePath: debugGeneratedTemplatePath,
    normalizedDebugFilePath,
    repairedDebugFilePath,
    qualityEvaluation,
    qualityDebugFilePath,
    saved: Boolean(draftSave?.ok),
    savedPath: draftSave?.relativePath || null,
    storeError: draftSave && !draftSave.ok ? 'Valid JSON was generated, but the draft could not be saved.' : null,
  };

  if (validation.isValid && draftSave?.ok) {
    buildReport = await buildPostGenerationReport(draftSave.slug);
  }

  return {
    generatedTemplate,
    buildReport,
  };
};

const buildPostGenerationReport = async (slug) => {
  const previewResult = buildServerPlan(slug);

  if (!previewResult.ok) {
    return {
      ok: false,
      code: previewResult.code,
      step: 'preview',
      details: previewResult.errors || ['Preview could not be built.'],
    };
  }

  const payloadResult = buildDiscordPayloads(slug);

  if (!payloadResult.ok) {
    return {
      ok: false,
      code: payloadResult.code,
      step: 'payload',
      details: payloadResult.errors || ['Payload summary could not be built.'],
      previewResult,
    };
  }

  const executionPlanResult = buildExecutionPlan(slug);

  if (!executionPlanResult.ok) {
    return {
      ok: false,
      code: executionPlanResult.code,
      step: 'execution-plan',
      details: executionPlanResult.errors || ['Execution plan could not be built.'],
      previewResult,
      payloadResult,
    };
  }

  const dryRunResult = await executeDryRun(slug);

  if (!dryRunResult.ok) {
    return {
      ok: false,
      code: dryRunResult.code,
      step: 'dry-run',
      details: dryRunResult.errors || ['Dry-run could not be executed.'],
      previewResult,
      payloadResult,
      executionPlanResult,
    };
  }

  const debugReportFilePath = writeBuildReportDebugFile(slug, {
    preview: previewResult.plan,
    payloadSummary: payloadResult.summary,
    executionPlan: executionPlanResult.plan,
    dryRun: dryRunResult.dryRun,
  });

  return {
    ok: true,
    previewResult,
    payloadResult,
    executionPlanResult,
    dryRunResult,
    debugReportFilePath,
  };
};

module.exports = {
  processTemplateCandidate,
  buildPostGenerationReport,
};
