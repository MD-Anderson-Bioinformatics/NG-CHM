import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pdf = readFileSync(new URL('../../NGCHM/WebContent/javascript/PdfGenerator.js', import.meta.url), 'utf8');
const detail = readFileSync(new URL('../../NGCHM/WebContent/javascript/DetailHeatMapDisplay.js', import.meta.url), 'utf8');
const drawSource = pdf.slice(pdf.indexOf('    function drawDetailLabels('), pdf.indexOf('\n  // Return fontsize of smallest visible labels'));
const producerSource = detail.slice(detail.indexOf('  function setCovariateLabelText('), detail.indexOf('\n  /************************************************************************************************', detail.indexOf('  function setCovariateLabelText(')));
// Evaluate the production drawing function with positions stubbed; capture the actual jsPDF boundary.
const context = { calcRowLabelPosn: () => ({x: 1, y: 2}), calcColLabelPosn: () => ({x: 3, y: 4}) };
vm.createContext(context);
vm.runInContext(producerSource + '\n' + drawSource.replace(/\n  }\s*$/, ''), context);

function node(axis) {
  let text = '';
  return { dataset: {axis}, set textContent(value) { text = value; }, get textContent() { return text; }, get innerHTML() { return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); } };
}

test('detail PDF passes literal visible covariate labels in both orientations on fresh and reused nodes', () => {
  const row = node('RowCovar'), col = node('ColumnCovar');
  const calls = [];
  const doc = {setFontSize() {}, text(...args) { calls.push(args); }};
  const map = {labelElements: {row: {div: row}, col: {div: col}}, rowClassLabelFont: 10, colClassLabelFont: 10};
  for (const [label, value] of [[row, 'A < B & C > D'], [col, 'ordinary']]) context.setCovariateLabelText(label, value, value);
  context.drawDetailLabels(doc, map, {labelFontSize: 10});
  assert.deepEqual(calls.map(c => c[2]), ['ordinary', 'A < B & C > D']);
  assert.equal(calls[1][4], 270);
  calls.length = 0;
  for (const [label, value] of [[row, 'ordinary'], [col, 'X < Y & Z > Q']]) context.setCovariateLabelText(label, value, value);
  context.drawDetailLabels(doc, map, {labelFontSize: 10});
  assert.deepEqual(calls.map(c => c[2]), ['X < Y & Z > Q', 'ordinary']);
  assert.equal(calls[1][4], 270);
});
