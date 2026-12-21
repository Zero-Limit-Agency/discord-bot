const logger = require('../utils/logger');
const { createPermissionOverviewEmbed, createPostBuildPreviewEmbed, createPostBuildExecutionPlanEmbed, createPostBuildDryRunEmbed, createProcessingFallbackEmbed, createReportErrorEmbed, createBuildEmbed } = require('./buildReportEmbeds');

const renderBuild = ({ result, briefMeta, lmStudio, generatedTemplate, buildReport, pipelineMeta }) => {
  let embeds;

  try {
    embeds = [
      createBuildEmbed({
        ...result,
        lmStudio,
        generatedTemplate,
        pipelineMeta,
        briefMeta,
      }, buildReport?.ok ? buildReport : null),
    ];

    if (buildReport?.ok) {
      embeds.push(
        createPostBuildPreviewEmbed(buildReport.previewResult.slug, buildReport.previewResult.plan),
        createPostBuildExecutionPlanEmbed(
          buildReport.executionPlanResult.slug,
          buildReport.executionPlanResult,
          buildReport.payloadResult,
        ),
        createPermissionOverviewEmbed(
          buildReport.payloadResult.slug,
          buildReport.payloadResult.template,
          buildReport.payloadResult,
          buildReport.debugReportFilePath,
        ),
        createPostBuildDryRunEmbed(buildReport.dryRunResult.slug, buildReport.dryRunResult),
      );
    } else if (generatedTemplate?.valid && generatedTemplate?.saved) {
      embeds.push(createProcessingFallbackEmbed(
        'POST-BUILD REPORT',
        'The draft was saved, but at least one internal analysis step could not be completed.',
        buildReport?.details || ['The post-build analysis pipeline did not finish.'],
      ));
    }
  } catch (reportError) {
    logger.error('Build report embed generation failed', {
      command: 'build',
      error: reportError.message,
      stack: reportError.stack,
    });

    try {
      embeds = [
        createBuildEmbed({
          ...result,
          lmStudio,
          generatedTemplate,
          pipelineMeta,
          briefMeta,
        }, null),
        createReportErrorEmbed({
          pipelineMode: pipelineMeta?.mode,
          generatedTemplate,
          errorMessage: reportError.message,
        }),
      ];
    } catch (fallbackReportError) {
      logger.error('Build fallback report generation failed', {
        command: 'build',
        error: fallbackReportError.message,
        stack: fallbackReportError.stack,
      });

      embeds = [
        createReportErrorEmbed({
          pipelineMode: pipelineMeta?.mode,
          generatedTemplate,
          errorMessage: fallbackReportError.message,
        }),
      ];
    }
  }
  return embeds;
};

module.exports = { renderBuild };
