import test from 'node:test';
import assert from 'node:assert/strict';
import { groupWebsitesByFolder, parseCollapsed, parseCollapsedFolders, toggleFolder, toggleGroup } from '../ui/src/lib/side-groups.ts';

test('the sidebar remembers only its own groups as folded', () => {
  assert.deepEqual([...parseCollapsed('social,websites')], ['social', 'websites']);
  assert.deepEqual([...parseCollapsed(null)], []);
  assert.deepEqual([...parseCollapsed('media,library,,<b>')], ['media']);
});

test('a group folds and opens again', () => {
  const folded = toggleGroup(new Set(), 'websites');
  assert.deepEqual([...folded], ['websites']);
  assert.deepEqual([...toggleGroup(folded, 'websites')], []);
  assert.deepEqual([...toggleGroup(folded, 'social')].sort(), ['social', 'websites']);
});

test('websites group alphabetically by folder with unfiled websites preserved in order', () => {
  const sites = [
    { id: '1', name: 'Beta', folder: 'Tech' },
    { id: '2', name: 'Loose One', folder: null },
    { id: '3', name: 'Alpha', folder: 'design' },
    { id: '4', name: 'Gamma', folder: 'Tech' },
    { id: '5', name: 'Loose Two', folder: '   ' },
  ];
  const grouped = groupWebsitesByFolder(sites);
  assert.deepEqual(grouped.folders.map(f => [f.name, f.sources.map(s => s.id)]), [
    ['design', ['3']],
    ['Tech', ['1', '4']],
  ]);
  assert.deepEqual(grouped.unfiled.map(s => s.id), ['2', '5']);
});

test('folded website folders parse safely and toggle independently', () => {
  assert.deepEqual([...parseCollapsedFolders(null)], []);
  assert.deepEqual([...parseCollapsedFolders('not-json')], []);
  assert.deepEqual([...parseCollapsedFolders('["Tech", 42, "", "Design"]')], ['Tech', 'Design']);
  const folded = toggleFolder(new Set(), 'Tech');
  assert.deepEqual([...folded], ['Tech']);
  assert.deepEqual([...toggleFolder(folded, 'Tech')], []);
  assert.deepEqual([...toggleFolder(folded, 'Design')].sort(), ['Design', 'Tech']);
});
