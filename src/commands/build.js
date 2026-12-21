const { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { randomUUID } = require('node:crypto');
const config = require('../config');
const { canUseServerBuilder, isStaffMember } = require('../utils/permissions');
const logger = require('../utils/logger');
const { buildLmStudioRequest } = require('../services/lmStudioRequestBuilder');
const { readAttachmentText } = require('../services/attachmentTextReader');
const { isAiConfigured } = require('../services/ai/aiClient');
const { logBuildRuntimeDiagnosticsOnce } = require('../services/buildAgents/buildAgentPipeline');
const { inferTemplateStatus, uniqueDiagnostics } = require('../utils/templateDiagnostics');
const { normalizeBuildBrief, writeNormalizedBriefDebugFile } = require('../services/buildBriefNormalizer');
const { createBuildJob, getBuildJob, updateBuildJob } = require('../services/buildJobService');
const { createBuildProgressReporter } = require('../services/buildProgressReporter');
const path = require('node:path');
const { writeBuildCrashDebugFile } = require('../services/buildDebugFiles');
const { countEmbedsCharacters, resolveBuildDebugFolder, logEmbedsBeforeReply, normalizeEmbedsForDiscord, summarizeFatalError } = require('../embeds/buildReportEmbeds');
const { safeString } = require('../utils/buildSafeValues');
const { generateBuild } = require('../services/generateBuild');
const { renderBuild } = require('../embeds/renderBuild');

const createBuildRunId = () => `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('build')
    .setDescription('Décrire un serveur (« fais un Discord pour… ») : l\'IA prépare un modèle à vérifier.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option
      .setName('prompt')
      .setDescription('Ce que doit être le serveur : activité, public, ambiance, fonctions voulues.')
      .setRequired(false))
    .addAttachmentOption((option) => option
      .setName('file')
      .setDescription('Fichier texte facultatif avec le cahier des charges.')
      .setRequired(false)),
  async execute(interaction) {
    if (!require('../utils/permissions').isBotOwner(interaction.user?.id) && !isStaffMember(interaction.member) || !canUseServerBuilder(interaction.user.id)) {
      await interaction.reply({
        content: 'Tu n\'as pas la permission d\'utiliser cette commande.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({
      flags: MessageFlags.Ephemeral,
    });

    const buildRunId = createBuildRunId();
    let buildJobCreated = false;
    let progressReporter = null;

    try {
      logBuildRuntimeDiagnosticsOnce();
      const runtimeTimeouts = typeof config.getRuntimeTimeoutConfig === 'function'
        ? config.getRuntimeTimeoutConfig()
        : {
          buildPipelineMode: config.buildPipelineMode,
          buildAgentTimeoutMs: config.buildAgentTimeoutMs,
          lmStudioTimeoutMs: config.lmStudioTimeoutMs,
          buildAgentMaxRetries: config.buildAgentMaxRetries,
        };
      // LM Studio needs LMSTUDIO_ENABLED=true; Claude only needs AI_PROVIDER=claude.
      const lmStudioEnabled = isAiConfigured();
      const buildPipelineMode = runtimeTimeouts.buildPipelineMode || config.buildPipelineMode;
      const prompt = interaction.options.getString('prompt');
      const file = interaction.options.getAttachment('file');
      let attachmentContent = null;

      createBuildJob({
        runId: buildRunId,
        userId: interaction.user.id,
        guildId: interaction.guildId || null,
        mode: buildPipelineMode,
        status: 'queued',
      });
      buildJobCreated = true;
      progressReporter = createBuildProgressReporter({
        interaction,
        getJob: () => getBuildJob(buildRunId),
      });
      await progressReporter.update('queued');
      progressReporter.start();

      if (file) {
        const attachmentResult = await readAttachmentText(file);

        if (!attachmentResult.ok) {
          logger.warn('Build attachment read failed', {
            code: attachmentResult.code,
            userId: interaction.user.id,
          });

          updateBuildJob(buildRunId, {
            status: 'failed',
            mainError: 'The attached file could not be read.',
          });
          await progressReporter.sendFinal({
            content: 'The attached file could not be read. Use a supported text file under the size limit.',
          }, `BUILD FAILED\nRun: ${buildRunId}\nThe attached file could not be read.`);
          return;
        }

        attachmentContent = attachmentResult;
      }

      const briefNormalizationResult = normalizeBuildBrief({
        prompt,
        attachment: attachmentContent,
      });
      const normalizedBrief = briefNormalizationResult.normalizedBrief || null;
      const briefDebugFilePath = writeNormalizedBriefDebugFile({
        runId: buildRunId,
        normalizedBrief,
        metadata: {
          mode: briefNormalizationResult.mode,
          warning: briefNormalizationResult.warning || null,
          sourceWarnings: briefNormalizationResult.sourceWarnings || [],
          sourceMetadata: briefNormalizationResult.sourceMetadata || null,
          attachmentPresent: Boolean(attachmentContent),
        },
      });
      const briefMeta = {
        mode: briefNormalizationResult.mode || 'fallback',
        warning: uniqueDiagnostics([
          ...(briefNormalizationResult.warning ? [briefNormalizationResult.warning] : []),
          ...(briefNormalizationResult.sourceWarnings || []),
        ]).join(' | ') || null,
        serverType: normalizedBrief?.serverType || 'general',
        assumptionsCount: Array.isArray(normalizedBrief?.assumptions) ? normalizedBrief.assumptions.length : 0,
        contradictionsCount: Array.isArray(normalizedBrief?.contradictions) ? normalizedBrief.contradictions.length : 0,
        contradictions: normalizedBrief?.contradictions || [],
        sourceMetadata: briefNormalizationResult.sourceMetadata || null,
        debugFilePath: briefDebugFilePath,
      };
      updateBuildJob(buildRunId, {
        status: 'running',
        briefMode: briefMeta.mode,
        serverType: briefMeta.serverType,
        warnings: briefMeta.warning ? [briefMeta.warning] : [],
        debugFolder: briefDebugFilePath ? path.dirname(briefDebugFilePath) : null,
      });
      await progressReporter.update('brief-normalized');

      const result = buildLmStudioRequest({
        prompt,
        attachment: attachmentContent,
        requestedBy: interaction.user,
        normalizedBrief,
        preparedBriefText: briefNormalizationResult.agentSourceText,
      });

      if (!result.ok) {
        logger.warn('Build request preparation failed', {
          code: result.code,
          userId: interaction.user.id,
        });

        updateBuildJob(buildRunId, {
          status: 'failed',
          mainError: 'A prompt or a file is required.',
        });
        await progressReporter.sendFinal({
          content: 'A prompt or a file is required to prepare the build request.',
        }, `BUILD FAILED\nRun: ${buildRunId}\nA prompt or a file is required.`);
        return;
      }

      const generation = await generateBuild({
        lmStudioEnabled, buildPipelineMode, prompt, attachmentContent, normalizedBrief,
        briefNormalizationResult, buildRunId, progressReporter, result,
      });
      if (!generation) return;
      const { lmStudio, generatedTemplate, buildReport, pipelineMeta } = generation;
      const embeds = renderBuild({ result, briefMeta, ...generation });

      const normalizedEmbeds = normalizeEmbedsForDiscord(embeds);

      logEmbedsBeforeReply(normalizedEmbeds);

      const finalTemplateStatus = generatedTemplate
        ? inferTemplateStatus({
          normalizationWarnings: generatedTemplate.normalizationWarnings || [],
          repairWarnings: generatedTemplate.repairWarnings || [],
        }, {
          blocked: generatedTemplate.valid === false,
          failed: false,
        })
        : (lmStudio.called && !lmStudio.success ? 'failed' : 'valid');
      const finalDebugFolder = resolveBuildDebugFolder({
        pipelineMeta,
        generatedTemplate,
        buildReport,
      });
      updateBuildJob(buildRunId, {
        status: lmStudio.called && !lmStudio.success ? 'failed' : 'completed',
        currentAgent: null,
        mainError: lmStudio.called && !lmStudio.success ? lmStudio.errorMessage : null,
        debugFolder: finalDebugFolder,
        templateSlug: buildReport?.previewResult?.slug
          || (generatedTemplate?.savedPath ? path.basename(generatedTemplate.savedPath, '.json') : null),
        templateStatus: finalTemplateStatus,
        warnings: uniqueDiagnostics([
          ...(getBuildJob(buildRunId)?.warnings || []),
          ...(generatedTemplate?.normalizationWarnings || []),
          ...(generatedTemplate?.repairWarnings || []),
          ...(generatedTemplate?.warnings || []),
          ...(generatedTemplate?.qualityEvaluation?.warnings || []),
          ...(generatedTemplate?.qualityEvaluation?.missingSignals || []).map((signal) => `Missing brief signal: ${signal}.`),
          ...(generatedTemplate?.qualityEvaluation?.contradictions || []),
        ]),
      });

      try {
        const delivery = await progressReporter.sendFinal({
          embeds: normalizedEmbeds.slice(0, 5),
        }, [
          'BUILD COMPLETED',
          `Run: ${buildRunId}`,
          `Template: ${generatedTemplate?.name || 'not generated'}`,
          `Status: ${finalTemplateStatus}`,
          `Debug: ${finalDebugFolder || 'not available'}`,
        ].join('\n'));

        if (!delivery.delivered) {
          logger.error('Build completed but final response was not delivered', {
            runId: buildRunId,
            debugFolder: finalDebugFolder,
          });
        }
      } catch (replyError) {
        logger.error('Failed to send Discord response', {
          command: 'build',
          error: replyError.message,
          stack: replyError.stack,
        });

        await progressReporter.sendFinal({
          content: `BUILD CRASH\n${safeString(replyError.message, 'Unknown Discord response error.')}`,
          embeds: [],
        }, `BUILD CRASH\nRun: ${buildRunId}\n${safeString(replyError.message, 'Unknown Discord response error.')}`);
      }
    } catch (error) {
      const fatalError = summarizeFatalError(error);
      const crashDebugFilePath = writeBuildCrashDebugFile(error);

      logger.error('Build fatal crash', {
        command: 'build',
        error: fatalError.message,
        name: fatalError.name,
        cause: fatalError.cause,
        stack: fatalError.stack,
        debugFilePath: crashDebugFilePath,
      });

      const crashMessage = `BUILD CRASH\n${fatalError.message}`;

      if (buildJobCreated) {
        try {
          updateBuildJob(buildRunId, {
            status: 'failed',
            currentAgent: null,
            mainError: fatalError.message,
            debugFolder: crashDebugFilePath ? path.dirname(crashDebugFilePath) : null,
          });
        } catch (jobError) {
          logger.error('Failed to persist build crash state', {
            runId: buildRunId,
            error: jobError.message,
          });
        }
      }

      try {
        if (progressReporter) {
          await progressReporter.sendFinal({
            content: crashMessage,
            embeds: [],
          }, `${crashMessage}\nRun: ${buildRunId}\nDebug: ${crashDebugFilePath || 'not available'}`);
          return;
        }

        await interaction.reply({
          content: crashMessage,
          flags: MessageFlags.Ephemeral,
        });
      } catch (responseError) {
        logger.error('Failed to send Discord response', {
          command: 'build',
          error: responseError.message,
          stack: responseError.stack,
        });
      }
    } finally {
      progressReporter?.stop();
    }
  },
};

module.exports._test = {
  countEmbedsCharacters,
  normalizeEmbedsForDiscord,
  resolveBuildDebugFolder,
};
