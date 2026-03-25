# AGENTS.md

## Fork Visualizer AI

This app is **Fork Visualizer AI** (v1.1.0), forked from the Fork Lineage Lite lineage. It adds client-side “AI-style” insights: **What changed** (tag diff vs parent), **Why this fork matters**, **Suggest improvements**, trending highlights on the 3D graph, and a slide-out detail panel. No LLM is required; logic is deterministic from GraphQL tags and lineage stats.

## App Modification Guidelines

The markdown files in this repo provide guidance for Arweave and AO workflows in a web app environment.

1. Read `PERMAWEB_SKILLS.md` (and `SKILLS.md`) for Arweave upload/query and AO integration patterns.
2. If AO process authoring is requested, use `AO-PROCESS-GUIDE.md`.

## Chain App Rules

1. If a user asks to change this app, deploy after the change and include the deployed app link in the response.
2. Keep the current deploy pipeline and protocol. Do not switch uploader implementations unless the user explicitly asks.
3. Prefer the default gateway behavior in `scripts/deploy.mjs` (`https://arweave.net`). Only override with `--gateway` / `ARWEAVE_GATEWAY` when explicitly requested.
4. Before deploy, wallet credentials are resolved in this order:
   - `--wallet=/absolute/path/to/wallet.json`
   - `ARWEAVE_WALLET`
   - `wallet.json` in the app root (same directory as `package.json`)
5. **Required pre-deploy agent step**: generate an Arweave wallet and place it at `./wallet.json` in app root (where `package.json` lives) unless the user supplied an explicit wallet path.
   - Command: `npm run wallet:new`
6. Deploy order requirement:
   - Upload the app source code archive first.
   - Archive contents must be the app root itself (no wrapper directory).
   - Exclude `wallet.json`, `node_modules`, and `.git` (see `scripts/deploy-up.mjs` / `deploy.mjs`).
   - Preserve markdown files (`*.md`), including this `AGENTS.md`.
   - Upload the archive with `Content-Encoding: gzip` and gzip-encoded data.
7. When uploading app assets and the manifest, add tag `code` with the 43-character Arweave ID of the uploaded code archive.
8. Add `forked-from` on upload for app transactions (code archive, assets, manifest). Use `--forked-from=<arweave-id>` or `FORKED_FROM` when available.
9. In deployment output, provide both:
   - App URL
   - Code archive transaction ID/link
10. Repeatable command sequence:
   - `npm install`
   - `npm run wallet:new` (if wallet is missing)
   - `npm run deploy:up`
11. Keep a persistent origin fork artifact at `data/fork-origin.json` with shape `{ "forkedFrom": "<43-char-arweave-id>" }`:
   - This value represents the original code pull origin and should remain immutable across normal deploys.
   - Agents may create the file if missing, but must not rewrite an existing `forkedFrom` value unless explicitly requested.
   - Prefer this artifact as the default `forked-from` source for deploy commands.
