# Repository Guidelines

Kodama runs one AI agent per Cloudflare Durable Object (`packages/agents`) and a SvelteKit
workspace UI (`packages/ui`). `pnpm check` is the gate: typecheck, type-aware Oxlint, Oxfmt,
`pnpm policy` and every test. Rules that a check enforces are not repeated here; read the
failing rule's message (`vite.config.ts` for Oxlint, `tools/policy/check.ts` for layer
boundaries, TSDoc, file names and deployment invariants).
