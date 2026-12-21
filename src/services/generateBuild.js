const { generateText: callLmStudio } = require('./ai/aiClient');
const { runBuildAgentPipeline } = require('./buildAgents/buildAgentPipeline');
const { recordBuildProgress, updateBuildJob } = require('./buildJobService');
const { writeLmStudioRawResponseDebugFile } = require('./buildDebugFiles');
const { createTimeoutEmbed, createMultiAgentFailureEmbed } = require('../embeds/buildReportEmbeds');
const { extractStrictJsonObject } = require('../utils/buildJsonExtraction');
const { safeCount, safeNumberLabel } = require('../utils/buildSafeValues');
const { processTemplateCandidate } = require('./buildTemplateProcessor');

const generateBuild = async ({ lmStudioEnabled, buildPipelineMode, prompt, attachmentContent, normalizedBrief, briefNormalizationResult, buildRunId, progressReporter, result }) => {
  let lmStudio = {
    enabled: lmStudioEnabled,
    called: false,
    success: false,
    errorMessage: null,
    durationMs: null,
    jsonExtraction: 'Not attempted',
    rawResponseDebugFilePath: null,
  };
  let generatedTemplate = null;
  let buildReport = null;
  let pipelineMeta = {
    mode: buildPipelineMode,
    agentRuns: [],
  };

  if (lmStudioEnabled) {
    if (buildPipelineMode === 'multi') {
      const pipelineResult = await runBuildAgentPipeline({
        prompt,
        attachment: attachmentContent,
        normalizedBrief,
        preparedBriefText: briefNormalizationResult.agentSourceText,
        runId: buildRunId,
        onProgress: async (event) => {
          recordBuildProgress(buildRunId, {
            ...event,
            debugFolder: event.runDirectoryPath || null,
          });
          await progressReporter.update(event.type || 'agent-progress');
        },
      });

      pipelineMeta = {
        mode: 'multi',
        agentRuns: pipelineResult.agentRuns || [],
        debugFolderPath: pipelineResult.runDirectoryPath || null,
      };
      lmStudio.called = true;
      lmStudio.durationMs = safeCount(
        (pipelineResult.agentRuns || []).reduce((total, agentRun) => total + safeCount(agentRun.durationMs, 0), 0),
        0,
      );

      if (!pipelineResult.ok) {
        lmStudio.success = false;
        lmStudio.errorMessage = `Agent "${pipelineResult.failedAgent}" failed: ${pipelineResult.error || 'Unknown error'}`;
        lmStudio.jsonExtraction = 'Not attempted';

        updateBuildJob(buildRunId, {
          status: 'failed',
          currentAgent: null,
          mainError: lmStudio.errorMessage,
          debugFolder: pipelineResult.runDirectoryPath || null,
        });
        await progressReporter.sendFinal({
          embeds: [createMultiAgentFailureEmbed({
            failedAgent: pipelineResult.failedAgent,
            pipelineMeta,
            lmStudio,
          })],
        }, [
          'BUILD FAILED',
          `Run: ${buildRunId}`,
          `Agent: ${pipelineResult.failedAgent || 'unknown'}`,
          `Cause: ${pipelineResult.error || 'Unknown error'}`,
          `Debug: ${pipelineResult.runDirectoryPath || 'not available'}`,
        ].join('\n'));
        return;
      } else {
        lmStudio.success = true;
        lmStudio.jsonExtraction = 'Success';
        const processed = await processTemplateCandidate(
          pipelineResult.finalJson,
          pipelineResult.finalRaw,
          normalizedBrief,
          buildRunId,
        );
        generatedTemplate = processed.generatedTemplate;
        buildReport = processed.buildReport;
        result.skillsMeta = pipelineResult.skillsMeta || result.skillsMeta;
      }
    } else {
      pipelineMeta = {
        mode: 'single',
        agentRuns: [],
      };
      lmStudio.called = true;

      recordBuildProgress(buildRunId, {
        agent: 'lm-studio',
        status: 'running',
        retriesUsed: 0,
      });
      await progressReporter.update('lm-studio-start');

      const lmStudioResult = await callLmStudio(result.request.requestPayload);
      lmStudio.durationMs = lmStudioResult.durationMs || 0;

      if (!lmStudioResult.ok) {
        lmStudio.success = false;
        lmStudio.errorMessage = lmStudioResult.code === 'TIMEOUT'
          ? (lmStudioResult.hasTimeoutMismatch
            ? `LM Studio timeout mismatch detected. Effective request timeout=${safeNumberLabel(lmStudioResult.timeoutMs, 'N/A')} ms, configured LMSTUDIO_TIMEOUT_MS=${safeNumberLabel(lmStudioResult.configuredTimeoutMs, 'N/A')} ms.`
            : 'LM Studio a mis trop de temps. Essaie un prompt plus court ou passe AI_SKILLS_MODE=minimal/off.')
          : lmStudioResult.message;

        if (lmStudioResult.code === 'TIMEOUT') {
          updateBuildJob(buildRunId, {
            status: 'failed',
            currentAgent: null,
            mainError: lmStudio.errorMessage,
          });
          await progressReporter.sendFinal({
            embeds: [createTimeoutEmbed(result, lmStudio)],
          }, `BUILD FAILED\nRun: ${buildRunId}\n${lmStudio.errorMessage}`);
          return;
        }
      } else {
        recordBuildProgress(buildRunId, {
          agent: 'lm-studio',
          status: 'completed',
          retriesUsed: 0,
        });
        lmStudio.success = true;
        lmStudio.rawResponseDebugFilePath = writeLmStudioRawResponseDebugFile(lmStudioResult.content);

        const extracted = extractStrictJsonObject(lmStudioResult.content);

        if (!extracted.ok) {
          lmStudio.jsonExtraction = 'Failed';
          lmStudio.errorMessage = 'LM Studio did not return usable JSON.';
        } else {
          lmStudio.jsonExtraction = 'Success';
          const processed = await processTemplateCandidate(
            extracted.json,
            extracted.raw,
            normalizedBrief,
            buildRunId,
          );
          generatedTemplate = processed.generatedTemplate;
          buildReport = processed.buildReport;
        }
      }
    }
  }
  return { lmStudio, generatedTemplate, buildReport, pipelineMeta };
};

module.exports = { generateBuild };
