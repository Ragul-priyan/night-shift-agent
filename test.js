import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fetchIssuesTool, labelIssueTool, writeMorningReportTool } from './index.js';

test('fetchNewGitHubIssues returns issues', async () => {
  const issues = await fetchIssuesTool.execute();
  assert(Array.isArray(issues));
  assert(issues.length > 0);
  assert(issues[0].title);
});

test('labelGitHubIssue labels correctly', async () => {
  const res = await labelIssueTool.execute({ issueId: 999, label: 'bug', reasoning: 'Test bug' });
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.assignedLabel, 'bug');
});

test('writeMorningReport writes markdown report', async () => {
  const triagedIssues = [
    { id: 101, title: 'Test Bug', label: 'bug', reasoning: 'Crash' }
  ];
  const res = await writeMorningReportTool.execute({ triagedIssues, summary: 'Test summary' });
  assert.strictEqual(res.success, true);
  assert(fs.existsSync(res.reportPath));
  const content = fs.readFileSync(res.reportPath, 'utf8');
  assert(content.includes('Test Bug'));
});
