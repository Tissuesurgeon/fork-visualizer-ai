# Fork Visualizer AI

Fork of **Fork Lineage Lite** with deterministic “AI-style” insights on Arweave `forked-from` lineage: what changed vs parent, why a fork matters, trending highlights, and improvement suggestions.

## Features

- **What changed** — Compares GraphQL tags (and owners/timestamps) between a node and its parent.
- **Trending** — Highlights nodes with the most direct forks and recent activity (glow + larger spheres).
- **Why this fork matters** — Popularity, innovation (new tags), recency, and depth from root.
- **Suggest improvements** — Rule-based tips based on fork counts, siblings, and trends.

## Commands

- `npm install`
- `npm run build`
- `npm run preview` — serve `dist/` locally
- `npm run wallet:new` — create `wallet.json` (for deploy)
- `npm run deploy:up` — build and deploy to Arweave (see `AGENTS.MD`)

## Lineage

Parent app TX: `MhgEk1YM167GpT5PCcYEWN28IWy86y3Wy1F3bsoZQJ0` (recorded in `data/fork-origin.json`).

## Deployed build (example)

- **App URL:** https://arweave.net/FaZKEeJcH_JWT44Bbfhrw74VNbKFdhSlE92jylAarKc/
- **Code archive:** https://arweave.net/aBaNMp-ryI6MJsgB833_lN39LVxD2UboY_RhehSvHOM  
- Tags include `forked-from: MhgEk1YM167GpT5PCcYEWN28IWy86y3Wy1F3bsoZQJ0` and `App-Name: Fork-Visualizer-AI`.
