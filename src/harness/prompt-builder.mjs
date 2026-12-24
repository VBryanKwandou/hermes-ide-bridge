export function buildHarnessPrompt({
  goal,
  session,
  guardrails = {},
  verifyCmd = '',
  loopNumber = 1,
  previousFailure = null
}) {
  const lines = [
    `[HERMES HARNESS | ${session?.providerName || 'IDE'} | Loop ${loopNumber}]`,
    `Workspace: ${session?.workspace || '(active session directory)'}`
  ];

  const rules = [];
  if (guardrails.noHallucination !== false) {
    rules.push('Inspect real files before editing. Never invent APIs, imports, or outputs.');
  }
  if (guardrails.strictDiff !== false) {
    rules.push('Make the minimal surgical edit required. Do not refactor unrelated code.');
  }
  if (guardrails.scopeLock !== false) {
    rules.push('Stay strictly inside the target workspace. Never expose or commit secrets.');
  }
  if (rules.length > 0) {
    lines.push('Guardrails:');
    for (const r of rules) lines.push(`- ${r}`);
  }

  lines.push('');
  lines.push(`Goal: ${String(goal || '').trim()}`);

  if (verifyCmd && verifyCmd.trim()) {
    lines.push('');
    lines.push(`Verification Gate: ${verifyCmd.trim()}`);
  }

  if (loopNumber > 1 && previousFailure) {
    lines.push('');
    lines.push(`Previous Verification Failed (exit code ${previousFailure.exitCode}):`);
    if (previousFailure.diffSummary) {
      lines.push(`Current Diff: ${previousFailure.diffSummary}`);
    }
    const excerpt = String(previousFailure.output || '').slice(-3500).trim();
    if (excerpt) {
      lines.push('Failure Output Excerpt:');
      lines.push('```');
      lines.push(excerpt);
      lines.push('```');
    }
    lines.push('Fix the exact root cause cleanly without breaking existing passing behavior.');
  }

  return lines.join('\n');
}
