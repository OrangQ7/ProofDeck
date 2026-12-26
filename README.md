# ProofDeck

**Trace a pitch deck's revenue claim to the original page, compare it with signed contracts, and take the open question into an investment committee memo.**

[Try the live demo](https://proofdeck-uk.vercel.app/en) · [Download the latest ZIP](https://github.com/OrangQ7/ProofDeck/archive/refs/heads/main.zip) · [中文使用说明](README.zh-CN.md) · [Run the full workspace](#run-the-full-workspace)

## Publish the browser version

Run `npm ci` and `npm run build` from this folder with Node.js 24. Publish **site-dist** only. The [deployment notes](WEB.md) cover Vercel, language links and browser file checks. The public build includes two fictional cases. **Check my files** reads documents in your browser and exports a text memo. The full local workspace below supports saved projects and optional AI.

## Try ProofDeck Blue

Use the interface from the product tour to check a revenue claim and take the open question into an IC memo. Install Node.js 24, extract the ZIP and run these commands in the folder containing `package.json`.

```sh
npm ci
npm run blue:en
```

Open [the English workspace](http://127.0.0.1:5230/?lang=en) and choose **Open sample**. Or [jump straight to the UK sample](http://127.0.0.1:5230/?lang=en&sample=uk) while the server is running.

1. Select **Brackenfield Systems Ltd**. Its deck reports £1.2m in annual recurring revenue.
2. Open **Conflicts & requests**. The finance note can match £900k to signed contracts. Compare the sources and decide what would explain the £300k gap.
3. Open **IC memo** to review the outstanding question. Select **Exit sample** to work with your own documents.

The public examples use fictional companies and differ from the video. The sample runs locally in a temporary database, without a key. AI screening is optional and requires a configured provider in your own workspace.

For Chinese, stop the server with Ctrl+C and run `npm run blue`. Both commands use port 5230, with separate local data folders. The original workspace still starts with `npm start` or `npm run uk`. The standalone HTML files below open the earlier guided demo.

[RC4 research and review](docs/RC4.md) · [RC3 business fact checks and offline evaluation](docs/RC3.md) · [RC2 failure tracing and recovery](docs/RC2.md)

## RC10 investment review

- A missing rating stays unknown. Screening now shows how much of the rubric has a source and how much has a supported score. Incomplete analysis or conflicting evidence can put a recommendation on hold. Re-run older assessments if a missing value may have been saved as zero.
- In the full workspace, open the quoted disclosure on the project brief, then choose **Add to requests** to include a question for the founder. The IC memo also shows unresolved questions. Adding a request sends nothing.
- Checks cover going-concern uncertainty, short or financing-dependent runway, non-binding customer interest, contract terminations and customer concentration. A reported runway of up to six months, a single customer share of at least 20%, or a group of two to five accounting for at least 40% can prompt review. These are screening heuristics. They do not change the score or establish a loss. Read the full filing and check for later updates.

## RC9 workspace updates

- Each deal identifies the source of the displayed result. Changing modes preserves the result until you select **Check offline** or **Run AI screening**.
- The extractor separates customer totals from subsets. For example, “58% of revenue came from 5 customers” leaves the total unknown.
- Valuation and waterfall calculations retain precision for small stakes and scenario changes. Tiny positive exit stakes stay visible.

These changes apply to the full workspace with document uploads. The two standalone HTML demos use fixed cases.

## RC8 financial statement checks

The offline claims pipeline and financial review share one column parser. The [validation notes](docs/RC8.md) describe the manually checked financial statement cells and the limits of the sample. Source files and the standalone Windows package use separate launchers.

## Try the case without an API key

Download the ZIP, extract it, and open either HTML file in a desktop browser. The demos contain fictional documents and work offline. You can edit the follow-up and download the memo. Refreshing resets the case.

| Open this file | Case | What to try |
| --- | --- | --- |
| [ProofDeck-Demo.html](ProofDeck-Demo.html) | Brackenfield Systems · English · GBP | Open November on page 2, choose **Compare the finance note**, then edit the question in **IC memo**. |
| [ProofDeck-CN-Offline.html](ProofDeck-CN-Offline.html) | 澄川云服 · 中文 · USD | 选择「查看第 2 页」，再点「加入财务说明」。改写补件追问后，在「预览 IC 简报」里核对原句。 |

In the UK case, the founder annualises £100,000 in November subscriptions to £1.2m ARR. Finance can match £900,000 to signed contracts. **Which customers account for the remaining £300,000?** The records alone cannot establish payment, total revenue or misrepresentation. Both figures stay in the review until the team can reconcile them.

![Chengchuan Cloud, a separate USD example showing monthly subscriptions, reported ARR and the amount matched to contracts](docs/case-study.svg)

## Run the full workspace

For your own documents, install [Node.js 24 LTS](https://nodejs.org/) with npm. From the extracted folder containing `package.json`, run the following commands.

```sh
npm ci
npm start
```

Keep the terminal open and visit [the local workspace](http://127.0.0.1:5228/?lang=en). On Windows, after `npm ci`, you can also double-click `Start-ProofDeck.cmd`. The GitHub ZIP includes source and both demos. Dependencies install on your computer. If the page refuses the connection, restart the local service. The HTML demos work independently.

Use `npm run uk` in place of `npm start` for a separate GBP fund workspace in `data/uk/`. The interface language does not convert deal currency. Stop the server with Ctrl+C before switching workspaces.

### Bring your own documents

Choose a mode at the top of **Deals** before importing a text-based PDF, PPTX, DOCX, XLSX, CSV, Markdown or TXT file.

| Mode | What happens during import |
| --- | --- |
| **Offline** | Local rules extract candidate fields for one company at a time. No model key is required. Check the period, currency, units and source page. |
| **AI mode** | Use your own key with a trusted endpoint. OpenAI-compatible services must support the configured `gpt-6.2-sol` model. For Anthropic, enter a model ID you can access. Confirm the destination before sending extracted text. Review company and round groupings before filing. Your provider may charge for usage. |

Switching to Offline pauses AI for subsequent work. The local service keeps the key in memory until you select **Forget key** or stop the service. Switching modes does not recall submitted requests or reprocess earlier imports. Saving a configuration does not verify the connection.

Try the [four fictional text files](examples/Import-check) together in AI mode. Look for two companies across three groups. Check the two different seed funding figures against their source passages. AI output requires review. Long documents may be truncated, and scanned pages or complex tables may be missed. Enabling PDF vision can send images to the provider.

### Review and export

- In the demo, open **Key figures** or **Sources** to add the finance note. Select either ARR amount to check its source, then edit the follow-up and preview the memo.
- **Beta tools** contains valuation, dilution and waterfall scenarios, financial checks and the decision tree. Check assumptions and terms independently. A scenario is illustrative and cannot determine a deal's value.
- Use the document inbox for local files. Chat integrations are optional. Only enable external services, webhooks or bot replies with permission to share the material.

## Privacy and maintenance

Use public or redacted documents for testing. Keep `data/`, local configuration and API credentials private. Keep ports 5228 and 4328 on loopback. Back up your data before updating. For a clone, use `git pull --ff-only`, then run `npm ci` again. For a ZIP, extract to a new folder and keep the previous data directory separate until backed up.

The [web trial](WEB.md) runs a separate temporary workspace with no AI configuration. No hosted service is required for the desktop app.

## Development and checks

```sh
npm run web:build
npm run test:all
```

The [tests](tests) include source tracing, isolation between fictional cases and personal projects, mock model responses, and [financial calculations](FINANCE-AUDIT.md). They do not measure live model accuracy. Rebuild the sample HTML files with `npm run share` and `npm run demo:cn`. Report reproducible issues [on GitHub](https://github.com/OrangQ7/ProofDeck/issues) with redacted inputs only.

## Credits

Adapted by Jessie Zhao from [NxcoreAI’s EverRoom](https://github.com/NxcoreAI/EverRoom). ProofDeck extends the VC workspace with standalone startup, bilingual cases, source comparison, optional AI-assisted import and memo export. See [LICENSE](LICENSE) and [NOTICE](NOTICE). For demonstration and review only. No investment advice.
