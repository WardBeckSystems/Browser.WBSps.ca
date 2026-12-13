/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * Tests the names on the two-row screens of the BROWSER rack (web/screen-name.ts).
 * Run: `node --test Browser.WBSps.ca/test/screen-name.test.mjs` (Node 22.18 or newer reads the .ts file).
 *
 * Why: XTM.WBSps.ca#83, the SOURCE screen showed "WARD-BEC / K MASTER".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortFlowName, screenLines } from '../web/screen-name.ts';

test('the master flow shows as MASTER BUS, in whole words', () => {
  const name = shortFlowName('Ward-Beck Master Bus (Float32 5.1)').toUpperCase();
  assert.equal(name, 'MASTER BUS');
  assert.deepEqual(screenLines(name, 8), ['MASTER', 'BUS']);
});

test('brand, format and FLOW go; the model stays', () => {
  assert.equal(shortFlowName('Ward-Beck POD-33 Precision Tone Flow (Float32 5.1)'), 'POD-33 Precision Tone');
  assert.equal(shortFlowName('WBS 8-Channel Diagonal'), '8-Channel Diagonal');
  assert.equal(shortFlowName('wbs-flow-browser-mic'), 'wbs-flow-browser-mic');
  assert.equal(shortFlowName('(only brackets)'), '(only brackets)');
});

test('a long first word breaks after its hyphen, never mid-word', () => {
  assert.deepEqual(screenLines('WARD-BECK MASTER', 8), ['WARD-', 'BECK MASTER']);
  assert.deepEqual(screenLines('POD-33 PRECISION TONE', 8), ['POD-33', 'PRECISION TONE']);
});

test('short text is one line; a word without a break is cut', () => {
  assert.deepEqual(screenLines('MASTER', 8), ['MASTER', '']);
  assert.deepEqual(screenLines('ABCDEFGHIJ', 8), ['ABCDEFGH', 'IJ']);
});
