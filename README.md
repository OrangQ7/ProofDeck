# ProofDeck

**A local-first due diligence workspace for venture capital analysts.**

Open a pitch deck, follow a revenue figure back to the page it came from, and see what changes when a second document tells a different story. ProofDeck keeps the evidence, deal terms, open questions and investment committee memo together.

Built on the VC workspace in **[EverRoom by NxcoreAI](https://github.com/NxcoreAI/EverRoom)**. This independently maintained demo runs on one computer. It includes a fictional deal you can explore without an API key.

[Quick start](#quick-start) · [Walk through the case](#walk-through-the-case) · [Bring your own documents](#bring-your-own-documents) · [中文说明](README.zh-CN.md)

![Chengchuan Cloud case study showing monthly subscription revenue, the founder's annualized figure and a second amount matched to contracts](docs/case-study.svg)

## Quick start

Install [Node.js 24 LTS](https://nodejs.org/) with npm. Download and extract the [source ZIP](https://github.com/OrangQ7/ProofDeck/archive/refs/heads/main.zip), or clone the repository.

```sh
git clone https://github.com/OrangQ7/ProofDeck.git
cd ProofDeck
```

In the folder containing `package.json`, run the following commands.

```sh
npm ci
npm test
npm start
```

Open [ProofDeck in English](http://127.0.0.1:5178/?lang=en) or [中文工作区](http://127.0.0.1:5178/). Keep the terminal open. Press **Ctrl+C** to stop the server. These links work only on the computer running ProofDeck.

| Start with | What happens |
| --- | --- |
| [Explore demo](http://127.0.0.1:5178/demo?lang=en) | Opens one fictional Seed investment in an isolated workspace. The app reads the bundled PDFs locally. |
| **Analyze your own deal** | Starts an empty personal pipeline. Choose a document or use **New deal** to enter details yourself. |

## Walk through the case

Chengchuan Cloud sells subscription software to field service teams. The simulated fund invests $1–2 million per deal in Seed-stage B2B AI companies in China. All amounts below are in USD.

1. **Check the source.** Click October on the MRR chart, then **View original PDF**. Page 2 of the [founder deck](examples/Chengchuan-Seed.pdf) reports monthly recurring revenue of $80k, $90k and $100k for September through November 2026. Annualizing November gives $1.2M.
2. **Model the deal.** Select **Valuation**. The $12M pre-money equity ask plus $3M of primary capital gives $15M post-money. The $1.5M fund cheque is part of the round. At one price, with no other share changes, entry ownership is 10%. The pre-money equity ask divided by disclosed ARR is 10×. This is an equity-price ratio and should not be quoted as EV/ARR.
3. **Test the assumptions.** Open **Decision tree** to examine branches and change assumptions. Scenario weights and return targets are illustrative inputs. The evidence still needs review.
4. **Add the second source.** Click **Add finance note**. The [finance working paper](examples/Chengchuan-Finance.pdf) matches $900k of ARR to the contract register. The remaining $300k needs reconciliation. Missing contract references alone cannot establish whether those subscriptions are valid.
5. **Follow through.** Open **Review requests** and inspect the two sources. The unresolved difference blocks the review gate and hides the single headline ARR multiple. **Export IC Memo** keeps the outstanding issue visible. Download Markdown or use the print dialog to save a PDF.

**Reset demo** restores the original deck and clears demo edits across tabs. Exiting the case preserves its state until the server restarts. Changes stay separate from your own deals, search results, meeting queue and portfolio statistics. You can hide the demo on the welcome screen and restore the link from the sidebar.

## Bring your own documents

- **Import and review.** Use a text-based PDF, PPTX, DOCX, XLSX, CSV, Markdown or TXT file. Confirm the company, stage, currency and cheque before relying on the result. Add later documents to the same deal.
- **Check the evidence.** Inspect source passages and dates, compare incompatible figures, record your reasoning and request missing documents. A citation shows where a claim appeared. It does not verify the claim.
- **Review the round.** Keep the pre-money ask, total primary raise and fund cheque separate. Review dilution, waterfall and financial assumptions before including a scenario in a memo.
- **Compare deals.** The overview and comparison controls appear once your personal pipeline contains two deals. Select up to four. The score chart requires assessed deals with both coverage and scores.

## Inbox and integrations

Open **WeChat / Feishu Intake** in your personal workspace. Drag in a document or choose a local folder without installing either messenger. Quick triage accepts files up to 80 MB. Unconfirmed rounds and public filings can be reviewed without assigning a Seed rating.

- **WeChat** looks for downloaded attachments in common Windows 3.x and 4.x layouts and common macOS container layouts. No wx-cli installation is needed. Multiple accounts can appear together. If nothing appears, download the attachment and check local access permissions or specify a folder.
- **Choose folder** accepts a local absolute path such as `D:\Deals` or `~/Documents/BP`. You can add multiple folders. They replace auto-detection and are saved in `data/intake-config.json`. The visible Local files tab refreshes every 15 seconds, lists up to 100 files and searches up to four levels deep. Select a file to import it. **Use WeChat folders** clears the preference and preserves the files and projects.
- **Feishu group webhooks** support manual outbound summaries without a CLI. They cannot receive files. The URL is stored locally in plain text. Keep the settings file private.
- **Feishu live intake** requires an installed lark-cli executable, an authorized bot with message events, file access and reply permissions. When enabled, the bot imports files and attempts to reply in the originating chat. Verify the audience before starting. Without a bot, download attachments and use Local files.
- **Updating**. Stop the server and back up `data/` privately. For a Git clone, run `git pull --ff-only`, then `npm ci` and `npm start`. If using a ZIP, extract a fresh copy and restore your private data folder before first launch.

## Data, limits and setup

- **Local by default.** The built-in case uses local rules. No paid model is required. Coverage is the share of rubric weight with supporting evidence. An investment decision requires human review.
- **Single user.** Your database, files and runtime settings live in `data/`. Optional provider credentials can be stored in plain text. Keep this folder private. Use public or redacted material and do not expose the service to the public internet.
- **Optional connections.** External models, visual parsing, public research and messaging integrations may transmit data or incur charges when configured. Review permissions before enabling them. They are unnecessary for the case.
- **Document quality.** Image-only scans require separate OCR. Complex tables, multiple currencies and unusual layouts may produce incomplete or inaccurate results. Always verify the reporting period, units and scope against the original.
- **Compatibility.** Tested on Windows x64 with Node 24.14.1 and npm 11.11.0. Use a desktop browser for wide tables and print previews. Chinese is the default. The English view retains original documents and some Chinese review text.
- **Troubleshooting.** Use `npm.cmd` if PowerShell blocks `npm.ps1`. Keep the repository's npm settings and optional dependencies. If a port is in use, set `VC_WEB_PORT` or `VC_GATEWAY_PORT` before starting. Defaults are 5178 and 4318. Installation needs npm registry access. The app rebuilds `dist/` on each start.

## Development

The React interface lives in [apps/vc-web](apps/vc-web). The [local gateway](apps/gateway/scripts/vc-web-server.ts) serves the API using Fastify and SQLite. [Tests](tests) cover financial extraction, citations, deal arithmetic, conflicting sources, resets and separation between the demo and the personal workspace.

To [report a problem](https://github.com/OrangQ7/ProofDeck/issues), include the steps, expected result, actual result and a small redacted example. Omit credentials, private documents and local databases.

## Attribution and license

ProofDeck adapts [NxcoreAI/EverRoom](https://github.com/NxcoreAI/EverRoom) for standalone VC screening and diligence. Changes include the independent startup flow, an isolated interactive case, source-linked financial checks, review workflows and regression tests. No EverRoom desktop installation is required.

Distributed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution. This is an independent demonstration project. All example companies, terms and figures are fictional. The software provides no investment advice.
