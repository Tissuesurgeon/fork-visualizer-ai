# Next Agent Brief

You can use this project archive as a reusable starting point for future feature requests.

## Prompt pattern for future agents

Use prompts like:

`Please unzip the permaweb app code found at <ARWEAVE_ZIP_LINK> and add the following features: ...`

## What the next agent should do immediately

1. Download and unzip the archive.
2. Install dependencies (`npm install`).
3. Read `AGENT_HANDOFF.md` first.
4. Implement requested changes.
5. Build (`npm run build`) and verify key flows.
6. If no wallet is present, generate one (`npm run wallet:new`).
7. Deploy updated app (`npm run deploy:up`).
8. Return both links:
   - App URL (manifest)
   - Code archive URL

## App idea summary

This app generalizes a styled docs-like reader into a dynamic permaweb markdown experience:

- Markdown stored on Arweave becomes a multi-page book UI.
- Hash routes support direct links to specific pages.
- Writers can publish markdown once, then browse it as a navigable site.
- Upload flow supports permanent publication via ArConnect/Wander `dispatch()`.

## Quick acceptance checklist

- Route format still works: `/AppArweaveID/#MarkdownID/PageID`
- H1/H2 parsing semantics unchanged.
- Upload confirmation message and dispatch flow still functional.
- TOC and mobile layout remain usable.
