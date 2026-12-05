/**
 * Barrel of typed Reylo SQL queries for `credentials`.
 *
 * @module
 */
import deleteCredentialGrant from './delete_credential_grant.sql'
import getCredentialById from './get_credential_by_id.sql'
import getProviderCredential from './get_provider_credential.sql'
import insertCredential from './insert_credential.sql'
import insertCredentialGrantIgnore from './insert_credential_grant_ignore.sql'
import insertRefreshFailureAudit from './insert_refresh_failure_audit.sql'
import listProviderAgents from './list_provider_agents.sql'
import listProviderCredentials from './list_provider_credentials.sql'
import updateClaimCredentialLease from './update_claim_credential_lease.sql'
import updateCredentialLastUsed from './update_credential_last_used.sql'
import updateCredentialModifyApiKey from './update_credential_modify_api_key.sql'
import updateCredentialModifyOauth from './update_credential_modify_oauth.sql'
import updateRefreshFailure from './update_refresh_failure.sql'
import updateReleaseCredentialLease from './update_release_credential_lease.sql'
import updateRevokeCredential from './update_revoke_credential.sql'
import updateRevokeProviderCredentials from './update_revoke_provider_credentials.sql'

/** Typed SQL queries owned by `credentials`. */
export const queries = {
  deleteCredentialGrant,
  getCredentialById,
  getProviderCredential,
  insertCredential,
  insertCredentialGrantIgnore,
  insertRefreshFailureAudit,
  listProviderAgents,
  listProviderCredentials,
  updateClaimCredentialLease,
  updateCredentialLastUsed,
  updateCredentialModifyApiKey,
  updateCredentialModifyOauth,
  updateRefreshFailure,
  updateReleaseCredentialLease,
  updateRevokeCredential,
  updateRevokeProviderCredentials,
} as const
