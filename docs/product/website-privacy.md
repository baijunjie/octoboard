# Website privacy

## Privacy disclosures

The privacy page identifies the project's shared author as the operator, using the same name as the developer's
statement and footer copyright in every language without translating it, and gives `support@octoboard.dev` for
privacy questions.
The page and its Markdown version show the policy revision date, December 28, 2026, in all 17 languages.
The date stays the same across builds, visits and time zones. The policy covers the following topics.

- settings stored locally and session data on the computer running the agents. The app does not upload code or conversations
  to servers operated by the project;
- third-party agents and tools, which can send data to their configured providers under those providers' policies;
- repository operations, including remote status checks, which can contact configured Git remotes;
- task information passed between agent sessions, which can consequently reach more than one provider;
- the static website, which uses a same-site cookie to remember the selected or detected language for one year, and
  uses Google Analytics to understand website visits only if the visitor allows it when the site asks, Google
  Analytics then setting cookies and sending usage data to Google; declining before allowing prevents it from
  loading; the answer is remembered in a cookie for one year and can be changed with the analytics settings in the
  site footer; withdrawing consent stops further analytics from the current page and removes
  its Google Analytics cookies (see "Analytics consent"); GitHub Pages also logs visitor IP
  addresses for security, with a link to GitHub's privacy statement;
- information voluntarily supplied through email or GitHub Issues, including the visibility of public issues;
- SSH and direct connections, including what the pairing service can see and retain (see "Remote connections and data").
- the iPhone and iPad app and its optional push service, including how to request deletion.

The local-data explanation is not a promise that all workflow data remains on one device. There is no separate
website terms page; the software's license is linked separately from the privacy policy.

## iPhone and iPad

The page explains what can enter device backups, which keys stay in the device keychain, how entered credentials
stay in memory and why the app uses the camera, Face ID and local network. Attachments can reach the selected
computer before the message is sent. Its administrator handles remote deletion. Apple processes TestFlight
diagnostics and feedback and shares them with the developer. With permission the app adds a public key to the
computer’s `authorized_keys`. Removal can fail, leaving the key there.

Allowing notifications automatically registers compatible connected computers. The page identifies the operator’s
Cloudflare-hosted service and Apple’s delivery role, the identifiers, encrypted device tokens, event metadata,
delivery outcomes and usage counters involved, and how token and IP hashes enforce limits. It distinguishes generic
push notifications from previews generated on the device that can show device, session, project or task names
and reasons for failure. These data support delivery, deduplication, abuse prevention and revocation, with no advertising or tracking.

The page gives the service’s retention periods for device tokens, ended registrations, unused pairing requests,
delivery records, counters and IP hashes, including hourly cleanup (see [Retention](../../apps/push-worker/README.md#retention)).
It explains how to request cancellation by removing a saved computer or disabling notifications and reopening the
app online. Failed requests retry on opening the app or reconnecting. Disconnecting leaves notifications active.
The page advises removing devices before uninstalling to revoke each device’s push registration and delete its SSH
key. The separate push signing key can remain in the keychain after uninstallation. The page gives a deletion
contact. Cloudflare recovery copies can persist for up to 30 more days under
[point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). See [Notification settings](notification-settings.md).

## Analytics consent

The site uses Google Analytics only once the visitor allows it. Until the visitor has answered, nothing from Google is
loaded on any page.

On each content page, in every language, a visitor who has not answered sees a prompt at the bottom of
the window. It asks whether Google Analytics may be used, says that it sets cookies and sends usage data to Google and
is not loaded unless allowed, links to that language's privacy page in a separate paragraph, and offers Allow and
Decline as buttons of equal weight. The prompt is a labelled region, not a dialog: the page behind it stays usable,
and it stays until it is answered. The unlocalized 404 page never shows it. The prompt appears only with JavaScript;
without it, nothing is asked and Google Analytics is not loaded. Its copy is translated into all 17 languages.

The answer is kept for one year in the same-site cookie `octoboard_analytics_consent`, set for the whole site:

- `granted`: Google Analytics loads at once on the page where Allow was chosen, and on every page opened afterwards,
  the 404 page included.
- `denied`: Google Analytics is not loaded, and the prompt does not appear again by itself.

With no answer kept, including once the cookie has expired, the prompt appears again.

The content page footers end their navigation with an analytics settings button that reopens the prompt,
whatever the earlier answer, and identifies whether the prompt is open. Choosing Allow there loads Google Analytics
at once. Choosing Decline after allowing stops Google Analytics from sending anything more from that page and removes
its cookies (`_ga` and `_ga_<measurement ID>`) from the page's host and each of its parent domains.

While the prompt is shown, the page reserves space at its bottom as tall as the prompt and its clearance from the
window's edge, so that an element brought into view by keyboard focus stops above the prompt and the footer can scroll
clear of it.

Focus:

- Shown on a first visit, the prompt does not take focus.
- Reopened from the footer, the prompt takes focus, even when it is already open; answering it then returns focus to
  the analytics settings button.
- Otherwise, answering with the keyboard or a screen reader returns focus to where it was before it entered the
  prompt, or to the analytics settings button when that place is gone or focus came from nowhere. Answering with a
  pointer on a button that did not already hold focus leaves focus where it is.

A development build of the site never loads Google Analytics, whatever the answer.

## Remote connections and data

When a user connects over SSH to a Linux server or another computer they manage, sessions and their data
stay on the host and the interface travels directly over SSH. The desktop app keeps its saved remote devices and
downloaded file copies locally. After the user signs in, it asks before adding a key of the device's own: only if the
user agrees does it keep the device's private SSH key in the macOS login keychain or Windows Credential Manager and add
the public key to the remote user's authorized keys on the host, and turning that key off, removing the saved remote
device or changing its host, port or user removes both; if the host cannot be reached then, the page says the app tells
the user that the public key may still be on it. It does not store the SSH password. See
`docs/product/remote-daemons.md` and `docs/product/links-and-files-in-a-remote-window.md`.

For direct connections, session traffic passes between the devices. During pairing and reconnection,
`direct.octoboard.dev` can see IP addresses, timing, room IDs, public keys, candidate addresses and certificate
fingerprints. Reusing a public key can link attempts. Cloudflare provides the infrastructure and sees the public
address of each device that uses STUN to discover it.

The service stores no messages or raw addresses. A registration retains room IDs, public keys and hashes for up
to 24 hours. Abuse prevention counters use rolling windows and UTC calendar days. The service clears expired
records hourly. Cloudflare can recover deleted records for up to 30 days.
