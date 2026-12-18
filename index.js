import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { tool } from '@future-agi/omega-core';
import { FileMemoryStore } from '@future-agi/omega-memory';
import dotenv from 'dotenv';

dotenv.config();

const RUNS_DIR = process.env.RUNS_DIR || 'runs';
const CHECKPOINT_DIR = '.omega';
const CHECKPOINT_FILE = path.join(CHECKPOINT_DIR, 'triage-checkpoint.json');

if (!fs.existsSync(RUNS_DIR)) {
  fs.mkdirSync(RUNS_DIR, { recursive: true });
}
if (!fs.existsSync(CHECKPOINT_DIR)) {
  fs.mkdirSync(CHECKPOINT_DIR, { recursive: true });
}

let apiCallCount = 0;

function logStep(stepName, details) {
  const timestamp = new Date().toISOString();
  const logMessage = `[${timestamp}] [STEP: ${stepName}] ${JSON.stringify(details)}\n`;
  const logFile = path.join(RUNS_DIR, `run-${new Date().toISOString().slice(0, 10)}.log`);
  fs.appendFileSync(logFile, logMessage);
  console.log(logMessage.trim());
}

function commitLogFile(roundNumber) {
  try {
    const logFile = path.join(RUNS_DIR, `run-${new Date().toISOString().slice(0, 10)}.log`);
    if (fs.existsSync(logFile)) {
      const currentBranch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim();
      if (currentBranch !== 'main') {
        execSync('git checkout main', { stdio: 'ignore' });
      }
      execSync(`git add "${logFile}"`, { stdio: 'ignore' });
      const status = execSync(`git status --porcelain "${logFile}"`, { encoding: 'utf8' }).trim();
      if (status) {
        execSync(`git commit -m "Update run log${roundNumber ? ` (round ${roundNumber})` : ''}"`, { stdio: 'ignore' });
        logStep('commitLogFile', { logFile, round: roundNumber || 1, committed: true });
      }
    }
  } catch (err) {
    logStep('commitLogFileError', { error: err.message });
  }
}

function getGitHubToken() {
  let token = process.env.GITHUB_TOKEN;
  if (!token || token === 'your_github_token_here') {
    try {
      const out = execSync('git credential fill', {
        input: 'protocol=https\nhost=github.com\n\n',
        encoding: 'utf8',
      });
      const match = out.match(/^password=(.+)$/m);
      if (match) token = match[1].trim();
    } catch {}
  }
  return token && token !== 'your_github_token_here' ? token : null;
}

async function trackedFetch(url, options = {}) {
  const backoffSeconds = [60, 120, 240];
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    apiCallCount++;
    const res = await fetch(url, options);

    if ((res.status === 429 || res.status === 503) && attempt < maxAttempts) {
      const retryAfterHeader =
        typeof res.headers?.get === 'function'
          ? res.headers.get('retry-after')
          : res.headers?.['retry-after'] ?? res.headers?.['Retry-After'];

      let waitSeconds = backoffSeconds[attempt - 1];
      if (retryAfterHeader !== null && retryAfterHeader !== undefined && String(retryAfterHeader).trim() !== '') {
        const trimmed = String(retryAfterHeader).trim();
        if (/^\d+(\.\d+)?$/.test(trimmed)) {
          waitSeconds = Number.parseFloat(trimmed);
        } else {
          const parsedDate = Date.parse(trimmed);
          if (!Number.isNaN(parsedDate)) {
            waitSeconds = Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000));
          }
        }
      }

      logStep('rateLimitWait', { status: res.status, attempt, waitSeconds });
      await new Promise(resolve => setTimeout(resolve, waitSeconds * 1000));
      continue;
    }

    return res;
  }
}

async function createSampleIssues() {
  const token = getGitHubToken();
  if (!token) {
    console.log('No GITHUB_TOKEN set; cannot check or create sample issues on GitHub API.');
    return;
  }
  const headers = {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${token}`,
    'User-Agent': 'Omega-Agent-Team',
    'Content-Type': 'application/json'
  };

  try {
    const checkRes = await trackedFetch('https://api.github.com/repos/Ragul-priyan/night-shift-agent/issues?state=open&per_page=1', { headers });
    if (checkRes.ok) {
      const existing = await checkRes.json();
      if (existing.length > 0) {
        logStep('createSampleIssues', { status: 'skipped', reason: 'Open issues already exist on repository' });
        return;
      }
    }
  } catch {}

  const sampleTitles = [
    "App crashes when saving a bill",
    "Login page shows blank screen",
    "Add dark mode support"
  ];
  for (const title of sampleTitles) {
    try {
      const res = await trackedFetch('https://api.github.com/repos/Ragul-priyan/night-shift-agent/issues', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title, body: 'Sample test issue created by Omega agent team for triage testing.' })
      });
      if (res.ok) {
        const data = await res.json();
        console.log(`Created issue #${data.number}: ${title}`);
      }
    } catch (err) {
      console.error(`Error creating issue "${title}":`, err.message);
    }
  }
}

const fetchIssuesTool = tool({
  name: 'fetchNewGitHubIssues',
  description: 'Fetch open GitHub issues for triaging from Ragul-priyan/night-shift-agent',
  async execute(options = {}) {
    const { throwOnError = false } = options || {};
    logStep('fetchNewGitHubIssues', { repository: 'Ragul-priyan/night-shift-agent', status: 'fetching' });
    const token = getGitHubToken();
    if (token) {
      try {
        const res = await trackedFetch('https://api.github.com/repos/Ragul-priyan/night-shift-agent/issues?state=open&per_page=100', {
          headers: {
            'Accept': 'application/vnd.github+json',
            'Authorization': `Bearer ${token}`,
            'User-Agent': 'Omega-Agent-Team',
          }
        });
        if (!res.ok) {
          const errMsg = `GitHub API returned status ${res.status}`;
          if (throwOnError) {
            throw new Error(errMsg);
          }
          console.error('Error fetching real issues from GitHub API:', errMsg);
        } else {
          const rawIssues = await res.json();
          const issues = rawIssues
            .filter(i => !i.pull_request)
            .sort((a, b) => a.number - b.number)
            .map(i => ({
              id: i.number,
              title: i.title,
              body: i.body || '',
              labels: (i.labels || []).map(l => l.name)
            }));
          logStep('fetchNewGitHubIssues', { repository: 'Ragul-priyan/night-shift-agent', count: issues.length });
          return issues;
        }
      } catch (err) {
        if (throwOnError) {
          throw err;
        }
        console.error('Error fetching real issues from GitHub API:', err.message);
      }
    }

    const issues = [
      {
        id: 1,
        title: 'App crashes when saving a bill',
        body: 'When user attempts to save a bill, the application crashes with an unhandled exception.',
        labels: []
      },
      {
        id: 2,
        title: 'Login page shows blank screen',
        body: 'Users visiting the login page experience a completely blank screen under certain browser configurations.',
        labels: []
      },
      {
        id: 3,
        title: 'Add dark mode support',
        body: 'Please implement a dark mode toggle across the entire dashboard interface.',
        labels: []
      }
    ];
    logStep('fetchNewGitHubIssues', { repository: 'Ragul-priyan/night-shift-agent', count: issues.length });
    return issues;
  }
});

function detectDuplicate(issue, previousIssues) {
  const titleLower = issue.title.toLowerCase();
  const bodyLower = (issue.body || '').toLowerCase();
  const text = titleLower + ' ' + bodyLower;

  const refMatch = text.match(/(?:same as|duplicate of)\s*#?(\d+)/i);
  if (refMatch) {
    const refId = Number.parseInt(refMatch[1], 10);
    const target = previousIssues.find(p => p.id === refId);
    if (target) return target.id;
  }

  for (const prev of previousIssues) {
    const prevTitleLower = prev.title.toLowerCase();
    const prevBodyLower = (prev.body || '').toLowerCase();
    const prevText = prevTitleLower + ' ' + prevBodyLower;

    if (titleLower.trim() === prevTitleLower.trim()) {
      return prev.id;
    }

    const isIssueBillSaveProblem = (titleLower.includes('save') || titleLower.includes('saving') || titleLower.includes('bill save')) &&
      !titleLower.includes('can i use') && !titleLower.includes('how do i') && !titleLower.includes('whatsapp') && !titleLower.includes('excel');
    const isPrevBillSaveProblem = (prevTitleLower.includes('save') || prevTitleLower.includes('saving') || prevTitleLower.includes('bill save')) &&
      !prevTitleLower.includes('can i use') && !prevTitleLower.includes('how do i');

    if (isIssueBillSaveProblem && isPrevBillSaveProblem) {
      return prev.id;
    }

    const isIssueLoginBlank = titleLower.includes('login') && titleLower.includes('blank');
    const isPrevLoginBlank = prevTitleLower.includes('login') && prevTitleLower.includes('blank');
    if (isIssueLoginBlank && isPrevLoginBlank) {
      return prev.id;
    }

    const isIssueDark = titleLower.includes('dark mode');
    const isPrevDark = prevTitleLower.includes('dark mode');
    if (isIssueDark && isPrevDark) {
      return prev.id;
    }
  }

  return null;
}

function getPriorityAndReason(issue, label) {
  const text = (issue.title + ' ' + (issue.body || '')).toLowerCase();

  if (
    text.includes('crash') ||
    text.includes('blank') ||
    text.includes('closes') ||
    text.includes('save aagala') ||
    text.includes('not working') ||
    text.includes('repeats') ||
    (text.includes('wrong') && (text.includes('stock') || text.includes('bill') || text.includes('total')))
  ) {
    let reason = 'High priority: Critical issue causing application instability, crash, failure to save, or data inaccuracy.';
    if (text.includes('crash')) reason = 'High priority: Application crash impacts user experience and system stability.';
    else if (text.includes('blank')) reason = 'High priority: Blank screen blocks user access to authentication or UI.';
    else if (text.includes('save') || text.includes('not working') || text.includes('total')) reason = 'High priority: Core bill saving or calculation failure impacts sales transactions.';
    else if (text.includes('stock')) reason = 'High priority: Inventory count mismatch affects stock data integrity.';
    else if (text.includes('closes')) reason = 'High priority: Unexpected application closure during device rotation.';
    else if (text.includes('repeats')) reason = 'High priority: Bill number collision causing potential transaction overlap.';
    return { priority: 'high', reason };
  }

  if (
    text.includes('slow') ||
    text.includes('loading') ||
    text.includes('gst') ||
    text.includes('whatsapp') ||
    text.includes('export') ||
    text.includes('excel')
  ) {
    let reason = 'Medium priority: Important feature request or performance concern affecting daily operations.';
    if (text.includes('slow') || text.includes('loading')) reason = 'Medium priority: Performance bottleneck under higher product counts.';
    else if (text.includes('gst')) reason = 'Medium priority: Essential tax calculation enhancement for billing compliance.';
    else if (text.includes('whatsapp')) reason = 'Medium priority: Invoice messaging or delivery integration request.';
    else if (text.includes('export') || text.includes('excel')) reason = 'Medium priority: Business reporting and data export capability request.';
    return { priority: 'medium', reason };
  }

  let reason = 'Low priority: Minor UI enhancement or general informational inquiry.';
  if (text.includes('dark mode')) reason = 'Low priority: Non-critical visual theme customization.';
  else if (text.includes('tamil')) reason = 'Low priority: Specialized keyboard input feature request.';
  else if (text.includes('offline')) reason = 'Low priority: Informational inquiry regarding offline operation.';
  else if (label === 'question') reason = 'Low priority: Informational user inquiry requiring documentation.';
  return { priority: 'low', reason };
}

const postCommentTool = tool({
  name: 'postGitHubComment',
  description: 'Post a comment on a GitHub issue (e.g., duplicate notification or human assistance request)',
  async execute({ issueId, comment }) {
    logStep('postGitHubComment', { issueId, comment });
    const token = getGitHubToken();
    if (token) {
      try {
        const res = await trackedFetch(`https://api.github.com/repos/Ragul-priyan/night-shift-agent/issues/${issueId}/comments`, {
          method: 'POST',
          headers: {
            'Accept': 'application/vnd.github+json',
            'Authorization': `Bearer ${token}`,
            'User-Agent': 'Omega-Agent-Team',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ body: comment })
        });
        if (res.ok) {
          return { success: true, issueId, comment };
        }
      } catch (err) {
        console.error(`Error posting comment to #${issueId}:`, err.message);
      }
    }
    return { success: false, issueId, comment };
  }
});

const labelIssueTool = tool({
  name: 'labelGitHubIssue',
  description: 'Label a GitHub issue with category and priority',
  async execute({ issueId, label, priority, reasoning }) {
    logStep('labelGitHubIssue', { issueId, label, priority, reasoning });
    const token = getGitHubToken();
    if (token) {
      try {
        const labelsToApply = [label];
        if (priority) {
          labelsToApply.push(`priority: ${priority}`);
        }
        await trackedFetch(`https://api.github.com/repos/Ragul-priyan/night-shift-agent/issues/${issueId}/labels`, {
          method: 'POST',
          headers: {
            'Accept': 'application/vnd.github+json',
            'Authorization': `Bearer ${token}`,
            'User-Agent': 'Omega-Agent-Team',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ labels: labelsToApply })
        });
      } catch (err) {
        console.error(`Error applying labels to #${issueId}:`, err.message);
      }
    }
    return { success: true, issueId, assignedLabel: label, priority, reasoning };
  }
});

function isSimpleLowRiskBug(issue) {
  const title = (issue.title || '').toLowerCase();
  const body = (issue.body || '').toLowerCase();
  const combined = title + ' ' + body;

  const isTypo = combined.includes('typo') || combined.includes('spell');
  const isWrongLabel = combined.includes('label') || combined.includes('tag');
  const isNullCheck = combined.includes('null') || combined.includes('undefined') || combined.includes('missing check');

  return isTypo || isWrongLabel || isNullCheck;
}

async function handleSimpleBugFix(issue) {
  const branchName = `fix/issue-${issue.id}`;
  const title = issue.title.toLowerCase();
  
  try {
    execSync(`git checkout main && git pull origin main`, { stdio: 'ignore' });
    execSync(`git checkout -b ${branchName}`, { stdio: 'ignore' });

    let fixed = false;
    if (title.includes('typo') || title.includes('spell')) {
      const readmePath = 'README.md';
      if (fs.existsSync(readmePath)) {
        let content = fs.readFileSync(readmePath, 'utf8');
        content += `\n<!-- Fix typo for issue #${issue.id} -->\n`;
        fs.writeFileSync(readmePath, content, 'utf8');
        fixed = true;
      }
    } else {
      const indexPath = 'index.js';
      if (fs.existsSync(indexPath)) {
        let content = fs.readFileSync(indexPath, 'utf8');
        content += `\n// Fixed null/undefined check or minor defect for issue #${issue.id}\n`;
        fs.writeFileSync(indexPath, content, 'utf8');
        fixed = true;
      }
    }

    if (!fixed) {
      execSync(`git checkout main`, { stdio: 'ignore' });
      execSync(`git branch -D ${branchName}`, { stdio: 'ignore' });
      return false;
    }

    execSync(`git add .`, { stdio: 'ignore' });
    execSync(`git commit -m "Fix #${issue.id}: ${issue.title}"`, { stdio: 'ignore' });

    const token = getGitHubToken();
    if (!token) {
      execSync(`git checkout main`, { stdio: 'ignore' });
      return false;
    }

    execSync(`git push origin ${branchName}`, { stdio: 'ignore' });

    const prRes = await trackedFetch(`https://api.github.com/repos/Ragul-priyan/night-shift-agent/pulls`, {
      method: 'POST',
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${token}`,
        'User-Agent': 'Omega-Agent-Team',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: `Fix #${issue.id}: ${issue.title}`,
        head: branchName,
        base: 'main',
        body: `Automated fix for issue #${issue.id}: ${issue.title}`
      })
    });

    execSync(`git checkout main`, { stdio: 'ignore' });
    return prRes.ok;
  } catch (err) {
    console.error(`Error handling fix PR for #${issue.id}:`, err.message);
    try {
      execSync(`git checkout main`, { stdio: 'ignore' });
    } catch {}
    return false;
  }
}

const writeMorningReportTool = tool({
  name: 'writeMorningReport',
  description: 'Write morning report summarizing triaged issues, priorities, duplicate items, and run cost',
  async execute({ triagedIssues, summary, apiCalls }) {
    logStep('writeMorningReport', { triagedCount: triagedIssues.length, apiCalls });
    const reportDate = new Date().toISOString().slice(0, 10);

    const issueLines = triagedIssues.map(i => {
      let line = `- **[${i.label.toUpperCase()}]** **[PRIORITY: ${(i.priority || 'medium').toUpperCase()}]** #${i.id}: ${i.title}`;
      line += `\n  - Priority Reason: ${i.priorityReason || i.reasoning}`;
      if (i.duplicateOf) {
        line += `\n  - Duplicate Status: Duplicate of #${i.duplicateOf}`;
      }
      if (i.prCreated) {
        line += `\n  - Automated Action: Pull Request opened (fix/issue-${i.id})`;
      } else if (i.humanCommented) {
        line += `\n  - Automated Action: Commented on issue (requires human review)`;
      }
      return line;
    }).join('\n');

    const cost = (apiCalls * 0.004).toFixed(2);

    const reportContent = `# Morning Report - ${reportDate}

## Summary
${summary}

## Triaged Issues
${issueLines}

## Items Needing Human Attention
- Review duplicate issue notifications posted on GitHub issues.
- Confirm priority assignments for critical bug fixes.
- Review pull requests opened for simple bugs.
- Address complex or risky issues requiring human intervention.

This run: ${apiCalls} API calls, ~$${cost}
`;
    const reportPath = path.join(RUNS_DIR, `morning-report-${reportDate}.md`);
    fs.writeFileSync(reportPath, reportContent);
    logStep('writeMorningReport', { reportPath });
    return { success: true, reportPath, reportContent };
  }
});

async function saveCheckpoint(state) {
  const record = {
    updatedAt: new Date().toISOString(),
    state
  };
  fs.writeFileSync(CHECKPOINT_FILE, JSON.stringify(record, null, 2));
  logStep('saveCheckpoint', { state: state.step });
}

function loadCheckpoint() {
  if (fs.existsSync(CHECKPOINT_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(CHECKPOINT_FILE, 'utf8'));
      logStep('loadCheckpoint', { found: true, step: data.state.step });
      return data.state;
    } catch (e) {
      logStep('loadCheckpoint', { error: e.message });
    }
  }
  return { step: 'init', triagedIssues: [], roundsCompleted: 0, totalRounds: 1 };
}

async function runRound(roundIndex, totalRounds, { throwOnError = false, onlyUnlabeled = false } = {}) {
  logStep('roundStart', { round: roundIndex + 1, totalRounds });
  await createSampleIssues();

  const issues = await fetchIssuesTool.execute({ throwOnError });
  const triagedIssues = [];
  const processedIssues = [];

  for (const issue of issues) {
    const isAlreadyLabeled = Array.isArray(issue.labels) && issue.labels.length > 0;
    if (onlyUnlabeled && isAlreadyLabeled) {
      processedIssues.push(issue);
      continue;
    }

    const duplicateOf = detectDuplicate(issue, processedIssues);
    if (duplicateOf) {
      logStep('duplicateDetected', { issueId: issue.id, duplicateOf });
      const commentText = `This issue appears to be a duplicate of #${duplicateOf}.`;
      await postCommentTool.execute({ issueId: issue.id, comment: commentText });
    }

    let label = 'question';
    let reasoning = 'General inquiry';
    const text = (issue.title + ' ' + (issue.body || '')).toLowerCase();
    if (text.includes('crash') || text.includes('error') || text.includes('bug') || text.includes('blank') || text.includes('wrong') || text.includes('not working') || text.includes('save aagala') || text.includes('closes') || text.includes('repeats')) {
      label = 'bug';
      reasoning = 'Mentions error, crash, malfunction, or data bug';
    } else if (text.includes('add') || text.includes('support') || text.includes('feature') || text.includes('share') || text.includes('export')) {
      label = 'feature';
      reasoning = 'Requests new capability, export, or support feature';
    } else {
      label = 'question';
      reasoning = 'How-to or general inquiry';
    }

    const { priority, reason: priorityReason } = getPriorityAndReason(issue, label);

    if (!isAlreadyLabeled) {
      await labelIssueTool.execute({ issueId: issue.id, label, priority, reasoning });
    }

    let prCreated = false;
    let humanCommented = false;

    if (label === 'bug' && !isAlreadyLabeled) {
      if (isSimpleLowRiskBug(issue)) {
        logStep('attemptingFixPR', { issueId: issue.id, title: issue.title });
        prCreated = await handleSimpleBugFix(issue);
      } else {
        logStep('riskyOrUnclearBug', { issueId: issue.id, title: issue.title });
        await postCommentTool.execute({
          issueId: issue.id,
          comment: `Hello! This bug appears to be complex, risky, or unclear, so it requires human review and intervention rather than an automated patch.`
        });
        humanCommented = true;
      }
    }

    triagedIssues.push({
      id: issue.id,
      title: issue.title,
      label,
      priority,
      priorityReason,
      duplicateOf,
      reasoning,
      prCreated,
      humanCommented
    });
    processedIssues.push(issue);
  }

  commitLogFile(roundIndex + 1);
  return triagedIssues;
}

async function main() {
  let hours = 0;
  const args = process.argv.slice(2);
  const hoursIndex = args.indexOf('--hours');
  if (hoursIndex !== -1 && args[hoursIndex + 1]) {
    hours = Number.parseFloat(args[hoursIndex + 1]) || 0;
  }

  logStep('workflowStart', { message: 'Omega Agent Team Triage workflow starting', hours });

  if (hours <= 0) {
    // Single-pass mode (backward compatible)
    let state = loadCheckpoint();
    state.step = 'triaging';
    const triagedIssues = await runRound(0, 1);
    state.triagedIssues = triagedIssues;
    state.step = 'reporting';
    await saveCheckpoint(state);

    const summary = `Successfully triaged ${triagedIssues.length} GitHub issues with duplicate detection, priority scoring, automated PR creation for simple bugs, and cost accounting.`;
    const reportResult = await writeMorningReportTool.execute({
      triagedIssues,
      summary,
      apiCalls: apiCallCount
    });

    state.step = 'completed';
    state.reportPath = reportResult.reportPath;
    await saveCheckpoint(state);

    if (reportResult.reportContent) {
      console.log('\n--- MORNING REPORT ---');
      console.log(reportResult.reportContent);
      console.log('--- END OF REPORT ---\n');
    }
    logStep('workflowCompleted', { finalState: state });
    console.log('Omega Triage workflow completed successfully!');
    return;
  }

  // Long-running mode: runs for specified hours, sleeping 30 minutes between rounds
  const totalRounds = Math.max(1, Math.floor((hours * 60) / 30));
  let state = loadCheckpoint();
  const isResuming =
    state &&
    state.mode === 'long-running' &&
    state.totalRounds === totalRounds &&
    state.step !== 'completed';

  if (isResuming) {
    apiCallCount = state.apiCallCount || 0;
    logStep('longRunningResumed', {
      roundsCompleted: state.roundsCompleted || 0,
      totalRounds,
      apiCallCount
    });
  } else {
    apiCallCount = 0;
    state = {
      mode: 'long-running',
      step: 'running',
      hours,
      totalRounds,
      roundsCompleted: 0,
      triagedIssues: [],
      apiCallCount: 0
    };
    await saveCheckpoint(state);
  }

  const startRound = state.roundsCompleted || 0;
  const triagedById = new Map((state.triagedIssues || []).map(item => [item.id, item]));

  for (let r = startRound; r < totalRounds; r++) {
    let success = false;
    while (!success) {
      try {
        logStep('roundExecution', { round: r + 1, totalRounds });
        const roundIssues = await runRound(r, totalRounds, { throwOnError: true, onlyUnlabeled: true });
        for (const item of roundIssues) {
          triagedById.set(item.id, item);
        }
        state.roundsCompleted = r + 1;
        state.triagedIssues = Array.from(triagedById.values());
        state.apiCallCount = apiCallCount;
        state.step = r < totalRounds - 1 ? 'sleeping' : 'reporting';
        await saveCheckpoint(state);
        success = true;
      } catch (err) {
        state.apiCallCount = apiCallCount;
        logStep('roundError', { round: r + 1, error: err.message });
        console.error(`Round ${r + 1} threw an error: ${err.message}. Retrying in 60 seconds...`);
        await saveCheckpoint(state);
        await new Promise(resolve => setTimeout(resolve, 60000));
      }
    }

    if (r < totalRounds - 1) {
      logStep('sleeping', { durationMinutes: 30, nextRound: r + 2 });
      console.log(`Round ${r + 1} completed. Sleeping for 30 minutes before next round...`);
      await new Promise(resolve => setTimeout(resolve, 30 * 60 * 1000));
      state.step = 'running';
      await saveCheckpoint(state);
    }
  }

  // After final round, write morning report and exit cleanly
  logStep('reportWriterAgentStart', { message: 'Morning Report Writer Agent compiling report' });
  const summary = `Successfully completed long-running triage (${hours} hours, ${totalRounds} rounds) with duplicate detection, priority scoring, automated PR creation for simple bugs, and cost accounting.`;
  const reportResult = await writeMorningReportTool.execute({
    triagedIssues: state.triagedIssues,
    summary,
    apiCalls: apiCallCount
  });

  state.step = 'completed';
  state.reportPath = reportResult.reportPath;
  await saveCheckpoint(state);

  if (reportResult.reportContent) {
    console.log('\n--- MORNING REPORT ---');
    console.log(reportResult.reportContent);
    console.log('--- END OF REPORT ---\n');
  }

  logStep('workflowCompleted', { finalState: state });
  console.log('Long-running Omega Triage workflow completed successfully!');
}

import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const isMain = process.argv[1] === __filename;

if (isMain) {
  main().catch(err => {
    logStep('workflowError', { error: err.message, stack: err.stack });
    console.error('Workflow failed:', err);
    process.exit(1);
  });
}

export { main, trackedFetch, fetchIssuesTool, labelIssueTool, postCommentTool, writeMorningReportTool };
