# Credential operations

Provider credentials belong to the management D1 vault. The only Worker encryption secret is
`CREDENTIAL_KEK_V1`. The default `AgentService` uses the common registered-caller contract, including
registered agents; credential ownership is metadata, not an extra administration role. Results
contain metadata, fingerprints and last four characters only. Never paste secrets into a conversation,
configuration, shell argument or log. There is no public management HTTP endpoint.

Ownership is stored only as `owner_id`: NULL means installation, otherwise principal. Both outward
`ownerScope` and encryption AAD derive that scope from the ID. `lastUsedAt` is the latest start time
of a credential-associated outer model invocation, updated by daily usage ingestion; null means
none has been aggregated. It is not an exact per-HTTP-dispatch timestamp. Coverage lists the
agents whose current version uses the credential's provider.

The schemas do not duplicate application invariants as SQL CHECK constraints. Primary keys,
foreign keys, uniqueness and required columns remain database constraints. Behavioral tests cover
complete encrypted-envelope writes, revocation cleanup and paired lease acquisition/release,
including expired leases and revocation during modification. Conditional updates and transactions,
not CHECK constraints, enforce concurrency control.

## Registration, replacement and revocation

Each model provider has at most one credential, and every agent whose model uses that provider uses
it. Agents choose only a provider and a model; their settings hold no credential IDs and no
per-agent grants exist. Register a credential with `putCredential` through a trusted private service
binding. Registering an API key or signing in with ChatGPT for a provider that already has a
credential revokes the previous one in the same D1 transaction, so the provider switches to the new
credential for every agent at once. API keys and OAuth subscriptions use the same encrypted storage
and metadata-only results. OAuth access and refresh tokens are opaque,
strings with at least eight non-padding characters, an application policy rather than an RFC token-size rule. Metadata includes a last-four suffix only for tokens
with at least sixteen characters. The local CLI implements OAuth login through Pi; the credential
runtime refreshes ChatGPT tokens under D1-backed leases.

Creating an agent, or writing a version that moves it to another provider, requires that provider
to have an active credential. Revocation atomically clears the encrypted envelope and lease while
appending audit, and leaves the provider without a credential until a new one is registered.
Metadata remains; no separate revocation journal is written. Every read looks up the provider's
current credential in D1, even with a warm plaintext cache. A provider without a credential, or
with a revoked or `needs_reauth` one, stops with `credential_unavailable`; expired OAuth
credentials first attempt a lease-serialized refresh. No alternate credential or environment key is
tried. An already-running provider request is not interrupted. Decrypted values are held only in the
Durable Object's memory, never persisted in plaintext or returned through RPC, and may remain until
that instance is evicted. Replacement and revocation invalidate the cache of every agent on the
provider; every resolution still checks live D1 status, revision and OAuth expiry. A replaced or
revoked value is never served from a stale cache. Cross-object modifications acquire a 30-second D1
lease; contending callers wait up to 30 seconds, honor cancellation, and recheck that the credential
is still the provider's before acquiring the lease. The callback reads the newest committed value,
so a concurrent OAuth refresh can observe the first caller's update rather than refresh the same
token twice.

`AgentService.audit(actor, { targetId?, before?, limit? })` lists management events newest first.
`before` is an exclusive sequence cursor, default page size is 50, maximum 200. A returned
`nextCursor` continues the same target filter; null ends the current page sequence. Audit reads use
the same active registered-caller contract as other management methods, not per-owner ACLs, and do
not append audit events. Human/agent actions carry a principal ID; system actions carry null.
Registration (with the credential it replaced), revocation and configuration events retain their
existing metadata-only detail. `credential.modify.attempt` denotes an attempted modification, not
proof that its refresh committed. No rotation/KEK-replacement events exist.

Credential summaries return health from D1 metadata only, without decrypting envelopes:

- `expiresAt`: effective OAuth expiry (including Pi's safety margin on refresh), null for API keys.
- `lastRefreshedAt`: most recent successful refresh CAS, not a refresh attempt; null before any success.
- `refreshFailures`: consecutive failed refreshes; a committed success resets it to zero.
- `lastRefreshFailureAt` and `lastRefreshFailureCategory`: latest failure history, retained after a
  later success. Categories are `rejected`, `transient`, `malformed`, or `failed`; never remote bodies.
- `status`: stored `active`, `revoked` or `needs_reauth`; active is not a claim that OAuth expiry is future.

Refresh health and failure audit commit together under the live lease/revision. Terminal rejection
uses one `credential.needs_reauth` event and one failure increment; other failed refreshes use
`credential.refresh.failed`. Canceled, stale, expired-lease or revoked writers cannot overwrite
health; a CAS conflict is not a provider failure. No-op reads do not update refresh health.

Management `audit_log` rows are retained indefinitely in D1, including the operation IDs used for
idempotent retries. There is no audit expiry, separate operation-receipt table, or R2 audit export.
Daily usage totals are also retained; only acknowledged local usage details are pruned, 30 days
after acknowledgment. Existing memory transcript archives are independent of this policy.

## Worker Secret boundary

The Worker only reads `CREDENTIAL_KEK_V1` for encryption and decryption. It does not create, update,
or delete Worker Secrets or call Cloudflare's Secret management API. Secret provisioning belongs to
the operator outside the application. There is no KEK rotation, generation tracking, rewrapping,
old-key input, or fallback key resolution.

Changing or losing the KEK makes existing encrypted credentials unreadable. Re-register provider
credentials; each replaces its provider's unreadable record. There is no encrypted-data recovery or
migration workflow.
Do not change the KEK as a routine application operation.

## Leak response

Revoke a leaked credential at the provider first, then revoke it in Kodama. Every credential
resolution checks live D1 state, so revoked rows cannot be selected even with a warm cache.
Inspect audit and coverage results; `credentialCoverage` lists the agents whose model uses the
credential's provider, and the settings dialog shows them before it revokes. Audit detail excludes resolved credential values, but operation
IDs retain caller-supplied request IDs unchanged; never use a secret as a request ID.
Revoke exposed credentials; output filtering is not
part of the credential boundary. A combined leak of the KEK and D1 database is an accepted residual risk; no additional
mitigation will be pursued for that scenario, including a separate vault or split-key design.

## Leak-prevention boundaries

Outputs are not redacted. Credentials leave the store only for provider authentication, not as
model-visible context, tool results, responses, snapshots, or log fields. There is no output-scrubbing
wrapper and no in-memory set of secret values retained for redaction. This separation, rather than
inspection of response text, is the credential boundary.

Provider output streams normally without a redaction buffer. User and provider text, tool argument
keys, settings, and memory content are not rewritten based on either key shapes or credential values.
Request IDs retain their original identity subject to syntax and length validation, so retries,
lookup, and SSE agree. Do not paste secrets into conversations, settings, memory, or request IDs:
Kodama does not detect or remove secrets supplied as ordinary content, nor scrub a provider's
unexpected echo of authentication data.

Credential metadata APIs expose fingerprints and last4, never plaintext or encrypted envelopes.
Credential operation exceptions return fixed messages, and credential background logs retain error
categories rather than raw messages, causes, stacks, SQL bindings, or input secrets. Audit records
contain metadata only. Live D1 status checks remain authoritative for every credential
resolution; removing response redaction does not weaken revocation or authorize credential access.

For local development, set a stable development KEK and run
`pnpm agent dev seed-credentials < /secure/path/provider-keys.json`.
Alternatively, register an API key with `pnpm agent credentials add --provider openai` using piped
stdin, or run `pnpm agent credentials login --provider openai` for ChatGPT OAuth. Registration/login
lazily initialize identity without creating agents; run `pnpm agent seed` afterwards. The JSON
object maps provider IDs (`openai`, `anthropic`, `google`, `xai`) to keys. The command reads stdin,
uses the authenticated localhost-only development adapter, registers encrypted rows, replacing each
provider's previous credential, and seeds. Keep
the file outside the repository with mode 0600 and remove it after registration. The adapter and
its local registration adapter are absent from production; only private trusted RPC callers register
production keys. No provider environment variables or credential files are used for model auth.

## Operational policy

KEK loss does not require an elaborate backup-location or recovery-custody scheme. If the KEK is
lost, re-register the provider credentials rather than plan recovery of the encrypted values.
Backup location, custody/access rules and per-key usage limits are not outstanding policy decisions.
Kodama is not deployed; no legacy credential formats or provider-secret migration paths are supported.

## Native web-search authentication

Web search uses the applied conversation model and that provider's credential for `openai`, `xai`,
`anthropic`, `deepseek`, or `google`. API keys retain kind `api_key`;
OpenAI subscription retains `oauth_subscription`. Other native subscription kinds are rejected,
not switched to another billing route. There is no search credential kind or ambient fallback.

An invocation-scoped D1 observer validates the selected credential kind before
releasing plaintext. `Models.getAuth(model, {signal})` receives the tool's 15-second deadline,
including lease wait and refresh; restriction/cancellation checks run again before sending.
Native requests use fixed official endpoints, never Codex, proxies or identity impersonation.
API-key requests can incur both inference and search charges. Unknown costs remain null; there
are no budgets, billing approvals or failure-triggered anonymous fallbacks. Anonymous providers
receive no credentials/cookies, and fetch accepts no supplied authentication.
