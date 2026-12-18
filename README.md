# Omega Agent Team: GitHub Issue Triager & Morning Report Generator

This project sets up a crash-safe multi-agent Omega team using `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`.

## Demo App & Seeded Issues

- `shop.html` is a small, self-contained demo shop app (with a bill form, auto-calculated total, `localStorage` persistence, and a saved bills list) included so the triage agent has real code to work on.
- The GitHub issues in this repository are seeded test data for exercising the triage agent.

## Architecture & Agents

1. **Issue Triager Agent**: Fetches new GitHub issues, analyzes their title and body, and labels each as `bug`, `feature`, or `question`.
2. **Morning Report Writer Agent**: Compiles triaged issues, actions taken, successes, and items needing human attention into a concise morning report.
3. **Crash Safety & Persistence**: State and progress are checkpointed to disk (`.omega/triage-checkpoint.json`), allowing interrupted or restarted runs to resume seamlessly from the last saved step.
4. **Audit & Step Logging**: Every step and execution action is logged with timestamps to the `runs/` directory.

## Setup Steps

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables:
   Copy `.env.example` to `.env` and fill in your GitHub token and repository details.
   ```bash
   cp .env.example .env
   ```
3. Run the agent team:
   ```bash
   npm start
   ```
4. Run tests:
   ```bash
   npm test
   ```
