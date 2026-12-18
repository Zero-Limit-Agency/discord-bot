const fs = require('node:fs');
const path = require('node:path');
const {
  safeString,
} = require('../utils/buildSafeValues');

const generatedTemplateDebugDirectoryPath = path.join(process.cwd(), 'debug', 'build-generated-templates');

const lmStudioRawResponseDebugDirectoryPath = path.join(process.cwd(), 'debug', 'lmstudio-raw-responses');

const normalizedTemplateDebugDirectoryPath = path.join(process.cwd(), 'debug', 'build-normalized-templates');

const repairedTemplateDebugDirectoryPath = path.join(process.cwd(), 'debug', 'build-repaired-templates');

const buildReportDebugDirectoryPath = path.join(process.cwd(), 'debug', 'build-reports');

const buildCrashDebugDirectoryPath = path.join(process.cwd(), 'debug', 'build-crashes');

const isProduction = () => process.env.NODE_ENV === 'production';

const ensureGeneratedTemplateDebugDirectory = () => {
  fs.mkdirSync(generatedTemplateDebugDirectoryPath, { recursive: true });
};

const ensureLmStudioRawResponseDebugDirectory = () => {
  fs.mkdirSync(lmStudioRawResponseDebugDirectoryPath, { recursive: true });
};

const ensureNormalizedTemplateDebugDirectory = () => {
  fs.mkdirSync(normalizedTemplateDebugDirectoryPath, { recursive: true });
};

const ensureRepairedTemplateDebugDirectory = () => {
  fs.mkdirSync(repairedTemplateDebugDirectoryPath, { recursive: true });
};

const ensureBuildReportDebugDirectory = () => {
  fs.mkdirSync(buildReportDebugDirectoryPath, { recursive: true });
};

const ensureBuildCrashDebugDirectory = () => {
  fs.mkdirSync(buildCrashDebugDirectoryPath, { recursive: true });
};

const writeLmStudioRawResponseDebugFile = (rawText) => {
  if (isProduction()) {
    return null;
  }

  ensureLmStudioRawResponseDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(lmStudioRawResponseDebugDirectoryPath, `lmstudio-raw-response-${timestamp}.txt`);
  fs.writeFileSync(filePath, String(rawText || ''), 'utf8');
  return filePath;
};

const writeGeneratedTemplateDebugFile = (slugHint, jsonText) => {
  if (isProduction()) {
    return null;
  }

  ensureGeneratedTemplateDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const normalizedSlug = String(slugHint || 'generated-template').replace(/[^A-Za-z0-9_-]/g, '-');
  const filePath = path.join(generatedTemplateDebugDirectoryPath, `${normalizedSlug}-${timestamp}.json`);
  fs.writeFileSync(filePath, jsonText);
  return filePath;
};

const writeNormalizedTemplateDebugFile = (slugHint, template) => {
  if (isProduction()) {
    return null;
  }

  ensureNormalizedTemplateDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const normalizedSlug = String(slugHint || 'normalized-template').replace(/[^A-Za-z0-9_-]/g, '-');
  const filePath = path.join(normalizedTemplateDebugDirectoryPath, `${normalizedSlug}-${timestamp}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
  return filePath;
};

const writeRepairedTemplateDebugFile = (slugHint, template) => {
  if (isProduction()) {
    return null;
  }

  ensureRepairedTemplateDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const normalizedSlug = String(slugHint || 'repaired-template').replace(/[^A-Za-z0-9_-]/g, '-');
  const filePath = path.join(repairedTemplateDebugDirectoryPath, `${normalizedSlug}-${timestamp}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
  return filePath;
};

const writeBuildReportDebugFile = (slugHint, report) => {
  if (isProduction()) {
    return null;
  }

  ensureBuildReportDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const normalizedSlug = String(slugHint || 'build-report').replace(/[^A-Za-z0-9_-]/g, '-');
  const filePath = path.join(buildReportDebugDirectoryPath, `${normalizedSlug}-${timestamp}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return filePath;
};

const writeBuildCrashDebugFile = (error) => {
  if (isProduction()) {
    return null;
  }

  ensureBuildCrashDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(buildCrashDebugDirectoryPath, `build-crash-${timestamp}.txt`);
  const crashContent = [
    `name: ${safeString(error?.name, 'UnknownError')}`,
    `message: ${safeString(error?.message, 'No error message')}`,
    `cause: ${safeString(error?.cause?.message || error?.cause, 'None')}`,
    '',
    '[STACK]',
    safeString(error?.stack, 'No stack available.'),
  ].join('\n');

  fs.writeFileSync(filePath, `${crashContent}\n`, 'utf8');
  return filePath;
};

module.exports = {
  generatedTemplateDebugDirectoryPath,
  lmStudioRawResponseDebugDirectoryPath,
  normalizedTemplateDebugDirectoryPath,
  repairedTemplateDebugDirectoryPath,
  buildReportDebugDirectoryPath,
  buildCrashDebugDirectoryPath,
  isProduction,
  ensureGeneratedTemplateDebugDirectory,
  ensureLmStudioRawResponseDebugDirectory,
  ensureNormalizedTemplateDebugDirectory,
  ensureRepairedTemplateDebugDirectory,
  ensureBuildReportDebugDirectory,
  ensureBuildCrashDebugDirectory,
  writeLmStudioRawResponseDebugFile,
  writeGeneratedTemplateDebugFile,
  writeNormalizedTemplateDebugFile,
  writeRepairedTemplateDebugFile,
  writeBuildReportDebugFile,
  writeBuildCrashDebugFile,
};
