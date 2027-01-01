# Shared Instructor Portal

Jeff chose a shared portal on 1 January 2027 for [finding 18](../../reports/2026-12-30-launch-readiness.md#p1--before-public-launch). An Iris-only portal would prevent another approved instructor from handling a booking or recording money. The existing shared portal also lets that instructor change the receiving instructions and grant access. Keep operations shared and reserve global administration for verified Iris.

| Who | May do |
|---|---|
| Verified Iris | All existing operations, global Settings including instructor access, payment instructions and points rules, and publishing refund, privacy and terms versions. Keep the existing verified user ID binding. |
| Other verified, currently listed instructors | Existing work in Actions, Trips and Money, including booking details and declarations, individual trip settings, ordinary payments and refunds. Existing restrictions on the Divers directory, invitations, manual awards, payment corrections and protected roster changes continue. |
| Everyone else | No instructor access. Preserve the ordinary rules for each diver’s own My Okim and documents. |

Keep the two sources of access in [decision 23](../../design/MVP-SPEC.md). Show deployment addresses separately as read-only. Iris edits only the stored list. Removing a stored address takes effect for subsequent protected requests unless the deployment also authorizes it. Identify overlaps honestly and prevent Iris from removing her own last source of access. An old edit must not restore a removed address. Do not change any real list, assign an owner, or change deployment configuration.

Authorize reads, mutations and policy routes on the server. Never use a hidden tab as the permission check. Preserve the seven-day session setting and existing sign-in paths. A page already delivered may remain visible until navigation or refresh. Before a pilot, verify the actual owner binding and both lists with Iris, including which people can see sensitive details or handle real funds.

## Removal and verification

1. Check which addresses are configured for the deployment and which were saved in the portal. Review overlaps and remove unintended entries from each source. A deployment change needs separate approval.
2. After removing the last matching entry, use the already-open instructor session to request the portal again. Verify that new requests for instructor-only pages and operations fail. A verified diver may continue to use their own account.
3. Confirm that Iris can still open Settings. Verify an expired session requires sign-in and that ordinary members cannot administer anything. Test with synthetic data before a release.
4. Do not treat portal removal as changing a diver’s historical identity or making an instructor eligible for a manual award. The directory also excludes previously stored instructor roles.
