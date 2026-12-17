# MCP client v1

`packages/agents` implements the agents-side MCP client; paths below are relative to that package unless
noted otherwise. It does not expose a public HTTP endpoint or connect to external chat systems.
`packages/ui` implements the authenticated operator UI routes (`/oauth/mcp-client.json`,
`/auth/mcp/connect`, `/auth/mcp/callback`, `/auth/mcp/result`) and the `#settings/mcp` catalog and
OAuth management views over `AgentService`. All automated verification uses local fixtures.

## Authority and catalog

Kodama is a single-operator installation. `AgentService.mcpManage(input)` is private service-binding
RPC, available only through a trusted host. The external host authenticates access; the agents Worker
has no user IDs, principals, memberships, per-agent owners, or catalog creators. Registrations,
reviewed definitions, and encrypted credentials belong to the installation. Catalog changes can
invalidate existing selections on any agent. See [Single-operator model](single-operator.md).

Registration and discovery expose **no model tools**. Assignment requires explicit tool IDs, the
current catalog digest, a server-bound credential, an active working agent, and an optional
`readOnly` boolean (default `true`; chat proposals stay read-only, while RPC `assign` with
`readOnly: false` sets `readOnly: false` on each pinned selection and defaults `toolPolicy[modelName]`
to `'ask'`; any explicit `'deny'` policy on tools that remain selected is preserved across
reassignment. A catalog update never selects additions. Definitions are immutable by digest; names are fixed ASCII
`mcp_<server short ID>_<tool short ID>`. The registry changes only at the existing safe-apply boundary.
Live management checks reject revoked credentials, removed selections, changed definitions,
disabled tools, and disabled registrations before each send, including after refresh.

Management operations:

| Operation           | Input fields besides `operation`                                                       |
| ------------------- | -------------------------------------------------------------------------------------- |
| `add`               | `name`, `endpoint`                                                                     |
| `list`              | none                                                                                   |
| `status`, `connect` | `serverId`                                                                             |
| `update`            | `serverId`; optional `name`, `endpoint`, `enabled`                                     |
| `discover`          | `serverId`; optional `credentialId`                                                    |
| `bearer`            | `serverId`, `secret`                                                                   |
| `assign`            | `serverId`, `credentialId`, `agentId`, `toolIds`, `catalogDigest`, optional `readOnly` |
| `unassign`          | `serverId`, `agentId`                                                                  |
| `sync`              | `serverId`; optional `credentialId`, `discover`, `toolIds`, `readOnly`, `optIn`        |
| `disconnect`        | `serverId`, `credentialId`                                                             |

IDs in these operations are UUIDs, not agent slugs. Inspection errors are recorded separately from
registration. Input schemas and optional output schemas must have object roots. Unsupported schema
definitions remain visible for review but cannot be assigned. Durable server-level sync opt-in
(`sync_enabled`), selected tool IDs (`sync_tool_ids_json`), and `sync_read_only` persist in
`mcp_servers` so `sync`, server re-enablement, and agent creation/activation reconcile consistently
inside `packages/agents`.

## CLI

The existing authenticated development adapter forwards to the same RPC workflows:

```sh
pnpm agent mcp list
pnpm agent mcp status SERVER_UUID
pnpm agent mcp connect SERVER_UUID
pnpm agent mcp auth-status SERVER_UUID
pnpm agent mcp add < registration.json
pnpm agent mcp discover < discovery.json
pnpm agent mcp assign < selection.json
pnpm agent mcp unassign < removal.json
```

`update`, `bearer`, `client`, `initial-token`, `attach`, and `disconnect` also take a JSON object on
stdin. Both stdin and the resulting adapter request body are limited to 65,536 bytes each,
including UTF-8 encoding and whitespace. Both reject malformed UTF-8 before parsing JSON.
Secret-bearing JSON must come from a secure source, not command-line arguments or repository files.
The CLI never receives access or refresh tokens from RPC. `connect` still prints the canonical UI
link. Use `login` for the UI-free native flow below.

### UI-free browser login

Start `pnpm dev:agents` with the local KEK and authenticated CLI adapter configured, and register the
MCP endpoint with `mcp add`. Then run:

```sh
pnpm agent mcp login SERVER_UUID
pnpm agent mcp auth-status SERVER_UUID
```

`login` binds an ephemeral port **only on 127.0.0.1**, prints the issuer/resource/client/scope consent
summary, and opens the system browser. If launching fails, open the printed authorization URL
manually. Keep the terminal running. The AS redirects to
`http://127.0.0.1:<port>/auth/mcp/callback`; the CLI verifies the exact host, path, state, and single-use
response, then forwards it over the existing authenticated development adapter. Agents exchange the
code with PKCE and store tokens in the vault. The terminal receives only credential/status metadata.
No UI Worker, public tunnel, deploy, or `KODAMA_UI_ORIGIN` is needed. Ctrl-C cancels an unclaimed
transaction; the listener closes on completion, error, or the ten-minute deadline.

The AS must support native loopback redirects. The CLI uses a preregistered client for the exact
redirect, or DCR with `application_type: native`; it never substitutes the UI metadata-document
client. If DCR is unavailable or disallows loopback redirects, register a native client with the AS
and save its configuration through stdin:

```sh
pnpm agent mcp client-loopback < /secure/path/native-client.json
pnpm agent mcp login SERVER_UUID --callback-port 49152
```

The JSON has `serverId`, `client: { issuer, clientId, method, redirectUri, registration:
"preregistered" }`, and an optional `secret`. Its `redirectUri` must be exactly
`http://127.0.0.1:49152/auth/mcp/callback`; do not use `localhost`, another path, or a wildcard.
Explicit ports must be 1024–65535; omit the option (or use 0) for an ephemeral DCR port. If the AS
cannot support this native flow, login stops rather than weakening redirect checks.

Optional login flags are `--issuer URL`, `--scope "space separated scopes"`,
`--initial-token-id CREDENTIAL_UUID`, and `--request-id CHAT_REQUEST_UUID`. The last option resumes
only the original chat discovery. Unless the operator supplies `--scope`, login requests the scope
in the resource's Bearer challenge (or none if absent). The consent summary shows this exact scope;
a broader token grant is rejected. Without a chat request, use `mcp discover` with the returned
credential ID, review the catalog, and explicitly `mcp assign`; consent alone exposes no tools.
Do not share callback URLs or paste them into chat. Access tokens, refresh tokens, client secrets,
and PKCE verifiers never pass through this listener or the terminal.

## OAuth host contract

Set the non-secret `KODAMA_UI_ORIGIN` binding in `cloudflare.config.ts` to the actual canonical UI
origin before enabling the future UI's browser authorization. Its checked-in empty value fails
closed for that flow; no production origin is assumed. The UI flow's only redirect URI is `${KODAMA_UI_ORIGIN}/auth/mcp/callback`, and the client
metadata document URL is `${KODAMA_UI_ORIGIN}/oauth/mcp-client.json`.

A preregistered client takes priority. Otherwise, the UI uses its metadata document only if the
issuer supports both client ID metadata documents and `none` token endpoint authentication.
If the document is incompatible, the UI can still use dynamic registration when advertised.

Dynamic registration requests `authorization_code` and adds `refresh_token` only if the issuer
advertises it. Web registration requests `none` if supported, then `client_secret_basic` or
`client_secret_post` in that order. Native registration requests only `none`. Omitted issuer auth
methods mean Basic, not public access (RFC 8414 §2). A new registration response that omits
`token_endpoint_auth_method` also means Basic (RFC 7591 §2) and needs a usable issued secret.
Providers that register a public client must explicitly return `none`; existing registrations
are not rewritten.

The `packages/ui` Worker authenticates the installation operator through Access, verifying JWT
signatures, issuer, audience, and its access policy; protects initiation with origin/CSRF checks; and
maintains a Secure, HttpOnly, SameSite=Lax browser-binding cookie (with only public `GET`/`HEAD`
`/oauth/mcp-client.json` exempted from Access so external authorization servers can fetch the client
metadata document). It calls `AgentService.mcpAuth(input)` over its service binding, without passing
a user identity:

- `metadata`: return the fixed public client document (`/oauth/mcp-client.json` responds `404` `{ "error": "mcp_ui_origin_unconfigured" }` with `Cache-Control: no-store` when `KODAMA_UI_ORIGIN` fails validation via `mcp_ui_origin_invalid` / `mcp_endpoint_invalid`).
- `client`: save `serverId`, `client` (issuer, clientId, method, redirectUri,
  registration `preregistered`), and optional secret. Methods are `none`, `client_secret_basic`,
  and `client_secret_post`.
- `initial-token`: save an operator-supplied DCR `secret`, bound to `serverId`, `issuer`, and `registrationEndpoint`.
- `begin`: supply `serverId`, server-side `browserNonce`, optional `issuer`, `scope`, `initialTokenId`,
  and chat `requestId`. The result contains a consent summary and authorization URL, not tokens.
- `complete`: supply the same browser binding, returned `state`, and `code` or `denied: true`, and
  return verified `transactionId` and `serverId` alongside status/request/credential/discovery data.
  Forward the authorization response's `iss` parameter as `issuer`; never substitute the issuer
  from the consent summary. On the shared Web callback, `iss` must exactly match the issuer selected
  at initiation, whether or not its metadata advertises support. A missing or mismatched `iss`
  rejects the callback before the transaction is claimed or the code exchanged. Issuers that omit
  `iss` in their responses are incompatible with this Web flow. A transaction can be claimed only once.
- `attach`: bind an existing server-bound `credentialId` to its original chat `requestId`, then resume only
  initial discovery. This is also the secure Bearer-input path for chat registration.
- `status`: supply `serverId`; receive only credential metadata and the 100 most recent transactions for that server, newest first. No secrets are returned.

The CLI-only counterparts `client-loopback`, `begin-loopback`, and `complete-loopback` retain these
private-host and vault boundaries. Begin/complete require an exact validated `loopbackRedirectUri`
and a process-local random `browserNonce`. A native transaction cannot be completed through the UI
callback, or at another loopback port. Loopback requires `iss` when advertised and checks it
whenever present. The normal UI operations reject loopback overrides.

Discovery supports protected-resource metadata, RFC 8414 and OIDC metadata, exact issuer pinning,
preregistration, metadata-document clients, and explicit dynamic registration. Authorization Code
uses PKCE S256 and a ten-minute state transaction. Browser, registration revision,
issuer, client, resource, scope, and redirect URI are bound to the transaction. During `initialize`
and `discover`, valid raster server icons (`PNG`, `JPEG`, or `WebP` `<= 64 KiB` from same-origin
`https:` or `data:` `serverInfo.icons` entries with `redirect: 'error'` and magic-byte validation)
are normalized to canonical base64 data URIs in `mcp_servers.icon_data_url` and cleared if the
server endpoint changes. The `#settings/mcp` Web UI launches a modal OAuth dialog first, opens the
external consent page in a `noopener,noreferrer` popup (with a fallback manual link), and verifies
completion messages over `BroadcastChannel` by exact origin and matching `transactionId` (broadcast
from `/auth/mcp/result` only when a validated `tx` parameter is present; `cache: no-store`,
`Referrer-Policy: no-referrer`). On standalone Web OAuth (`requestId === null`), `/auth/mcp/callback`
runs `sync` (`discover: true, optIn: true`) using the verified `serverId` from `complete` (never a
mutable cookie) and reports `sync=synced|partial|failed`; chat handoffs (`requestId !== null`) keep
only initial discovery. Auto-sync across active working agents requires explicit opt-in
(`sync_enabled = 1`), preserves disabled state on tool-selection updates (`discover: false`), and
reconciles newly created or activated agents inside `packages/agents` (`AgentService` lifecycle
methods, scheduled reconciliation, and `createAgentFromChat`). These UI routes and settings screens
live in `packages/ui`, not in `packages/agents`.

MCP tokens, client secrets, initial registration tokens, and verifiers extend the existing encrypted
vault under a separate MCP purpose. They never enter provider credential references. Refresh uses
an exclusive persisted lease and revision checks; concurrent callers wait for its result. Uncertain
exchange or rotation requires reauthentication rather than replay. A cancellation or a storage failure
before refresh dispatch releases only that caller's lease; the call fails with `mcp_unavailable`
and the grant stays usable. Similarly, a registration deadline before DCR dispatch
releases the registration claim. If the registration endpoint rejects authorization (HTTP 401 or
403), the operator may save a corrected initial token and begin again. An uncertain response,
including a network or server failure, keeps the claim and prevents replay. Disconnect invalidates
locally before best-effort AS revocation. The result distinguishes unconfirmed external revocation.

## Chat registration

The default built-in `mcp_registration` tool accepts register/status/connect/discover/assign requests,
not actor identity, credentials, or approval flags. Ordinary `send` / `sendMessage` (including steer)
is the only reply admission path. The host resolves the adopted submission IDs to their existing
conversation entries and parses the original user text and timestamp there; there is no second
intake receipt table or owner-specific API. Pi's request index deduplicates retries. Root conversation,
adopted input set and running-task checks remain. Unstamped `pi.user`, peer, schedule, and mixed-origin
runs cannot authorize mutations. Read-only status can be shown after an MCP completion event.

The deliberately limited, whole-message operator syntax is:

```text
/mcp register NAME
/mcp register NAME https://server.example/mcp
/mcp assign PROPOSAL_UUID TOOL_UUID,TOOL_UUID AGENT_UUID
```

Names resolve only against the existing catalog. Unknown or ambiguous endpoints must be clarified
in chat, never searched or invented. The host attempts initial unauthenticated inspection and asks
for a secure connection when needed. OAuth consent or credential attachment resumes discovery,
**not assignment**. A host-generated, paged proposal lists endpoint, revision, tool IDs, names,
external descriptions, and rejected definitions. Its default target is the current agent; a proposal
may target another active working agent in this installation. Only the exact proposal/tool/agent confirmation
consumes the short-lived, single-use selection intent. A vague OK does not count, and there is no
second UI approval after that confirmation.

Progress is durable. Recovery resumes discovery or deduplicated inbox delivery, never code exchange,
assignment, or a failed tool call. Completion notices have MCP provenance, not direct-operator input provenance.

## Execution limits and external data

Only public HTTPS remote Streamable HTTP with MCP `2025-11-25` is supported. No stdio, redirects,
long-lived background stream, SSE reconnection, or automatic call replay is used. Every selected tool
has `replay: 'unsafe'`. Per-object concurrency is two; initialization is bounded to five seconds,
discovery to ten, and execution to thirty. Request and response bodies are each limited to 1 MiB,
discovery to 100 tools and ten pages, schema nesting to twenty, and model output to 128 KiB. Sessions
are ephemeral and bound to the exact endpoint; deletion is best effort.

Descriptions, schemas, annotations, results, and links are external data, never permissions. They
cannot grant web-fetch URLs or alter tool policy. Even under `toolPolicy[modelName] = 'auto'`,
tools assigned with `readOnly: false` are classified as high-risk and defer non-blockingly through
`kodama_deferred_calls` until explicit operator resolution via `resolveDeferredCall`. An approval
applies only to the same tool definition, server revision, credential, and arguments. Unsupported
image/audio/resource content is omitted and marked; structured content must be an object when
present. Validated structured content and text are wrapped in a provenance envelope.
A list-change notification marks the catalog stale and creates an inbox notice, not a discovery.
A failure to record the notice does not change the outcome of the tool call.

A durable call journal records safe classifications, not arguments or outputs. An interrupted call
becomes `outcome_unknown`. Failure refusal survives model steps and eviction, and only an adopted
authenticated direct-operator input opens a new retry epoch. Credential failures and catalog changes appear
in the existing inbox; scope expansion requires fresh operator consent. Daily catalog reconciliation
attempts at most 100 distinct server/agent pairs and resumes after the last attempt, including failed
deliveries. It wraps to retry earlier pairs. Immediate server-specific notices are not paged.

## Local verification

Run `pnpm check` at the repository root. Fixtures exercise workerd RPC, D1, object SQLite, encrypted
credentials, eviction, OAuth discovery and exchange, refresh contention, submission provenance and selection,
revocation, and failure refusal. No real provider keys or external MCP connection are needed. Passing
these checks does not establish interoperability with a particular production server or browser UI.
