# LLM Cost Check: a GitHub Action that flags wasted LLM tokens in pull requests

Catch the code changes that quietly raise your Claude, OpenAI or Gemini bill **before they merge**. On every pull request, this Action scans the changed files and leaves one comment with each problem: the file, the line, why it costs money, and the fix.

- **Free**, open source (MIT), no API key, no account.
- **Runs in your own CI.** Your code is read from the checked-out workspace and never sent anywhere. The only outside request is for public model prices.
- **Fast:** about 2 seconds on a 1,000-file repo.

## SARIF output for the Security tab

The Action writes `llm-cost-check.sarif` (disable with `sarif: false`). Upload it and findings show up in GitHub's code scanning UI, not just the PR comment:

```yaml
      - uses: florijan12/llm-cost-check@v1
      - uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: llm-cost-check.sarif
```

## Configure it per repo: .llm-cost-check.yml

Drop a `.llm-cost-check.yml` at the repo root to add ignore paths or turn off checks that don't apply to you:

```yaml
# extra paths to skip, on top of the ignore input
ignore:
  - legacy/
  - experiments/one_off_script.py

# checks to disable (finding keys: claude-cache, cache-breaker, gemini-explicit-cache, unbounded-history, model-choice, no-output-limit, batch-loop)
disable:
  - batch-loop
```

## Prices and signup

Estimates use live prices from [lesspertoken.com](https://lesspertoken.com/go/action-tool/), checked twice a day. If a fix means moving to a cheaper gateway: [SayGM gives new accounts $1 of free credit, no card needed](https://lesspertoken.com/go/action-tool/).

Same checks as the free web version at **[lesspertoken.com/check](https://lesspertoken.com/check/)**.

## What it catches

| Check | Severity | Why it costs money |
|---|---|---|
| Claude calls without `cache_control` | High | Claude only caches when asked; without it, system prompts and tools are billed in full every call |
| Timestamps, UUIDs or random values reaching the system prompt | High | Breaks prompt caching on every provider, even through a variable |
| Explicit Gemini caches on Gemini 4 | High | `caches.create` fails on Gemini 4 models |
| No output token limit | Medium | Output is the expensive part; a rambling or looping model bills every token |
| Chat history that only grows | Medium | Each turn resends everything, so long sessions cost roughly the square of their length |
| The top model on simple tasks | Medium | Classification and extraction rarely need it; it names the cheaper model to test |
| Background jobs without a batch API | Low | Batch requests cost half on Anthropic, OpenAI and Google |

It reads Python, JavaScript and TypeScript that use the Anthropic, OpenAI, Google Gen AI, Vercel AI, LangChain or LiteLLM SDKs. Tests and examples are skipped.

## Setup

Add `.github/workflows/llm-cost-check.yml`:

```yaml
name: LLM cost check
on: pull_request

permissions:
  contents: read
  pull-requests: write   # to post the comment

jobs:
  llm-cost-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: florijan12/llm-cost-check@v1
```

That's it. The next pull request that touches LLM code gets a comment like this:

> ### LLM cost check
> Found **2** things worth checking in the files this pull request changes.
>
> #### 🔴 High: Claude prompt caching isn't requested
> `src/llm/anthropic.py:140`. Claude only caches a prompt when the request carries a `cache_control` marker…
>
> #### 🟠 Medium: No output token limit
> `src/llm/openai.ts:23`, `src/llm/openai.ts:56`. Output tokens are the expensive ones…

Re-runs update the same comment instead of adding new ones, and a pull request with nothing to report gets no comment. The most important findings also appear as annotations on the diff, and everything is in the job summary.

## Options

| Input | Default | What it does |
|---|---|---|
| `scope` | `changed` | `changed` reports findings in the files the pull request touches; `all` reports the whole repo |
| `comment` | `true` | `false` skips the comment and keeps annotations and the job summary |
| `ignore` | (empty) | Comma-separated folders or files to skip, such as `vendor/,scripts/old.py`. `node_modules`, `dist`, `build`, tests and examples are always skipped |
| `token` | `${{ github.token }}` | Token for reading the pull request's files and commenting |

| Output | Meaning |
|---|---|
| `findings` | Number of findings reported |
| `high` | Number of high-severity findings |

Want the check to block merges? Use the output, for example a later step with `if: steps.cost.outputs.high != '0'` that runs `exit 1`.

**Pull requests from forks:** GitHub doesn't let workflows comment on them, so the findings appear in the job summary and as annotations instead.

## Good to know

- **It's pattern-based.** It can miss things, and it can flag code that's fine in your context. Every finding says why, so you can judge.
- **Scanning a whole repo once?** Use the [web version](https://lesspertoken.com/check/), or ask for a [free hand audit](https://lesspertoken.com/audit/).
- **Coming next:** monthly dollar estimates from your own traffic, Slack alerts and an org-wide report. [Join the waitlist](https://lesspertoken.com/check/#pro).

## Privacy

The Action reads files from the runner's workspace and sends nothing about your code anywhere. It makes two kinds of requests: to the GitHub API (to list the pull request's files and post the comment), and a GET for public prices at `https://lesspertoken.com/prices.json`. The comment's price table discloses that LessPerToken earns a referral reward from SayGM and Engy; it shows the cheapest route either way.

## License

MIT
