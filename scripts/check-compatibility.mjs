#!/usr/bin/env node
// Checks that the current HTTP API contract (server-assets/openapi.json), CAPABILITIES, ERROR_CODES,
// and MCP tool surface (fn-internet-mcp) remain backwards-compatible with the frozen v1 baseline.
//
// Within /api/v1 and MCP v1, changes may only grow additively so existing native clients and external
// MCP agents never break when a user upgrades their fn internet server.
//
//   node scripts/check-compatibility.mjs                   check current surface against baseline
//   node scripts/check-compatibility.mjs --json            machine-readable report
//   node scripts/check-compatibility.mjs --update-baseline ratchet baseline forward (refuses breaks)
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

const HTTP_VERBS = ['get', 'post', 'put', 'patch', 'delete'];
const DEFAULT_SPEC_PATH = fileURLToPath(new URL('../server-assets/openapi.json', import.meta.url));
const DEFAULT_BASELINE_PATH = fileURLToPath(new URL('../test/fixtures/contract-v1-baseline.json', import.meta.url));

function resolveDocRef(schema, spec, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return { type: 'object' };
    const nextSeen = new Set(seen);
    nextSeen.add(schema.$ref);
    const target = schema.$ref.replace(/^#\//, '').split('/').reduce((node, key) => node?.[key], spec);
    return target ? resolveDocRef(target, spec, nextSeen) : undefined;
  }
  return schema;
}

/**
 * Produces a compact, deterministic schema snapshot while keeping local `#/components/schemas/*`
 * references intact so the baseline stays small and readable in git diffs.
 */
export function normalizeSchema(raw, spec, depth = 0) {
  if (!raw || typeof raw !== 'object') return null;
  if (depth > 8) return { recursive: true };
  if (typeof raw.$ref === 'string') {
    if (raw.$ref.startsWith('#/components/schemas/')) {
      return { $ref: raw.$ref.slice('#/components/schemas/'.length) };
    }
    const target = resolveDocRef(raw, spec);
    return target ? normalizeSchema(target, spec, depth + 1) : { missingRef: raw.$ref };
  }
  const out = {};
  if (raw.type !== undefined) {
    out.type = Array.isArray(raw.type) ? [...new Set(raw.type)].sort() : [raw.type];
  }
  if ('const' in raw) out.const = raw.const;
  if (Array.isArray(raw.enum)) out.enum = [...raw.enum];
  if (Array.isArray(raw.required) && raw.required.length) {
    out.required = [...new Set(raw.required)].sort();
  }
  if (raw.properties && typeof raw.properties === 'object') {
    const props = {};
    for (const key of Object.keys(raw.properties).sort()) {
      props[key] = normalizeSchema(raw.properties[key], spec, depth + 1);
    }
    out.properties = props;
  }
  if (raw.items && typeof raw.items === 'object') {
    out.items = normalizeSchema(raw.items, spec, depth + 1);
  }
  if (raw.additionalProperties === false) out.additionalProperties = false;
  else if (raw.additionalProperties && typeof raw.additionalProperties === 'object') {
    out.additionalProperties = normalizeSchema(raw.additionalProperties, spec, depth + 1);
  }
  for (const branch of ['allOf', 'oneOf', 'anyOf']) {
    if (Array.isArray(raw[branch]) && raw[branch].length) {
      out[branch] = raw[branch].map(part => normalizeSchema(part, spec, depth + 1));
    }
  }
  return out;
}

export function extractSurface({ spec, capabilities, errorCodes, mcpTools }) {
  const schemas = {};
  for (const name of Object.keys(spec.components?.schemas ?? {}).sort()) {
    schemas[name] = normalizeSchema(spec.components.schemas[name], spec);
  }

  const http = {};
  for (const path of Object.keys(spec.paths ?? {}).sort()) {
    const pathItem = spec.paths[path] ?? {};
    for (const verb of HTTP_VERBS) {
      const op = pathItem[verb];
      if (!op) continue;
      const routeKey = `${verb.toUpperCase()} ${path}`;
      const parameters = {};
      for (const rawParam of [...(pathItem.parameters ?? []), ...(op.parameters ?? [])]) {
        const param = resolveDocRef(rawParam, spec);
        if (!param?.name || !param?.in) continue;
        const paramKey = `${param.in}:${param.name}`;
        parameters[paramKey] = {
          required: Boolean(param.required),
          schema: normalizeSchema(param.schema, spec),
        };
      }
      const reqJson = op.requestBody?.content?.['application/json']?.schema;
      const responses = {};
      for (const status of Object.keys(op.responses ?? {}).sort()) {
        const resp = resolveDocRef(op.responses[status], spec);
        const contentTypes = Object.keys(resp?.content ?? {}).sort();
        const jsonSchema = resp?.content?.['application/json']?.schema;
        responses[status] = {
          contentTypes,
          ...(jsonSchema ? { schema: normalizeSchema(jsonSchema, spec) } : {}),
        };
      }
      http[routeKey] = {
        parameters: Object.fromEntries(Object.keys(parameters).sort().map(k => [k, parameters[k]])),
        ...(reqJson ? { requestBody: normalizeSchema(reqJson, spec), requestRequired: Boolean(op.requestBody?.required) } : {}),
        responses,
      };
    }
  }

  const mcp = {};
  for (const tool of [...mcpTools].sort((a, b) => a.name.localeCompare(b.name))) {
    mcp[tool.name] = {
      inputSchema: normalizeSchema(tool.inputSchema ?? { type: 'object' }, {}),
    };
  }

  return {
    formatVersion: 1,
    contractVersion: spec.info?.version ?? 'unknown',
    capabilities: [...capabilities],
    errorCodes: [...errorCodes],
    schemas,
    http,
    mcp,
  };
}

function expandSchema(node, schemas, seen = new Set()) {
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string') {
    if (seen.has(node.$ref)) return { recursive: true };
    const next = new Set(seen);
    next.add(node.$ref);
    const target = schemas?.[node.$ref];
    return target ? expandSchema(target, schemas, next) : null;
  }
  if (Array.isArray(node.allOf) && node.allOf.length) {
    const mergedProps = { ...(node.properties ?? {}) };
    const mergedReq = new Set(node.required ?? []);
    let mergedType = node.type;
    for (const part of node.allOf) {
      const expanded = expandSchema(part, schemas, seen);
      if (expanded?.properties) Object.assign(mergedProps, expanded.properties);
      for (const req of expanded?.required ?? []) mergedReq.add(req);
      if (!mergedType && expanded?.type) mergedType = expanded.type;
    }
    return {
      ...node,
      ...(mergedType ? { type: mergedType } : {}),
      ...(Object.keys(mergedProps).length ? { properties: mergedProps } : {}),
      ...(mergedReq.size ? { required: [...mergedReq].sort() } : {}),
    };
  }
  return node;
}

function typesCompatibleForRequest(baseTypes, curTypes) {
  if (!baseTypes || !curTypes) return true;
  return baseTypes.every(t => curTypes.includes(t) || (t === 'integer' && curTypes.includes('number')));
}

function typesCompatibleForResponse(baseTypes, curTypes) {
  if (!baseTypes || !curTypes) return true;
  return curTypes.every(t => baseTypes.includes(t) || (t === 'integer' && baseTypes.includes('number')));
}

function diffRequestSchema(rawBase, rawCur, ctx, path, out, depth = 0) {
  if (!rawBase || depth > 8) return;
  const base = expandSchema(rawBase, ctx.baseSchemas);
  const cur = expandSchema(rawCur, ctx.curSchemas);
  if (!base || base.recursive) return;
  if (!cur) {
    out.breaking.push(`${path}: request schema was removed; clients sending the documented body may be rejected.`);
    return;
  }
  if (cur.recursive) return;

  if (!typesCompatibleForRequest(base.type, cur.type)) {
    out.breaking.push(`${path}: accepted request type changed from ${JSON.stringify(base.type)} to ${JSON.stringify(cur.type)}.`);
  }
  if (Array.isArray(base.enum) && Array.isArray(cur.enum)) {
    for (const value of base.enum) {
      if (!cur.enum.includes(value)) {
        out.breaking.push(`${path}: removed accepted enum value ${JSON.stringify(value)} from request schema.`);
      }
    }
  }
  const baseReq = new Set(base.required ?? []);
  const curReq = new Set(cur.required ?? []);
  for (const field of curReq) {
    if (!baseReq.has(field)) {
      out.breaking.push(`${path}.${field}: became a newly required request field; older clients do not send it.`);
    }
  }
  const baseProps = base.properties ?? {};
  const curProps = cur.properties ?? {};
  for (const [field, fieldSchema] of Object.entries(baseProps)) {
    if (!(field in curProps)) {
      out.breaking.push(`${path}.${field}: removed accepted request field; server rejects unknown fields with 400.`);
    } else {
      diffRequestSchema(fieldSchema, curProps[field], ctx, `${path}.${field}`, out, depth + 1);
    }
  }
  for (const field of Object.keys(curProps)) {
    if (!(field in baseProps) && !curReq.has(field)) {
      out.additive.push(`${path}.${field}: added optional request field`);
    }
  }
  if (base.items && cur.items) {
    diffRequestSchema(base.items, cur.items, ctx, `${path}[]`, out, depth + 1);
  }
}

function diffResponseSchema(rawBase, rawCur, ctx, path, out, depth = 0) {
  if (!rawBase || depth > 8) return;
  const base = expandSchema(rawBase, ctx.baseSchemas);
  const cur = expandSchema(rawCur, ctx.curSchemas);
  if (!base || base.recursive) return;
  if (!cur) {
    out.breaking.push(`${path}: response schema was removed.`);
    return;
  }
  if (cur.recursive) return;

  if (!typesCompatibleForResponse(base.type, cur.type)) {
    out.breaking.push(`${path}: response type widened/changed from ${JSON.stringify(base.type)} to ${JSON.stringify(cur.type)}, which existing client decoders may reject.`);
  }
  if ('const' in base && base.const !== cur.const) {
    out.breaking.push(`${path}: constant response value changed from ${JSON.stringify(base.const)} to ${JSON.stringify(cur.const)}.`);
  }
  const baseReq = new Set(base.required ?? []);
  const curReq = new Set(cur.required ?? []);
  for (const field of baseReq) {
    if (!curReq.has(field)) {
      out.breaking.push(`${path}.${field}: was always required in responses and is now optional; existing clients expect it.`);
    }
  }
  const baseProps = base.properties ?? {};
  const curProps = cur.properties ?? {};
  for (const [field, fieldSchema] of Object.entries(baseProps)) {
    if (!(field in curProps)) {
      out.breaking.push(`${path}.${field}: removed response field; existing clients may read it.`);
    } else {
      diffResponseSchema(fieldSchema, curProps[field], ctx, `${path}.${field}`, out, depth + 1);
    }
  }
  for (const field of Object.keys(curProps)) {
    if (!(field in baseProps)) {
      out.additive.push(`${path}.${field}: added response field`);
    }
  }
  if (base.items && cur.items) {
    diffResponseSchema(base.items, cur.items, ctx, `${path}[]`, out, depth + 1);
  }
}

export function diffCompatibility(baseline, current) {
  const out = { breaking: [], additive: [] };
  const ctx = { baseSchemas: baseline.schemas ?? {}, curSchemas: current.schemas ?? {} };

  // 1. Capabilities
  const curCaps = new Set(current.capabilities);
  const baseCaps = new Set(baseline.capabilities);
  for (const cap of baseline.capabilities) {
    if (!curCaps.has(cap)) out.breaking.push(`CAPABILITIES: removed "${cap}". Within v1, capability names may only be added.`);
  }
  for (const cap of current.capabilities) {
    if (!baseCaps.has(cap)) out.additive.push(`CAPABILITIES: added "${cap}"`);
  }

  // 2. Error codes
  const curCodes = new Set(current.errorCodes);
  const baseCodes = new Set(baseline.errorCodes);
  for (const code of baseline.errorCodes) {
    if (!curCodes.has(code)) out.breaking.push(`ERROR_CODES: removed "${code}". Clients branch on stable error codes.`);
  }
  for (const code of current.errorCodes) {
    if (!baseCodes.has(code)) out.additive.push(`ERROR_CODES: added "${code}"`);
  }

  // 3. HTTP routes
  for (const [route, baseRoute] of Object.entries(baseline.http)) {
    const curRoute = current.http[route];
    if (!curRoute) {
      out.breaking.push(`HTTP ${route}: route was removed; existing clients calling it will break.`);
      continue;
    }
    for (const [paramKey, baseParam] of Object.entries(baseRoute.parameters)) {
      const curParam = curRoute.parameters[paramKey];
      if (!curParam) {
        out.breaking.push(`HTTP ${route} parameter ${paramKey}: removed accepted parameter.`);
        continue;
      }
      if (!baseParam.required && curParam.required) {
        out.breaking.push(`HTTP ${route} parameter ${paramKey}: became newly required.`);
      }
      diffRequestSchema(baseParam.schema, curParam.schema, ctx, `HTTP ${route} param(${paramKey})`, out);
    }
    for (const [paramKey, curParam] of Object.entries(curRoute.parameters)) {
      if (!(paramKey in baseRoute.parameters)) {
        if (curParam.required) {
          out.breaking.push(`HTTP ${route} parameter ${paramKey}: added as a new required parameter.`);
        } else {
          out.additive.push(`HTTP ${route} parameter ${paramKey}: added optional parameter`);
        }
      }
    }
    if (baseRoute.requestBody) {
      if (!baseRoute.requestRequired && curRoute.requestRequired) {
        out.breaking.push(`HTTP ${route}: request body became newly required.`);
      }
      diffRequestSchema(baseRoute.requestBody, curRoute.requestBody, ctx, `HTTP ${route} request`, out);
    } else if (curRoute.requestBody && curRoute.requestRequired) {
      out.breaking.push(`HTTP ${route}: added a newly required JSON request body.`);
    }
    for (const [status, baseResp] of Object.entries(baseRoute.responses)) {
      const curResp = curRoute.responses[status];
      if (!curResp) {
        if (status.startsWith('2')) {
          out.breaking.push(`HTTP ${route} response ${status}: removed success response status.`);
        }
        continue;
      }
      if (baseResp.schema) {
        diffResponseSchema(baseResp.schema, curResp.schema, ctx, `HTTP ${route} response(${status})`, out);
      }
    }
  }
  for (const route of Object.keys(current.http)) {
    if (!(route in baseline.http)) out.additive.push(`HTTP ${route}: added route`);
  }

  // 4. MCP tools
  for (const [toolName, baseTool] of Object.entries(baseline.mcp)) {
    const curTool = current.mcp[toolName];
    if (!curTool) {
      out.breaking.push(`MCP tool "${toolName}": removed or renamed; external MCP agents calling it will fail.`);
      continue;
    }
    diffRequestSchema(baseTool.inputSchema, curTool.inputSchema, { baseSchemas: {}, curSchemas: {} }, `MCP ${toolName} input`, out);
  }
  for (const toolName of Object.keys(current.mcp)) {
    if (!(toolName in baseline.mcp)) out.additive.push(`MCP tool "${toolName}": added tool`);
  }

  out.breaking = [...new Set(out.breaking)];
  out.additive = [...new Set(out.additive)];
  return out;
}

export async function collectCurrentSurface(specPath = DEFAULT_SPEC_PATH) {
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const [{ CAPABILITIES }, { ERROR_CODES }, { InternetService }, { Agent }, { createMcpServer }] = await Promise.all([
    import('../dist/adapters/web.js'),
    import('../dist/core/types.js'),
    import('../dist/core/service.js'),
    import('../dist/core/agent.js'),
    import('../dist/adapters/mcp.js'),
  ]);

  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fn-compat-')));
  const service = new InternetService(dir, []);
  const agent = new Agent(service, { runtimes: [] });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fn-internet-compat', version: '1.0.0' });
  try {
    await createMcpServer(service, agent).connect(theirs);
    await client.connect(ours);
    const { tools } = await client.listTools();
    return extractSurface({ spec, capabilities: CAPABILITIES, errorCodes: ERROR_CODES, mcpTools: tools });
  } finally {
    await client.close().catch(() => {});
    try { service.close(); } catch { /* closed by MCP server */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      spec: { type: 'string', default: DEFAULT_SPEC_PATH },
      baseline: { type: 'string', default: DEFAULT_BASELINE_PATH },
      'update-baseline': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  const current = await collectCurrentSurface(values.spec);
  let baseline = null;
  try {
    baseline = JSON.parse(readFileSync(values.baseline, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  if (!baseline || (values['update-baseline'] && values.force)) {
    if (!values['update-baseline']) {
      console.error(`Baseline not found at ${values.baseline}. Run with --update-baseline to create it.`);
      process.exit(1);
    }
    writeFileSync(values.baseline, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    if (values.json) console.log(JSON.stringify({ updated: true, contractVersion: current.contractVersion, routes: Object.keys(current.http).length, mcpTools: Object.keys(current.mcp).length }));
    else console.log(`Wrote v1 compatibility baseline (${current.contractVersion}: ${Object.keys(current.http).length} HTTP routes, ${Object.keys(current.mcp).length} MCP tools, ${current.capabilities.length} capabilities, ${current.errorCodes.length} error codes).`);
    return;
  }

  const diff = diffCompatibility(baseline, current);

  if (values['update-baseline']) {
    if (diff.breaking.length && !values.force) {
      console.error(`Refusing to update baseline with ${diff.breaking.length} breaking change(s):`);
      for (const item of diff.breaking) console.error(`  - ${item}`);
      console.error('Within /api/v1 and MCP v1, keep changes strictly additive (or pass --force only for an intentional major version break).');
      process.exit(1);
    }
    writeFileSync(values.baseline, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    console.log(`Updated v1 compatibility baseline to contract ${current.contractVersion} (${diff.additive.length} additive change(s) locked in).`);
    return;
  }

  if (values.json) {
    console.log(JSON.stringify({ ok: diff.breaking.length === 0, baselineVersion: baseline.contractVersion, currentVersion: current.contractVersion, ...diff }, null, 2));
  } else if (diff.breaking.length) {
    console.error(`FAIL: Found ${diff.breaking.length} breaking contract change(s) against v1 baseline (${baseline.contractVersion}):`);
    for (const item of diff.breaking) console.error(`  - ${item}`);
    console.error('\nWhy this failed: existing native clients and external MCP agents depend on /api/v1 and MCP tool shapes staying backwards-compatible. Make changes additive, advertise new optional features in CAPABILITIES, or introduce a new version prefix.');
  } else {
    console.log(`PASS: Current contract (${current.contractVersion}) is backwards-compatible with v1 baseline (${baseline.contractVersion}).`);
    console.log(`Checked ${Object.keys(baseline.http).length} HTTP routes, ${Object.keys(baseline.mcp).length} MCP tools, ${baseline.capabilities.length} capabilities, and ${baseline.errorCodes.length} error codes.`);
    if (diff.additive.length) {
      console.log(`Additive changes since baseline (${diff.additive.length}):`);
      for (const item of diff.additive.slice(0, 15)) console.log(`  + ${item}`);
      if (diff.additive.length > 15) console.log(`  + ...and ${diff.additive.length - 15} more`);
    }
  }

  process.exit(diff.breaking.length ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
