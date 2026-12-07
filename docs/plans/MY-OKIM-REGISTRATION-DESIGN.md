# My Okim registration invitations

Workflow agreed with Jeff on 7 December 2026. This design extends [MVP-SPEC decision 51](../design/MVP-SPEC.md). The fixed seven-day lifetime supersedes the earlier choice of expiry at issuance. For release status and the pending pilot check, see [project status](../STATUS.md#current-release-and-next-steps). [Implementation plan](MY-OKIM-REGISTRATION-IMPLEMENTATION-PLAN.md)

## Iris invites Mei on WhatsApp

Mei can book a Tioman course or fun dive with her team as a guest. An overseas diver can book a published departure as a guest. Iris uses the membership workflow when someone wants to join My Okim. A registration creates an ordinary diver account. It grants zero points and reserves zero trip places. Independently earned entitlements keep their existing rules.

1. Iris opens **Portal → Divers → Create invitation**. For a personal invitation she enters Mei’s email. From a trip roster she can select the individual diver and start with that diver’s email filled in. If an older roster lacks an individual address, ask Iris for it. Never substitute an organiser’s or payer’s address.
2. For a shareable invitation Iris only sets the number of new members who may join, a positive whole number including one. Anyone with the link can use it, including someone outside the original group. A personal invitation has exactly one place restricted to the specified mailbox.
3. Iris sees the expiry and can choose **Share to WhatsApp** or **Copy link**. WhatsApp opens with a short invitation from Iris and the registration link. She picks a person or group, can edit the message and taps Send herself. Okim requires no phone number and has no delivery or read receipt for this action. Both actions share the same invitation. [WhatsApp sharing](https://faq.whatsapp.com/5913398998672934/?locale=en_US)
4. Mei opens the link and sees who invited her and how to join. She enters her preferred name and her own email. A personal invitation checks the address she enters without revealing the intended recipient. Mei receives a single-use email link. Registration finishes when she verifies and Okim successfully creates her membership with her preferred name.
5. Mei arrives signed in to **My Okim**, with her preferred name visible even without bookings. If she uses a valid invitation from a specific trip checkout, verification returns her to that checkout. She still reviews and submits her booking. If the trip has closed meanwhile, show its current availability.

## One membership place left

Suppose Kai and Lin both request verification with one place remaining. Both may receive mail. The first valid verification to commit a new membership takes the place. The other sees that the invitation is full and can ask Iris for a fresh link. Link previews, visits, requests, retries, failed sends and abandoned emails use zero places. Two links for the same diver can produce only one first registration and one attribution.

## Returning, forwarding and recovery

| Situation | What the person can do |
| --- | --- |
| Already a member | Use ordinary sign-in from any invitation state, including full, expired or closed. A signed-in member can continue directly. Keep their name, role and membership intact. Count zero places. |
| Signed in to another account | Show the current account to its holder. Offer to continue with it or explicitly sign out to use another email. Never silently switch a signed-in account on an invitation callback. |
| Forwarded personal link or mistyped address | Give neutral guidance to check the address or ask Iris for a personal link. Protect the intended address and membership status. Only proof of the intended mailbox can complete this personal registration. |
| Forwarded shareable link | Accept the new diver while the link is open. Verify their own address and count one first registration. The public page never lists recipients. |
| Invitation expires or Iris closes it while verification is pending | Recheck when the email link is used. Explain the invitation ended and suggest asking Iris for a new link. No registration or capacity use through that invitation. |
| Verification email expires while invitation is still open | Request another verification email under the same invitation. The existing 15-minute email lifetime and the seven-day invitation lifetime run independently. |
| Name already taken | Follow the existing case-insensitive unique diver-name rule. Ask for a surname or initial and allow retry. Never finish a new invited membership with a blank name or charge a place on a collision. |
| Mail fails or a limit is reached | Offer retry or a wait instruction as appropriate. Preserve capacity. Do not claim mail was sent when the provider reported failure. |

## What Iris manages

**Divers** lists verified diver members, including people who joined previously or through another eligible route. Use the existing preferred name and verified email. Show a historical missing name honestly. The directory also lists overseas booking guests and Tioman roster divers as **Guest**. Match repeat visits and verified membership by the diver’s individual email. Historical entries without an individual email, or sharing one within a Tioman activity, stay separate. Guest rows show recorded unclaimed points deadlines and the matching personal invitation’s expiry or early closure in Malaysia time. Prefer the newest usable personal link when several exist. A shared link has no named recipient. An invitation alone does not create a guest directory entry. Only Iris may read the directory, per-link names or emails, or issue and manage these invitations. Other instructors keep their existing portal access. Apply the Iris check on the server to every read and mutation.

The invitations list distinguishes personal and shareable links and shows their status, expiry, and verified usage such as **4 of 5 used**. Iris can open a link’s details to see who actually joined through it. Display dates in Malaysia time. Each link expires exactly 168 hours after creation. Iris may close it early. A full link stays full. Issuing another link creates a separate record and preserves the first link’s usage history.

For an expired personal link, one **Replace invitation** action creates a fresh link for the same email, with seven days starting at replacement. Iris shares the new link herself. To correct a wrong email, close the old link and issue a new personal invitation. For a full group, create a new shareable invitation and choose its cap.

## Choices and implementation judgments

The owner chose WhatsApp sharing with a copy fallback. Copy alone would work across channels but adds a manual paste. Sending the initial invitation by email would duplicate the WhatsApp conversation and use the mail quota. Email is needed only when the diver asks to verify or sign in.

Reuse the current portal’s tab, dialog and roster patterns. Keep the fifth tab keyboard-accessible and usable on a narrow phone. Offer each screen and WhatsApp draft in the active English or Simplified Chinese locale. Keep user-entered names as supplied. Use the project’s existing name rules, sign-in sessions and claim processing. The implementation plan proposes the private owner binding, checkout handoff, send ceiling and storage details. These are engineering choices.

## Acceptance

Iris can invite Mei from WhatsApp or a roster, issue an untargeted one-place or multi-place link, see verified usage privately, close a link, and replace an expired personal invite in one action. Mei can finish on a different device with her verification email. A lost response or competing verification cannot leave a member without a name, double-count a registration or admit two new members into the final place. Existing guest booking, member and instructor sign-in, and earned-points journeys remain independently usable.
