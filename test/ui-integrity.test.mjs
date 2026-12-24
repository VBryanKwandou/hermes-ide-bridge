import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config.mjs';

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(mjs|js|css|html|ps1|cmd)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const EMOJI_OR_DECOR_REGEX = /[\u2600-\u27BF\u25A0-\u25FF\u2190-\u21FF\u{1F300}-\u{1FAFF}]/u;
const FORBIDDEN_PLACEHOLDER_REGEX = /\b(TODO|FIXME|lorem ipsum|sample text|dummy data|coming soon|test123)\b/i;

test('production source contains zero emojis, decorative unicode symbols, or placeholder markers', () => {
  const files = [
    ...walkFiles(path.join(PROJECT_ROOT, 'src')),
    ...walkFiles(path.join(PROJECT_ROOT, 'bin')),
    ...walkFiles(path.join(PROJECT_ROOT, 'ui')),
    ...walkFiles(path.join(PROJECT_ROOT, 'scripts')),
    ...walkFiles(path.join(PROJECT_ROOT, 'public'))
  ];
  assert.ok(files.length > 0);

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(PROJECT_ROOT, file);
    assert.equal(EMOJI_OR_DECOR_REGEX.test(content), false, `Found decorative unicode or emoji in ${rel}`);
    assert.equal(FORBIDDEN_PLACEHOLDER_REGEX.test(content), false, `Found placeholder text in ${rel}`);
  }
});
