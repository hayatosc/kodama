/**
 * Barrel of typed Reylo SQL queries for `credentials`.
 *
 * @module
 */
import deleteAgentCredentialRefs from './delete_agent_credential_refs.sql'
import deleteCredentialGrant from './delete_credential_grant.sql'
import deleteGrantWriteFence from './delete_grant_write_fence.sql'
import deleteRevokeCoverageFence from './delete_revoke_coverage_fence.sql'
import deleteSubscriptionLogin from './delete_subscription_login.sql'
import deleteSubscriptionLoginClaim from './delete_subscription_login_claim.sql'
import deleteSubscriptionLoginsExpired from './delete_subscription_logins_expired.sql'
import getCredentialById from './get_credential_by_id.sql'
import getCredentialGrant from './get_credential_grant.sql'
import getGrantedCredential from './get_granted_credential.sql'
import getSubscriptionAccount from './get_subscription_account.sql'
import getSubscriptionLogin from './get_subscription_login.sql'
import insertActiveGrantWriteFence from './insert_active_grant_write_fence.sql'
import insertAgentCredentialRef from './insert_agent_credential_ref.sql'
import insertCredential from './insert_credential.sql'
import insertCredentialGrant from './insert_credential_grant.sql'
import insertCredentialGrantIgnore from './insert_credential_grant_ignore.sql'
import insertGrantWriteFence from './insert_grant_write_fence.sql'
import insertVersionWriteFence from './insert_version_write_fence.sql'
import insertRefreshFailureAudit from './insert_refresh_failure_audit.sql'
import insertRevokeCoverageFence from './insert_revoke_coverage_fence.sql'
import insertSubscriptionAccount from './insert_subscription_account.sql'
import insertSubscriptionLoginClaim from './insert_subscription_login_claim.sql'
import listCredentialGrantsByCredential from './list_credential_grants_by_credential.sql'
import listCredentialRefObjects from './list_credential_ref_objects.sql'
import listCredentialReferences from './list_credential_references.sql'
import listProviderCredentials from './list_provider_credentials.sql'
import updateClaimCredentialLease from './update_claim_credential_lease.sql'
import updateCredentialLastUsed from './update_credential_last_used.sql'
import updateCredentialModifyApiKey from './update_credential_modify_api_key.sql'
import updateCredentialModifyOauth from './update_credential_modify_oauth.sql'
import updateRefreshFailure from './update_refresh_failure.sql'
import updateReleaseCredentialLease from './update_release_credential_lease.sql'
import updateRevokeCredential from './update_revoke_credential.sql'
import updateSubscriptionLoginAbandon from './update_subscription_login_abandon.sql'
import updateSubscriptionLoginCredential from './update_subscription_login_credential.sql'
import updateSubscriptionLoginExchange from './update_subscription_login_exchange.sql'

/** Typed SQL queries owned by `credentials`. */
export const queries = {
  deleteAgentCredentialRefs,
  deleteCredentialGrant,
  deleteGrantWriteFence,
  deleteRevokeCoverageFence,
  deleteSubscriptionLogin,
  deleteSubscriptionLoginClaim,
  deleteSubscriptionLoginsExpired,
  getCredentialById,
  getCredentialGrant,
  getGrantedCredential,
  getSubscriptionAccount,
  getSubscriptionLogin,
  insertActiveGrantWriteFence,
  insertAgentCredentialRef,
  insertCredential,
  insertCredentialGrant,
  insertCredentialGrantIgnore,
  insertGrantWriteFence,
  insertVersionWriteFence,
  insertRefreshFailureAudit,
  insertRevokeCoverageFence,
  insertSubscriptionAccount,
  insertSubscriptionLoginClaim,
  listCredentialGrantsByCredential,
  listCredentialRefObjects,
  listCredentialReferences,
  listProviderCredentials,
  updateClaimCredentialLease,
  updateCredentialLastUsed,
  updateCredentialModifyApiKey,
  updateCredentialModifyOauth,
  updateRefreshFailure,
  updateReleaseCredentialLease,
  updateRevokeCredential,
  updateSubscriptionLoginAbandon,
  updateSubscriptionLoginCredential,
  updateSubscriptionLoginExchange,
} as const
