import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collectCurrentSurface, diffCompatibility } from '../scripts/check-compatibility.mjs';

const baseline = JSON.parse(readFileSync(new URL('./fixtures/contract-v1-baseline.json', import.meta.url), 'utf8'));

test('current HTTP /api/v1 contract, CAPABILITIES, ERROR_CODES, and MCP tools are backwards-compatible with v1 baseline', async () => {
  const current = await collectCurrentSurface();
  const diff = diffCompatibility(baseline, current);
  assert.deepEqual(
    diff.breaking,
    [],
    `Breaking contract change detected against v1 baseline (${baseline.contractVersion}). Existing native clients or external MCP agents would break:\n${diff.breaking.map(item => `  - ${item}`).join('\n')}`,
  );
});

test('compatibility guard catches breaking HTTP, capability, error-code, and MCP changes while allowing additive ones', () => {
  const base = {
    formatVersion: 1,
    contractVersion: '1.0.0',
    capabilities: ['changes', 'error-codes'],
    errorCodes: ['invalid_request', 'not_found'],
    schemas: {
      Item: {
        type: ['object'],
        required: ['id', 'title'],
        properties: {
          id: { type: ['string'] },
          title: { type: ['string'] },
          summary: { type: ['string'] },
        },
      },
    },
    http: {
      'GET /items': {
        parameters: { 'query:limit': { required: false, schema: { type: ['integer'] } } },
        responses: {
          200: { contentTypes: ['application/json'], schema: { type: ['object'], required: ['items'], properties: { items: { type: ['array'], items: { $ref: 'Item' } } } } },
        },
      },
      'PATCH /items/{id}': {
        parameters: { 'path:id': { required: true, schema: { type: ['string'] } } },
        requestRequired: true,
        requestBody: { type: ['object'], properties: { read: { type: ['boolean'] }, kind: { type: ['string'], enum: ['a', 'b'] } } },
        responses: { 200: { contentTypes: ['application/json'], schema: { $ref: 'Item' } } },
      },
    },
    mcp: {
      fn_internet_items_list: {
        inputSchema: { type: ['object'], properties: { limit: { type: ['integer'] } } },
      },
    },
  };

  // Purely additive changes must pass with zero breaking findings.
  const additive = structuredClone(base);
  additive.contractVersion = '1.1.0';
  additive.capabilities.push('items.comments');
  additive.errorCodes.push('cursor_expired');
  additive.schemas.Item.properties.commentsUrl = { type: ['string'] };
  additive.http['PATCH /items/{id}'].requestBody.properties.at = { type: ['string'] };
  additive.http['GET /health'] = { parameters: {}, responses: { 200: { contentTypes: ['application/json'] } } };
  additive.mcp.fn_internet_items_list.inputSchema.properties.unread = { type: ['boolean'] };
  additive.mcp.fn_internet_new_tool = { inputSchema: { type: ['object'] } };
  const okDiff = diffCompatibility(base, additive);
  assert.deepEqual(okDiff.breaking, []);
  assert.ok(okDiff.additive.length >= 6);

  // Breaking changes across every surface must be flagged.
  const broken = structuredClone(base);
  broken.capabilities = ['changes']; // removed error-codes
  broken.errorCodes = ['invalid_request']; // removed not_found
  delete broken.schemas.Item.properties.summary; // removed response field
  broken.schemas.Item.required = ['id']; // title no longer required
  broken.schemas.Item.properties.id = { type: ['null', 'string'] }; // newly nullable response field
  broken.http['GET /items'].parameters['query:limit'].required = true; // newly required param
  broken.http['PATCH /items/{id}'].requestBody.required = ['read']; // newly required body field
  broken.http['PATCH /items/{id}'].requestBody.properties.kind.enum = ['a']; // narrowed enum
  broken.mcp.fn_internet_items_list.inputSchema.required = ['limit']; // newly required MCP input
  const badDiff = diffCompatibility(base, broken);
  assert.ok(badDiff.breaking.some(m => m.includes('CAPABILITIES: removed "error-codes"')));
  assert.ok(badDiff.breaking.some(m => m.includes('ERROR_CODES: removed "not_found"')));
  assert.ok(badDiff.breaking.some(m => m.includes('summary: removed response field')));
  assert.ok(badDiff.breaking.some(m => m.includes('title: was always required in responses')));
  assert.ok(badDiff.breaking.some(m => m.includes('response type widened/changed')));
  assert.ok(badDiff.breaking.some(m => m.includes('query:limit: became newly required')));
  assert.ok(badDiff.breaking.some(m => m.includes('read: became a newly required request field')));
  assert.ok(badDiff.breaking.some(m => m.includes('removed accepted enum value "b"')));
  assert.ok(badDiff.breaking.some(m => m.includes('MCP fn_internet_items_list input.limit: became a newly required')));

  // Removing a route or MCP tool must be flagged.
  const removed = structuredClone(base);
  delete removed.http['GET /items'];
  delete removed.mcp.fn_internet_items_list;
  const removedDiff = diffCompatibility(base, removed);
  assert.ok(removedDiff.breaking.some(m => m.includes('HTTP GET /items: route was removed')));
  assert.ok(removedDiff.breaking.some(m => m.includes('MCP tool "fn_internet_items_list": removed or renamed')));
});
