# @kodama/ui

The Kodama web UI: SvelteKit 3 (Svelte 5 runes), Tailwind CSS v4, and shadcn-svelte, whose Storybook
is also its design system: the tokens, every part, and the screens they make.

It runs as the `kodama-ui` Cloudflare Worker (`@sveltejs/adapter-cloudflare`, `wrangler.jsonc`)
behind Cloudflare Access, and reaches the agents only through `AgentService` over its service
binding `AGENT_SERVICE`. The Storybook mockups keep their fixed mock data.

## Commands

Run these from `packages/ui`:

- `pnpm dev`: the app in `vite dev`. Start the agents Worker first (`pnpm dev:agents` at the root);
  the `AGENT_SERVICE` binding finds it through the local dev registry. Without Access settings the
  operator is `dev`; without the agents Worker the page says it cannot connect.
- `pnpm build` / `pnpm run deploy`: build the Worker into `.svelte-kit/cloudflare`, and deploy it with
  Wrangler. Complete the first-deployment setup below before running `deploy`.
- `pnpm storybook`: start Storybook on port 6006.
- `pnpm build-storybook`: build the static Storybook into `storybook-static/`.
- `pnpm typecheck`: run `svelte-kit sync` and `rsvelte-check --tsgo`.
- `pnpm typecheck:compat`: run the same UI check when CI checks agents with `tsc`.
- `pnpm test`: run the unit tests in Node.
- `pnpm test:storybook`: render every story in headless Chromium, styled by `vite.config.ts`, and
  run its `play` function (the screens' interaction tests) and the axe accessibility check. It needs
  Playwright's Chromium (`pnpm exec playwright install chromium`).
- `pnpm test:e2e`: run the fast browser end-to-end smoke journey (`e2e/`) in Chromium against the
  real UI and agents dev servers, which Playwright starts itself via `e2e/serve-stack.ts` (an
  isolated dev registry and persist directory under `test-results/`, so a concurrently running
  `pnpm dev:agents` is unaffected). It needs Playwright's Chromium
  (`pnpm exec playwright install chromium`). Model calls go to a local fake provider by default
  (deterministic, including latency/401 injection); with `KODAMA_E2E_OPENAI_KEY` set (e.g. loaded
  via `op read`) they go to the real OpenAI API instead, and the fake-only steps skip.
- `pnpm test:e2e:full`: run every browser suite in order — the comprehensive serial UI suite, the
  connection-error/clock/extraction/shared-memory/slug-rename stacks, and the seeded random
  journeys. This is the nightly run. For one suite directly, set `KODAMA_E2E_SUITE` (for example
  `KODAMA_E2E_SUITE=clock pnpm exec playwright test -c playwright.config.ts`).

Format from the repository root with `pnpm format` (Vite+ formats all files including `.svelte`).

## First UI deployment

1. Choose a hostname in a zone you manage in Cloudflare (for example `kodama.example.com`). In
   Cloudflare Zero Trust → Access → Applications, add a **self-hosted application** for that exact
   public hostname, covering all paths. Add an **Allow** policy whose **Include → Emails** rule
   contains only the operator's identity-provider email. Do not add an Everyone or Bypass policy.
2. Copy the application's **Application Audience (AUD) Tag** into `vars.ACCESS_AUD` in
   `packages/ui/wrangler.jsonc`. Copy your Zero Trust organization's team domain (from Settings →
   Custom Pages, e.g. `my-team.cloudflareaccess.com`, without `https://` or a path) into
   `vars.ACCESS_TEAM_DOMAIN`. Wrangler publishes these config values over dashboard variables;
   leaving either empty makes the deployed UI refuse every request that runs the Worker. Static
   assets (the built JavaScript and CSS) are served without running it, so only Access protects them.
3. Bind the same hostname to **`kodama-ui`**: add a top-level `routes` entry to the UI's
   `wrangler.jsonc`, replacing the example with your hostname:

   ```jsonc
   "routes": [{ "pattern": "kodama.example.com", "custom_domain": true }],
   ```

   Keep `workers_dev: false`. Deploy the agents Worker first as described in [the agents deployment
   guide](../../docs/agents.md), **without a public hostname or route**. Then run `pnpm run deploy`
   from `packages/ui`. The UI reaches `kodama-agents` only through its `AGENT_SERVICE` binding.

4. Open the UI hostname in a signed-out browser: Access should require sign-in, admit the operator,
   and refuse a different identity. The UI also verifies the Access assertion's issuer and audience.

## Layout

The source follows [Feature-Sliced Design](https://feature-sliced.design/): layers from `app`
down to `shared`, where a layer imports only the layers below it, and slices in one layer do not
import each other except through an `@x` file named after the slice that uses it. `pages` holds
the screens, and `widgets`, `features`, and `entities` the components they are made of.
SvelteKit keeps its own `src/routes/`, `src/app.html`, and `src/app.d.ts`, and a route renders a
page from `pages`. Imports go through the `#app/*`, `#pages/*`, `#widgets/*`, `#features/*`,
`#entities/*`, and `#shared/*` aliases, and the stories' mock data through `#testing/*`.

The data shapes are the ones `AgentService` returns: the UI imports them from
`@kodama/agents/protocol` with `import type` only (docs/agents.md — Connecting a UI), never the
agents package's code. Where the registry stores nothing the screen needs, the UI decides: which
working agent is the main one, and each agent's color (`agentColor`, from its ID).

- `src/app/styles/index.css`: the app layer's global stylesheet: kiso.css (the reset, in place of
  Tailwind Preflight), Tailwind's theme and utilities, the fonts from npm (`gen-interface-jp`,
  `@fontsource/geist-mono`), the shared token and native-element styles, and the
  token-to-utility mapping (`@theme inline`).
- `src/shared/styles/tokens.css`: the design tokens (colors, type, radius, shadow, and motion,
  in light and dark), the source of truth the theme maps to utilities.
- `src/entities/agent/`: the agent entity. `ui/AgentAvatar.svelte` is the avatar, a bird in a
  circle tinted with the agent's color (`ui/Bird.svelte`), or its birdhouse while it sleeps or is
  paused; `ui/Birdhouse.svelte` is also the shared birdhouse of the workspace; `model/avatar.ts`
  holds the colors, poses, and props, how each pose is drawn, and the color the UI gives an agent.
  Each pose's motion is CSS that stops under a reduced-motion request. `ui/StatusBadge.svelte` shows a run state as a dot and a word, and
  `model/status.ts` holds the states' words, their colors where a word stands beside what the
  agent is doing, and how a registry lifecycle state maps onto one.
  `@x/message.ts` lends the avatar to the message entity.
- `src/entities/activity/`: the activity entity. `ui/ActivityFeed.svelte` is the timeline of what
  an agent did, with a compact form for the right pane; `model/activity.ts` turns a notification
  (`AgentService.notifications`) into an event and writes the times.
- `src/entities/message/`: the message entity, the parts a conversation is made of.
  `ui/Message.svelte` is one utterance (the user's pill, a thinking pill, the agent's bubble, or
  a peer agent's message); `ui/Prose.svelte` is the look of the Markdown inside a reply, with
  `ui/ProseCodeBlock.svelte` and `ui/ProseTable.svelte` for code blocks and tables; and
  `ui/ToolCall.svelte` folds one tool execution into a native `<details>` row. Prose only styles
  the elements it is given; `ui/Streamdown.svelte` turns a reply's Markdown into them as it
  streams, with `ui/StreamdownCode.svelte` for highlighted code blocks.
  `model/format.ts` formats durations and prints JSON arguments on one line as colored tokens.
- `src/features/compose-message/`: `ui/Composer.svelte`, the input at the bottom of a
  conversation. Enter sends, and while the agent runs it steers the run (`whenBusy: 'steer'`);
  Tab sends it to wait behind the run (`followUp`). The queue it shows is the agent's inbox, so
  a message cannot be taken back alone: stop (`cancel`) withdraws them all. With `unavailable` it
  says why the agent takes no messages now (paused, archived, provisioning, or dedicated) instead
  of taking text.
- `src/features/resolve-tool-call/`: `ui/ApprovalRequest.svelte`, a tool call the agent deferred
  for approval (`pendingApprovals`, with paging), with 承認 and 拒否 for `resolveDeferredCall`.
  For `create_agent`, the operator can change the proposed permission preset before approval.
- `src/widgets/agent-sidebar/`: `ui/Sidebar.svelte`, the agent list in the left pane, from the
  registry rows (`listAgents`): the main agent, the other working agents, and the dedicated
  ones. The main agent is the listed working agent with slug `assistant`, or the first listed working
  agent if none has that slug. Choosing a row switches the current conversation, not the main agent.
  Rows are buttons that choose an agent by ID until the app has a route for
  each agent, when they become links through `resolve()`. `model/sidebar.ts` orders the agents
  and writes a row's time and unread count. With `mobile` it
  is the phone's list screen under a 「Kodama」 heading.
- `src/widgets/profile-panel/`: `ui/ProfilePanel.svelte`, an agent's profile in the right pane,
  with its 詳細, 記憶, and できること tabs: reservations (`scheduledTasks`), provider and model,
  notifications, read-only memories and the conversation memory switch. `model/capabilities.ts`
  groups tools into six capabilities and maps confirmation choices to their policies. MCP
  registration and assignments are separate from those choices.
  `model/profile.ts` writes reservation rules in words and filters the memories. With `sheet` it
  is the content of the phone's details sheet.
- `src/pages/workspace/`: `ui/Workspace.svelte`, the whole screen, one layout that changes with
  the width: three panes from 1280px, the details in a drawer from 1024px, and below that one
  pane at a time (the list or the conversation) with the details in a sheet from the bottom. The
  caller passes the conversation and the Composer; `MediaQuery` switches the parts whose props
  differ on a phone. It also flies letters between avatars for `contact_agent` and lets the
  agent's bird peer over the Composer while the operator types during a run.
  `ui/Transcript.svelte` draws one agent's conversation. `model/transcript.ts` folds an agent's
  `subscribe` events (Pi's `AgentEvent`) into its conversation, pose, and current activity, and
  `model/live.svelte.ts` keeps every agent's state and the letters in the air.
- `src/hooks.server.ts` and `src/shared/lib/access.ts`: Cloudflare Access authentication. Every
  request that runs the Worker (pages, remote functions, `/api/events`; static assets are served
  without it) needs an Access JWT (`Cf-Access-Jwt-Assertion` or the `CF_Authorization` cookie) whose
  RS256 signature, issuer, audience, and lifetime check out against the team's certs (verified
  with `jose`); the operator it names is `locals.operator`.
- `src/shared/api/agent-service.ts`: `AgentServiceRpc`, the methods the UI calls, typed with the
  protocol (`import type` only), and `UiEnv`, the Worker's bindings (`src/cloudflare-workers.d.ts`
  types them for `cloudflare:workers`). `src/shared/server/`: server-only modules
  (`*.server.ts`): the binding, and `events.server.ts`, which merges every agent's `subscribe`
  stream into one SSE stream of `agent` events for `src/routes/api/events/+server.ts`.
- `src/pages/workspace/api/workspace.remote.ts`: the workspace's remote functions (queries for the
  registry, an agent's details, and the catalog; commands to send, cancel, resolve an approval, and
  save the model and tools). `model/connect.ts` maps registry rows, the catalog, and settings
  onto what the parts take; an edit changes only the tools the pane lists, so MCP tools selected
  elsewhere stay, and choosing a provider selects one of its models with it. `model/outbox.ts`
  holds a message until the settings edits before it are saved and the agent runs on the newest
  stored version, which the registry, read again before each send, shows, waiting a few seconds
  for a version stored while the agent was busy (and stopping when a save fails, or the newest
  version failed to apply or is not applied by then). `model/settings-editor.svelte.ts` keeps each agent's draft through failed saves. When another writer changes the version, autosave waits for the operator to reload it or reapply the draft. Each message carries a
  `requestId` that a retry after a lost answer reuses, so it is admitted once. A message stopped
  before it was sent goes back to the input when that is empty, and otherwise to the agent's list
  of unsent messages above it. `ui/WorkspacePage.svelte` wires them, the one `EventSource`, and the Composer into
  Workspace, reading the open agent's approvals again when its stream defers a call or resumes an
  approval; `src/routes/+page.svelte` renders it.
- `src/pages/settings/`: the settings modal over the workspace, kept in the URL fragment
  (`#settings/<section>`, `#settings/agents/<uuid>`; `src/shared/lib/settings-route.ts` reads and
  writes it, and `src/routes/+page.svelte` renders the modal beside the workspace). It has a
  navigation pane and the chosen section beside it, or one of the two at a time on a phone, and
  its own Toaster. `api/settings.remote.ts` holds its remote functions: the registry and lifecycle moves (pause, resume, archive, restore,
  delete), renaming agents, configuration versions (a JSON editor written on top of
  the version it was loaded from, and rollback, with older versions read a page at a time),
  credentials (one per provider: register an API key once or sign in with ChatGPT by pasting the
  callback address, either replacing the provider's credential, and revoke after reading which
  agents use the provider), usage with its freshness (an amount nothing reported reads 「不明」,
  and one with partial or unknown attempts ends in 「以上」), the audit log, and the consistency
  report. `model/admin.ts` holds their words, the moves each state allows (mirroring
  the agents' lifecycle table), and formatting. The workspace's settings button opens it. There is
  no form to create an agent: the operator asks an agent in chat, and by default its `create_agent` call
  waits for approval. A tool policy of `allow` skips the approval card.
- `src/testing/`: mock data and `AgentEvent` builders in the protocol's shapes, for the stories
  and the tests; production code never imports it. `settings-remote.ts` and `app-paths.ts` stand
  in for the settings dialog's remote functions and `$app/paths` in Storybook, which has no server.
- `src/shared/lib/streamdown/`: a port of Streamdown 2.8.1 and `@streamdown/code` 2.0.1
  (Apache-2.0, `LICENSE` there) without React: `repair.ts` completes Markdown cut off mid-stream
  (remend), `blocks.ts` splits it into blocks with marked's lexer so a growing reply redraws only
  its last block, `processor.ts` parses a block with remark-gfm and sanitizes its HTML
  (rehype-raw, rehype-sanitize, rehype-harden), `hast.ts` gives the component an element's DOM
  attributes, and `highlight.ts` highlights code with Shiki, loaded with each grammar on first use
  and colored with the design tokens through Shiki's CSS variables theme.
- `src/shared/lib/utils.ts`: `cn` (configured through `cn/config` for custom theme tokens and
  platform utilities), `variants` / `VariantProps`, and the prop helper types the components
  import; the shared focus ring (an outline, so it survives forced colors mode) lives in
  `@layer base` of `src/app/styles/index.css`.
- `src/shared/ui/`: the UI kit, general-purpose parts in the shape of shadcn-svelte's
  (`Dialog.Root`, `Dialog.Trigger`, `Dialog.Content`, …). Where the platform has the element, they are built on it, as
  modern-web-guidance asks: Dialog and AlertDialog on the modal `<dialog>` opened with invoker
  commands, Popover on the Popover API with anchor positioning, Select on the customizable
  `<select>`, Switch on a checkbox with the `switch` attribute, KeyboardKey on `<kbd>`, and Input,
  Textarea, Label, Checkbox, RadioGroup, and Slider on the native form controls, Accordion
  on `<details>`, Progress and Spinner on `<progress>`, Table on the table elements,
  Card on `<article>`, Separator on `<hr>`, Toggle and ToggleGroup on `aria-pressed` buttons,
  DropdownMenu on an invoker-command popover with native focusgroup, Tooltip on interest invokers
  (`interestfor`) and a hint popover, Drawer on the same modal `<dialog>` as Dialog, and Toast on
  a manual popover announced with `ariaNotify`. Field links a control to its label, description,
  and error without hand-written ids. Tabs and
  Command (the searchable list) stay on bits-ui, which the platform has no element for. Button
  and Badge are shadcn-svelte's own. Combobox, the searchable select, is Popover with Command.
  SettingsList is a card of label and value rows whose destructive action asks first in an
  AlertDialog. Variant definitions (`variants` + `VariantProps`) live in a `variants.ts` next to
  the component, because type-aware Oxlint cannot read named exports from `.svelte` files, and
  Oxfmt sorts classes inside `cn(...)` and `variants(...)`.
  `components.json` is written by hand because `shadcn-svelte init` asks for a preset
  interactively; `pnpm dlx shadcn-svelte@1.7.2 add <name>` still adds a bits-ui component to
  restyle, where no native element fits; rename its files to PascalCase after the component
  (`accordion-item.svelte` becomes `AccordionItem.svelte`), as every component here is named.
- Styles are Tailwind utilities directly on each element or subcomponent, while `src/app/styles/index.css` locks `@theme` colors/weights/shadows and named layout widths (`120ms ease-out`, keyframes; Tailwind rules enforced by Oxlint in `vite.config.ts`), defines `@custom-variant`s (`dark:`, `anchored:`, `unanchored:`, `base-select:`, `icon:`, `has-icon:`, and native control pseudo-element variants) plus small platform `@utility` helpers (`position-area-*`, `try-flip*`, `allow-keywords`, `select-base`, `slider-fill`), and holds bare-element `@layer base` defaults (border color, cursor, focus ring, `.lucide` default 16px sizing) with zero component `[data-slot]` rules. Icons, the check marks and chevrons of native controls
  included, are `@lucide/svelte` components; where an element cannot hold one (`<input>`,
  `<select>`), a wrapper holds both, as Switch does. Two kinds of component keep a scoped
  `<style>`: the agent illustrations (`Bird`, `Birdhouse`, `AgentAvatar`), whose SVG strokes and
  pose keyframes belong to them alone, and `Prose`, whose Markdown elements are not its own to
  put classes on, so its scoped style styles them with standard CSS and design tokens without
  `@apply`.
- `src/shared/lib/user-invalid.ts`: keeps `aria-invalid` in step with `:user-invalid`, so an error shows
  only after the user has interacted, and is announced as well as seen.
- `src/shared/lib/top-layer.ts`: the dialog fallbacks for browsers without `overlay` (the exit
  transition) or `closedby` (closing on a backdrop click), and `placeWithoutAnchor`, which places
  a popover, menu, or tooltip by its trigger where anchor positioning is missing.
- `src/shared/lib/hint.ts`: relates a tooltip to its trigger for assistive technology (its name or its
  description), as the interest-triggered-tooltips guide asks.
- `src/shared/lib/polyfills.ts`: loads the `interestfor` polyfill, the only polyfill, and only where
  interest invokers are missing. Baseline features get none.
- `src/ambient.d.ts` and `src/elements.d.ts`: types for platform features the installed DOM and
  Svelte typings do not list yet (`ariaNotify`, `interestfor`, `focusgroup`).
- Stories sit in the folder of what they show, as `<Name>.stories.svelte`, one file per component:
  its Default story shows the component alone, and compositions such as the combobox (Popover with
  Command) are stories in the file of the component they build on. The Foundations stories
  (colors, type, layout) sit next to `src/shared/styles/tokens.css`.
  `src/app/Introduction.mdx` is Storybook's opening page.
- `.storybook/`: the toolbar switches `data-theme` between light and dark, and `main.ts` aliases
  the stand-ins above. `vitest.config.ts` runs the stories as the `storybook` test project through
  `@storybook/addon-vitest`, beside the `unit` project.

## Svelte tooling (rsvelte)

The Svelte tools are [rsvelte](https://github.com/baseballyama/rsvelte), a Rust port of the
Svelte 5 compiler and its tooling. It is pre-1.0, so each tool can be swapped back on its own:

| Job                                  | rsvelte                                                                               | Official tool it replaces      |
| ------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------ |
| Compile (Vite, SvelteKit, Storybook) | `@rsvelte/vite-plugin-svelte`, through the `overrides` entry in `pnpm-workspace.yaml` | `@sveltejs/vite-plugin-svelte` |
| Type check                           | `rsvelte-check --tsgo`                                                                | `svelte-check --tsgo`          |
| Lint                                 | `@rsvelte/oxlint-plugin` in the root `vite.config.ts`                                 | eslint-plugin-svelte           |

The override makes `pnpm peers check` report `@sveltejs/vite-plugin-svelte` 0.5.3 where
SvelteKit and Storybook ask for 7; that warning is expected.

Type checking uses TypeScript 7 like the rest of the workspace: `--tsgo` runs the native
compiler from `@typescript/native` (an npm alias of `typescript@7`). The `typescript` package
stays on 6 only because `svelte-kit sync` calls its JavaScript API, which TypeScript 7 does not
provide.

## Stages

The mockups are built in small steps, each reviewed in Storybook before the next begins.

1. **Foundation** (done): the package, tokens and fonts, the shadcn-svelte setup, Storybook
   with light and dark themes and a11y checks, and the Foundations stories (colors, type,
   spacing, radius, shadow).
2. **Primitives** (done): Button, Badge, KeyboardKey, Switch, Tabs, Select, Combobox (Popover with
   Command), Dialog, AlertDialog, the form parts (Label, Input, Textarea, Field, InputGroup,
   Checkbox, RadioGroup, Slider), and the display parts (Accordion, Card,
   Separator, Callout, Avatar, Table, Item, Empty, Skeleton, Spinner, Progress), the action and
   overlay parts (ButtonGroup, Toggle, ToggleGroup, Tooltip, DropdownMenu, Drawer, Toast),
   general-purpose and shaped like shadcn-svelte's, with stories
   that show each one's uses rather than one screen's. Storybook lists the parts fit for any use
   under **Primitives** and those made for one use (AlertDialog, Drawer, Toast, Callout,
   Empty) under **Patterns**; each Default story shows the part on its own. Native elements come first (see Layout);
   Baseline features are used without polyfills, and features short of Baseline get the fallback
   the guide gives.
3. **AgentAvatar** (done): the bird and birdhouse SVG, its poses, sizes, badge, and motion.
4. **Conversation parts** (done): Message (user, assistant, thinking, peer), Prose (the look of rendered Markdown),
   ToolCall, and Composer with its queue.
5. **Panel parts** (done): Sidebar, ActivityFeed, SettingsList, and ProfilePanel, with
   StatusBadge and the searchable Combobox they use.
6. **Screens** (done): Workspace, one screen from three panes down to the phone's list,
   conversation, and details sheet, with a story for each width.
7. **Live screen** (done): no separate WorkspaceLive. Workspace itself follows real `subscribe`
   events, and its Live story plays sequences of them. The mock shapes follow the agents package's
   contracts: the registry rows, notifications, reservations and memories (two read RPCs added for
   this), tool policies and approvals, and the agent-held queue.
8. **Streaming Markdown** (done): Streamdown ported to Svelte. Replies and peer requests in the
   Transcript render as Markdown while they stream, with Shiki highlighting.

9. **Connection** (done): `adapter-cloudflare` and the `kodama-ui` Worker with its service binding,
   Cloudflare Access authentication, remote functions, one merged event stream, and the workspace
   at `/` driven by real registry rows, events, and commands, with an error state when the agents
   Worker cannot be reached and an empty state before the seed.
10. **Settings** (done): before the seed, the empty workspace names the providers that still need
    a credential, and creates the first agent once they have one. A modal over the workspace
    with agents (lifecycle moves with confirmation; new agents come from `create_agent` in chat),
    credentials (one per provider: API keys, Sign in with ChatGPT and re-login for `needs_reauth`,
    coverage-aware revocation), usage, audit, and consistency, and each agent's view with renaming,
    the configuration editor, and version history with rollback. The UI only offers what the server would allow;
    `AgentService` enforces every rule.
