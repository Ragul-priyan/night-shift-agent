import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { trackedFetch, fetchIssuesTool, labelIssueTool, writeMorningReportTool } from './index.js';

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

test('trackedFetch retries 429 and resolves on 200', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response('Too Many Requests', {
        status: 429,
        headers: { 'Retry-After': '0' }
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    const res = await trackedFetch('https://example.com/test');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(calls, 2);
    const body = await res.json();
    assert.deepStrictEqual(body, { ok: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
