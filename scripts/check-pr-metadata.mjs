import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const jiraListPattern = /^FID-[1-9]\d*(?:\s*,\s*FID-[1-9]\d*)*$/u;
const adrListPattern = /^ADR-\d{3}(?:\s*,\s*ADR-\d{3})*$/u;

function fieldValues(body, field) {
  const pattern = new RegExp(`^\\s*${field}:\\s*(.*?)\\s*$`, 'gimu');
  return [...body.matchAll(pattern)].map((match) => match[1]);
}

export function validatePullRequestMetadata(body) {
  if (typeof body !== 'string') throw new Error('Pull request body is required.');

  const jiraValues = fieldValues(body, 'Jira');
  if (jiraValues.length !== 1) {
    throw new Error('Pull request body must contain exactly one Jira: field.');
  }
  if (!jiraListPattern.test(jiraValues[0])) {
    throw new Error('Jira: must contain one or more comma-separated FID issue keys.');
  }

  const adrValues = fieldValues(body, 'ADR');
  if (adrValues.length !== 1) {
    throw new Error('Pull request body must contain exactly one ADR: field.');
  }
  if (adrValues[0] !== 'N/A' && !adrListPattern.test(adrValues[0])) {
    throw new Error('ADR: must be N/A or one or more comma-separated ADR identifiers.');
  }
}

export async function validatePullRequestEvent(eventPath) {
  if (!eventPath) throw new Error('GitHub event payload path is required.');
  const event = JSON.parse(await readFile(eventPath, 'utf8'));
  validatePullRequestMetadata(event.pull_request?.body);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await validatePullRequestEvent(process.argv[2]);
    console.log('Pull request metadata checked.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Pull request metadata check failed.');
    process.exitCode = 1;
  }
}
