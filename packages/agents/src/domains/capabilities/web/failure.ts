const errors = new Set([
  'untrusted_context',
  'unverified_url',
  'query_contains_url',
  'busy',
  'rate_limited',
  'tool_disabled',
  'tool_denied',
  'agent_restricted',
  'unsupported_credential_kind',
  'credential_unavailable',
  'provider_rate_limited',
  'provider_failed',
  'provider_response_invalid',
  'search_not_performed',
  'search_rate_limited',
  'unsupported_content_type',
  'empty_extraction',
  'redirect_loop',
  'too_many_redirects',
  'invalid_redirect',
  'redirect_downgrade',
  'fetch_failed',
  'response_too_large',
  'unsupported_charset',
  'invalid_encoding',
  'invalid_max_chars',
  'invalid_query',
  'invalid_url',
  'result_too_large',
])

export function webFailureHint(failure: string): string | undefined {
  return hints[failure]
}

const hints: Partial<Record<string, string>> = {
  unverified_url:
    'Use an exact URL from the owner, web_search sources or homepages, or fetched links. For a domain, start at its listed HTTPS homepage and follow its links.',
  query_contains_url:
    'A search query may not contain a URL. Search with words instead, or fetch a URL from earlier results.',
}

export function webFailure(error: unknown, signal?: AbortSignal): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout'
  if (signal?.aborted)
    return signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
      ? 'timeout'
      : 'aborted'
  return error instanceof Error && errors.has(error.message) ? error.message : 'web_failed'
}
