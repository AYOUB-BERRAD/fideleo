import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const contractPath = 'packages/contracts/openapi/v1.json';
const contractUrl = new URL(`../${contractPath}`, import.meta.url);
const httpMethods = new Set(['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace']);

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function decodePointerSegment(segment) {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~');
}

function resolveLocalReference(document, value) {
  let resolved = record(value);
  const visited = new Set();
  while (typeof resolved.$ref === 'string') {
    if (!resolved.$ref.startsWith('#/')) {
      throw new Error(`Unsupported external OpenAPI reference: ${resolved.$ref}.`);
    }
    if (visited.has(resolved.$ref)) {
      throw new Error(`Cyclic OpenAPI reference: ${resolved.$ref}.`);
    }
    visited.add(resolved.$ref);
    const reference = resolved.$ref;
    const target = reference
      .slice(2)
      .split('/')
      .map(decodePointerSegment)
      .reduce((current, segment) => record(current)[segment], document);
    if (target === undefined) throw new Error(`Unresolved OpenAPI reference: ${reference}.`);
    resolved = target;
    resolved = record(resolved);
  }
  return resolved;
}

function schemaTypes(schema) {
  if (Array.isArray(schema.type)) return new Set(schema.type);
  if (typeof schema.type === 'string') return new Set([schema.type]);
  return new Set();
}

function enumValues(schema) {
  if (Array.isArray(schema.enum)) return schema.enum;
  return Object.hasOwn(schema, 'const') ? [schema.const] : null;
}

function constraintTightened(baseline, candidate, minimumKey, maximumKey) {
  const oldMinimum = baseline[minimumKey];
  const newMinimum = candidate[minimumKey];
  if (
    typeof newMinimum === 'number' &&
    (typeof oldMinimum !== 'number' || newMinimum > oldMinimum)
  ) {
    return `${minimumKey} increased`;
  }
  const oldMaximum = baseline[maximumKey];
  const newMaximum = candidate[maximumKey];
  if (
    typeof newMaximum === 'number' &&
    (typeof oldMaximum !== 'number' || newMaximum < oldMaximum)
  ) {
    return `${maximumKey} decreased`;
  }
  return null;
}

function compareAlternatives(baseline, candidate, context) {
  const oldAlternatives = baseline.oneOf ?? baseline.anyOf;
  const newAlternatives = candidate.oneOf ?? candidate.anyOf;
  if (!Array.isArray(oldAlternatives) && !Array.isArray(newAlternatives)) return null;

  const oldSchemas = Array.isArray(oldAlternatives) ? oldAlternatives : [baseline];
  const newSchemas = Array.isArray(newAlternatives) ? newAlternatives : [candidate];
  const schemasToCheck = context.direction === 'input' ? oldSchemas : newSchemas;
  const compatibleSchemas = context.direction === 'input' ? newSchemas : oldSchemas;
  const failures = [];
  for (const schemaToCheck of schemasToCheck) {
    const compatible = compatibleSchemas.some((compatibleSchema) => {
      const oldSchema = context.direction === 'input' ? schemaToCheck : compatibleSchema;
      const newSchema = context.direction === 'input' ? compatibleSchema : schemaToCheck;
      return (
        compareSchemas(context.baselineDocument, context.candidateDocument, oldSchema, newSchema, {
          ...context,
          path: `${context.path} alternative`,
        }).length === 0
      );
    });
    if (!compatible) {
      failures.push(
        `${context.path}: ${
          context.direction === 'input'
            ? 'a supported schema alternative was removed'
            : 'a response schema alternative was added'
        }.`,
      );
    }
  }
  return failures;
}

function compareSchemas(
  baselineDocument,
  candidateDocument,
  baselineValue,
  candidateValue,
  context,
) {
  const baseline = resolveLocalReference(baselineDocument, baselineValue);
  const candidate = resolveLocalReference(candidateDocument, candidateValue);
  const nestedContext = { ...context, baselineDocument, candidateDocument };
  const alternativeFailures = compareAlternatives(baseline, candidate, nestedContext);
  if (alternativeFailures) return alternativeFailures;

  const failures = [];
  const oldTypes = schemaTypes(baseline);
  const newTypes = schemaTypes(candidate);
  if (context.direction === 'input') {
    if (
      oldTypes.size > 0 &&
      newTypes.size > 0 &&
      [...oldTypes].some((type) => !newTypes.has(type))
    ) {
      failures.push(`${context.path}: type changed incompatibly.`);
    } else if (oldTypes.size === 0 && newTypes.size > 0) {
      failures.push(`${context.path}: an input type constraint was added.`);
    }
  } else if (
    oldTypes.size > 0 &&
    (newTypes.size === 0 || [...newTypes].some((type) => !oldTypes.has(type)))
  ) {
    failures.push(`${context.path}: response type widened incompatibly.`);
  }

  if (
    candidate.format !== baseline.format &&
    (candidate.format !== undefined || context.direction === 'response')
  ) {
    failures.push(`${context.path}: format changed incompatibly.`);
  }

  const oldEnum = enumValues(baseline);
  const newEnum = enumValues(candidate);
  if (context.direction === 'input') {
    if (oldEnum && newEnum && oldEnum.some((value) => !newEnum.includes(value))) {
      failures.push(`${context.path}: enum values were removed.`);
    } else if (!oldEnum && newEnum) {
      failures.push(`${context.path}: an input enum constraint was added.`);
    }
  } else if (oldEnum && newEnum && newEnum.some((value) => !oldEnum.includes(value))) {
    failures.push(`${context.path}: response enum values were added.`);
  } else if (oldEnum && !newEnum) {
    failures.push(`${context.path}: response enum constraint was removed.`);
  }

  const oldProperties = record(baseline.properties);
  const newProperties = record(candidate.properties);
  for (const [property, oldPropertySchema] of Object.entries(oldProperties)) {
    if (!Object.hasOwn(newProperties, property)) {
      failures.push(`${context.path}.${property}: property was removed.`);
      continue;
    }
    failures.push(
      ...compareSchemas(
        baselineDocument,
        candidateDocument,
        oldPropertySchema,
        newProperties[property],
        { ...context, path: `${context.path}.${property}` },
      ),
    );
  }

  const oldRequired = new Set(Array.isArray(baseline.required) ? baseline.required : []);
  const newRequired = new Set(Array.isArray(candidate.required) ? candidate.required : []);
  const incompatibleRequired =
    context.direction === 'input'
      ? [...newRequired].filter((property) => !oldRequired.has(property))
      : [...oldRequired].filter((property) => !newRequired.has(property));
  for (const property of incompatibleRequired) {
    failures.push(
      `${context.path}.${property}: property became ${context.direction === 'input' ? 'required' : 'optional'}.`,
    );
  }

  if (baseline.items && !candidate.items) {
    failures.push(`${context.path}: array item schema was removed.`);
  } else if (baseline.items && candidate.items) {
    failures.push(
      ...compareSchemas(baselineDocument, candidateDocument, baseline.items, candidate.items, {
        ...context,
        path: `${context.path}[]`,
      }),
    );
  }

  if (context.direction === 'input') {
    if (baseline.additionalProperties !== false && candidate.additionalProperties === false) {
      failures.push(`${context.path}: additional input properties are no longer accepted.`);
    }
    for (const [minimum, maximum] of [
      ['minLength', 'maxLength'],
      ['minimum', 'maximum'],
      ['minItems', 'maxItems'],
      ['minProperties', 'maxProperties'],
    ]) {
      const tightened = constraintTightened(baseline, candidate, minimum, maximum);
      if (tightened) failures.push(`${context.path}: ${tightened}.`);
    }
    if (candidate.pattern !== undefined && candidate.pattern !== baseline.pattern) {
      failures.push(`${context.path}: input pattern was added or changed.`);
    }
  }

  return failures;
}

function operationParameters(document, pathItem, operation) {
  return [
    ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
    ...(Array.isArray(operation.parameters) ? operation.parameters : []),
  ].map((parameter) => resolveLocalReference(document, parameter));
}

function compareParameters(
  baselineDocument,
  candidateDocument,
  oldPathItem,
  newPathItem,
  oldOperation,
  newOperation,
  path,
) {
  const failures = [];
  const oldParameters = new Map(
    operationParameters(baselineDocument, oldPathItem, oldOperation).map((parameter) => [
      `${parameter.in}:${parameter.name}`,
      parameter,
    ]),
  );
  const newParameters = new Map(
    operationParameters(candidateDocument, newPathItem, newOperation).map((parameter) => [
      `${parameter.in}:${parameter.name}`,
      parameter,
    ]),
  );

  for (const [key, parameter] of newParameters) {
    const baselineParameter = oldParameters.get(key);
    if (!baselineParameter) {
      if (parameter.required === true)
        failures.push(`${path} parameter ${key}: required parameter added.`);
      continue;
    }
    if (baselineParameter.required !== true && parameter.required === true) {
      failures.push(`${path} parameter ${key}: optional parameter became required.`);
    }
    failures.push(
      ...compareSchemas(
        baselineDocument,
        candidateDocument,
        baselineParameter.schema,
        parameter.schema,
        { direction: 'input', path: `${path} parameter ${key}` },
      ),
    );
  }
  return failures;
}

function compareRequestBodies(
  baselineDocument,
  candidateDocument,
  oldOperation,
  newOperation,
  path,
) {
  const oldBody = oldOperation.requestBody
    ? resolveLocalReference(baselineDocument, oldOperation.requestBody)
    : null;
  const newBody = newOperation.requestBody
    ? resolveLocalReference(candidateDocument, newOperation.requestBody)
    : null;
  if (!oldBody) {
    return newBody?.required === true ? [`${path}: required request body was added.`] : [];
  }
  if (!newBody) return [`${path}: request body was removed.`];

  const failures = [];
  if (oldBody.required !== true && newBody.required === true) {
    failures.push(`${path}: optional request body became required.`);
  }
  for (const [mediaType, oldMedia] of Object.entries(record(oldBody.content))) {
    const newMedia = record(newBody.content)[mediaType];
    if (!newMedia) {
      failures.push(`${path}: request media type ${mediaType} was removed.`);
      continue;
    }
    failures.push(
      ...compareSchemas(
        baselineDocument,
        candidateDocument,
        record(oldMedia).schema,
        record(newMedia).schema,
        { direction: 'input', path: `${path} request ${mediaType}` },
      ),
    );
  }
  return failures;
}

function compareResponses(baselineDocument, candidateDocument, oldOperation, newOperation, path) {
  const failures = [];
  const oldResponses = record(oldOperation.responses);
  const newResponses = record(newOperation.responses);
  for (const [status, oldResponseValue] of Object.entries(oldResponses)) {
    if (!Object.hasOwn(newResponses, status)) {
      failures.push(`${path}: response status ${status} was removed.`);
      continue;
    }
    const oldResponse = resolveLocalReference(baselineDocument, oldResponseValue);
    const newResponse = resolveLocalReference(candidateDocument, newResponses[status]);
    for (const [header, oldHeader] of Object.entries(record(oldResponse.headers))) {
      const newHeader = record(newResponse.headers)[header];
      if (!newHeader) {
        failures.push(`${path} response ${status}: header ${header} was removed.`);
        continue;
      }
      failures.push(
        ...compareSchemas(
          baselineDocument,
          candidateDocument,
          record(oldHeader).schema,
          record(newHeader).schema,
          { direction: 'response', path: `${path} response ${status} header ${header}` },
        ),
      );
    }
    for (const [mediaType, oldMedia] of Object.entries(record(oldResponse.content))) {
      const newMedia = record(newResponse.content)[mediaType];
      if (!newMedia) {
        failures.push(`${path} response ${status}: media type ${mediaType} was removed.`);
        continue;
      }
      const schemaFailures = compareSchemas(
        baselineDocument,
        candidateDocument,
        record(oldMedia).schema,
        record(newMedia).schema,
        { direction: 'response', path: `${path} response ${status} ${mediaType}` },
      );
      const oldCodes = Array.isArray(oldResponse['x-fideleo-error-codes'])
        ? oldResponse['x-fideleo-error-codes']
        : [];
      const newCodes = Array.isArray(newResponse['x-fideleo-error-codes'])
        ? newResponse['x-fideleo-error-codes']
        : [];
      const declaredCodesUnchanged =
        oldCodes.length === newCodes.length && oldCodes.every((code) => newCodes.includes(code));
      const oldCodesRetained = oldCodes.every((code) => newCodes.includes(code));
      const addedCodes = newCodes.filter((code) => !oldCodes.includes(code));
      const problemSchema = resolveLocalReference(candidateDocument, record(newMedia).schema);
      const problemCodeSchema = resolveLocalReference(
        candidateDocument,
        record(problemSchema.properties).code,
      );
      const problemCodeValues = enumValues(problemCodeSchema) ?? [];
      const problemCodeStatuses = record(problemCodeSchema['x-fideleo-statuses']);
      const declaredCodeAdditionCompatible =
        oldCodesRetained &&
        addedCodes.length > 0 &&
        addedCodes.every(
          (code) =>
            problemCodeValues.includes(code) &&
            Array.isArray(problemCodeStatuses[code]) &&
            problemCodeStatuses[code].includes(Number(status)),
        );
      failures.push(
        ...schemaFailures.filter(
          (failure) =>
            !(
              mediaType === 'application/problem+json' &&
              (declaredCodesUnchanged || declaredCodeAdditionCompatible) &&
              failure ===
                `${path} response ${status} ${mediaType}.code: response enum values were added.`
            ),
        ),
      );
    }
  }
  return failures;
}

export function findBreakingChanges(baselineDocument, candidateDocument) {
  const failures = [];
  const oldPaths = record(baselineDocument.paths);
  const newPaths = record(candidateDocument.paths);
  for (const [path, oldPathValue] of Object.entries(oldPaths)) {
    if (!Object.hasOwn(newPaths, path)) {
      failures.push(`${path}: endpoint was removed.`);
      continue;
    }
    const oldPathItem = resolveLocalReference(baselineDocument, oldPathValue);
    const newPathItem = resolveLocalReference(candidateDocument, newPaths[path]);
    for (const [method, oldOperationValue] of Object.entries(oldPathItem)) {
      if (!httpMethods.has(method)) continue;
      if (!Object.hasOwn(newPathItem, method)) {
        failures.push(`${method.toUpperCase()} ${path}: operation was removed.`);
        continue;
      }
      const oldOperation = record(oldOperationValue);
      const newOperation = record(newPathItem[method]);
      const operationPath = `${method.toUpperCase()} ${path}`;
      failures.push(
        ...compareParameters(
          baselineDocument,
          candidateDocument,
          oldPathItem,
          newPathItem,
          oldOperation,
          newOperation,
          operationPath,
        ),
        ...compareRequestBodies(
          baselineDocument,
          candidateDocument,
          oldOperation,
          newOperation,
          operationPath,
        ),
        ...compareResponses(
          baselineDocument,
          candidateDocument,
          oldOperation,
          newOperation,
          operationPath,
        ),
      );
    }
  }
  return [...new Set(failures)];
}

export function assertOpenApiCompatible(baselineDocument, candidateDocument) {
  const failures = findBreakingChanges(baselineDocument, candidateDocument);
  if (failures.length > 0) {
    throw new Error(`Breaking OpenAPI v1 changes detected:\n- ${failures.join('\n- ')}`);
  }
}

export function validateOpenApiDocument(document) {
  if (document.openapi !== '3.1.0' || document.servers?.[0]?.url !== '/v1') {
    throw new Error('OpenAPI must use version 3.1.0 and the /v1 server prefix.');
  }

  const paths = Object.keys(record(document.paths));
  const expectedPaths = [
    '/auth/customer/exchange',
    '/auth/customer/recovery',
    '/auth/customer/refresh',
    '/auth/session/revocation',
    '/customer/session',
    '/health/live',
    '/health/ready',
    '/business/qr-resolutions',
    '/me/memberships',
    '/me/qr-tokens',
    '/me/memberships/{membershipId}/consents',
    '/me/memberships/{membershipId}/consents/{channel}',
    '/me/memberships/{membershipId}/closure',
    '/tenants',
    '/tenants/{tenantId}/memberships',
    '/tenants/{tenantId}/memberships/{membershipId}',
    '/tenants/{tenantId}/memberships/{membershipId}/activation',
    '/tenants/{tenantId}/memberships/{membershipId}/suspension',
    '/tenants/{tenantId}/suspension',
    '/tenants/{tenantId}/stores',
    '/tenants/{tenantId}/stores/{storeId}',
  ];
  if (expectedPaths.some((item) => !paths.includes(item))) {
    throw new Error('OpenAPI must retain the implemented FID-19 through FID-25 surface.');
  }

  if (document.components?.securitySchemes?.workOsBearer?.scheme !== 'bearer') {
    throw new Error('FID-21 protected routes must declare WorkOS bearer authentication.');
  }

  for (const [path, pathItem] of Object.entries(record(document.paths))) {
    for (const [method, operation] of Object.entries(record(pathItem))) {
      if (!httpMethods.has(method)) continue;
      const value = record(operation);
      if (value['x-fideleo-public'] === true) {
        if (!Array.isArray(value.security) || value.security.length !== 0) {
          throw new Error(
            `Explicit public route ${method.toUpperCase()} ${path} must declare security: [].`,
          );
        }
        continue;
      }
      const posMachineSecurity = value.security?.some(
        (entry) =>
          Object.hasOwn(entry, 'posWebhookTimestamp') &&
          Object.hasOwn(entry, 'posWebhookSignature') &&
          Object.keys(entry).length === 2,
      );
      if (value['x-fideleo-audience'] === 'machine-pos' && posMachineSecurity) {
        continue;
      }
      if (!value.security?.some((entry) => Object.hasOwn(entry, 'workOsBearer'))) {
        throw new Error(
          `Route ${method.toUpperCase()} ${path} is neither explicitly public nor WorkOS protected.`,
        );
      }
      if (
        (path.includes('/memberships') || path.includes('/qr-')) &&
        !['customer', 'staff'].includes(value['x-fideleo-audience'])
      ) {
        throw new Error(
          `Membership route ${method.toUpperCase()} ${path} must declare its bearer audience.`,
        );
      }
    }
  }
}

async function documentAtGitRef(reference) {
  const { stdout } = await execFileAsync('git', ['show', `${reference}:${contractPath}`], {
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

export async function runOpenApiCheck(baselineReference) {
  const document = JSON.parse(await readFile(contractUrl, 'utf8'));
  validateOpenApiDocument(document);
  if (baselineReference)
    assertOpenApiCompatible(await documentAtGitRef(baselineReference), document);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baselineIndex = process.argv.indexOf('--baseline');
  const baselineReference = baselineIndex >= 0 ? process.argv[baselineIndex + 1] : undefined;
  if (baselineIndex >= 0 && !baselineReference) throw new Error('--baseline requires a Git ref.');
  await runOpenApiCheck(baselineReference);
  console.log(
    baselineReference
      ? `OpenAPI contract checked against ${baselineReference}.`
      : 'OpenAPI contract checked.',
  );
}
