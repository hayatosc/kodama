/**
 * Barrel of typed Reylo SQL queries for `credentials`.
 *
 * @module
 */
import deleteCredentialGrant from './delete_credential_grant.sql'
import deleteSubscriptionLogin from './delete_subscription_login.sql'
import deleteSubscriptionLoginClaim from './delete_subscription_login_claim.sql'
import deleteSubscriptionLoginRefusal from './delete_subscription_login_refusal.sql'
import deleteSubscriptionLoginsExpired from './delete_subscription_logins_expired.sql'
import getCredentialById from './get_credential_by_id.sql'
import getProviderCredential from './get_provider_credential.sql'
import getSubscriptionClient from './get_subscription_client.sql'
import getSubscriptionLogin from './get_subscription_login.sql'
import insertCredential from './insert_credential.sql'
import insertCredentialGrantIgnore from './insert_credential_grant_ignore.sql'
import insertRefreshFailureAudit from './insert_refresh_failure_audit.sql'
import insertRegistrationAudit from './insert_registration_audit.sql'
import insertRevocationAudit from './insert_revocation_audit.sql'
import insertSubscriptionClient from './insert_subscription_client.sql'
import insertSubscriptionLoginClaim from './insert_subscription_login_claim.sql'
import listProviderAgents from './list_provider_agents.sql'
import listProviderCredentials from './list_provider_credentials.sql'
import updateClaimCredentialLease from './update_claim_credential_lease.sql'
import updateCredentialLastUsed from './update_credential_last_used.sql'
import updateCredentialModifyApiKey from './update_credential_modify_api_key.sql'
import updateCredentialModifyOauth from './update_credential_modify_oauth.sql'
import updateRefreshFailure from './update_refresh_failure.sql'
import updateReleaseCredentialLease from './update_release_credential_lease.sql'
import updateReleaseUnchangedProviderLease from './update_release_unchanged_provider_lease.sql'
import updateRevokeCredential from './update_revoke_credential.sql'
import updateRevokeProviderCredentials from './update_revoke_provider_credentials.sql'
import updateSubscriptionLoginAbandon from './update_subscription_login_abandon.sql'
import updateSubscriptionLoginCredential from './update_subscription_login_credential.sql'
import updateSubscriptionLoginExchange from './update_subscription_login_exchange.sql'
import updateSubscriptionLoginPosted from './update_subscription_login_posted.sql'

/** Typed SQL queries owned by `credentials`. */
export const queries = {
  deleteCredentialGrant,
  deleteSubscriptionLogin,
  deleteSubscriptionLoginClaim,
  deleteSubscriptionLoginRefusal,
  deleteSubscriptionLoginsExpired,
  getCredentialById,
  getProviderCredential,
  getSubscriptionClient,
  getSubscriptionLogin,
  insertCredential,
  insertCredentialGrantIgnore,
  insertRefreshFailureAudit,
  insertRegistrationAudit,
  insertRevocationAudit,
  insertSubscriptionClient,
  insertSubscriptionLoginClaim,
  listProviderAgents,
  listProviderCredentials,
  updateClaimCredentialLease,
  updateCredentialLastUsed,
  updateCredentialModifyApiKey,
  updateCredentialModifyOauth,
  updateRefreshFailure,
  updateReleaseCredentialLease,
  updateReleaseUnchangedProviderLease,
  updateRevokeCredential,
  updateRevokeProviderCredentials,
  updateSubscriptionLoginAbandon,
  updateSubscriptionLoginCredential,
  updateSubscriptionLoginExchange,
  updateSubscriptionLoginPosted,
} as const
