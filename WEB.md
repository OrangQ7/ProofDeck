# ProofDeck Blue for the web

## Public deployment

Build from the repository root using Node.js 24 and `npm ci` followed by `npm run build`. Vercel reads `vercel.json` at the root and publishes only `site-dist`. Keep the project root at the repository root. The build creates fictional sample cases in an isolated temporary directory. It needs no API keys, persistent database or storage integration. The deployed site contains static assets. Never publish the repository directory or a personal data directory as the site.

- `/` follows the browser language. `/cn` and `/en` select the Chinese and UK cases. `/demo?lang=en&tab=dd` opens the UK revenue reconciliation and `/cn?tab=ic` opens the Chinese memo.
- `/review?lang=en` and `/review?lang=zh` open a separate local file check. Select up to eight documents from one company, at most 12 MiB each and 32 MiB in total. Text PDFs, DOCX, PPTX, XLSX, CSV, MD and TXT are supported. Scans require prior OCR. Recalculate spreadsheets before saving. Text extraction can miss content, especially in tables and embedded objects.
- The check compares extracted figures with matching metrics, periods and units. Verify them against the originals. Edit follow-up questions and download the text memo before leaving the tab. Neither documents nor edits are uploaded. Refreshing resets the review and sample edits.
- The published cases offer local passage search, financial scenarios, document requests and IC review. Run the full desktop workspace for persistent projects, AI, inbox integrations and formal approvals.

Use the language switch to read the same case or file review in either language. To change companies, use the case link on the overview. It opens a separate tab. In the file checker, **Compare both PDFs** runs the bundled examples through the same reader as an uploaded pair.

### Verify a release

1. Run `npm run rc:verify`, `npm run test:all` and `npm run build` from the repository root. If the five original financial PDFs listed in `tests/rc8-statement-cells.mjs` are available, set `PROOFDECK_PUBLIC_PDFS` to their directory before testing.
2. With Python 3.9+, Playwright for Python and Chromium available, run `python tests/browser-release.py`. Set `CHROME_PATH` to an installed Chrome executable to use it instead. This check serves only the compiled files with the configured response headers. It tests both languages at phone and desktop widths, toggles diligence and memo views, exports edited notes and exercises interrupted downloads.
3. After deployment, check `/version.json` against the expected Git commit. Open both cases, inspect the two PDF sources and export a memo with an edited question. A build without a Vercel Git SHA reports a null commit.

## Optional single-host trial

Use Node.js 24 and run `npm ci` followed by `npm run web`. Visit [the local trial](http://127.0.0.1:5198/?lang=en). For a prebuilt trial use `npm run web:build` then `npm run web:serve`. The server and UI are both required for imports.

The trial has no AI credentials or connected inbox. Each file may be up to 80 MiB. Files are processed on the computer running the server. Use fictional or redacted materials only. Browser tabs in the same profile share a session. Idle sessions expire after an hour. A process crash can leave temporary files on disk.

Keep the trial on loopback for local evaluation. The Dockerfile is an example for testing a single instance. Do not open file uploads to the public without reviewing isolation, resource limits, retention, access controls and privacy requirements. For a portable demonstration use either HTML file in the repository root.
