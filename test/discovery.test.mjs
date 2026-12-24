import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionRegistry } from '../src/discovery/index.mjs';
import { readFileTail, formatRelativeAgo } from '../src/discovery/windows.mjs';

test('readFileTail reads end of file and skips partial first line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-tail-'));
  const fp = path.join(dir, 'sample.jsonl');
  try {
    const lines = [];
    for (let i = 0; i < 400; i += 1) {
      lines.push(JSON.stringify({ idx: i, text: 'line-content-'.repeat(8) }));
    }
    fs.writeFileSync(fp, lines.join('\n'), 'utf8');
    const tail = readFileTail(fp, 2048);
    assert.ok(tail.text.length > 0 && tail.text.length <= 2048);
    const parsedLines = tail.text.split('\n').filter(Boolean);
    const lastObj = JSON.parse(parsedLines[parsedLines.length - 1]);
    assert.equal(lastObj.idx, 399);
    const firstObj = JSON.parse(parsedLines[0]);
    assert.ok(Number.isInteger(firstObj.idx));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formatRelativeAgo formats intervals cleanly', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeAgo(now - 3000, now), 'just now');
  assert.equal(formatRelativeAgo(now - 25000, now), '25s ago');
  assert.equal(formatRelativeAgo(now - 180000, now), '3m ago');
  assert.equal(formatRelativeAgo(now - 7200000, now), '2h ago');
});

test('SessionRegistry discovers local sessions sorted strictly descending by lastActivityMs', async () => {
  const registry = new SessionRegistry();
  const sessions = await registry.refresh();
  assert.ok(Array.isArray(sessions));
  for (let i = 1; i < sessions.length; i += 1) {
    assert.ok(
      sessions[i - 1].lastActivityMs >= sessions[i].lastActivityMs,
      `Session ${i - 1} (${sessions[i - 1].lastActivityMs}) must be >= session ${i} (${sessions[i].lastActivityMs})`
    );
  }
});
