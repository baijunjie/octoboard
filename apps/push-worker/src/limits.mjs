// Budgets and lifetimes, in seconds unless the name says otherwise. Sized against the Free plan's daily quotas.
// Local measurements and remaining hosted checks are documented separately (README.md, "Limits").

export const MAX_BODY_BYTES = 4096;
/** How far a request's timestamp may be from the service's clock, either way. */
export const CLOCK_WINDOW = 300;

export const GRANT_LIFETIME = 10 * 60;
/** How long a binding lasts after the installation last enrolled or refreshed. */
export const BINDING_LIFETIME = 30 * 24 * 3600;
/** How long an ended binding still answers what became of it. Its device token is erased as it ends. */
export const ENDED_BINDING_KEPT = 30 * 24 * 3600;
export const MAX_EVENT_LIFETIME = 3600;
/** How long an occurrence is remembered after it expires, so a late repeat is recognised. */
export const OCCURRENCE_KEPT = 24 * 3600;
export const PURGE_INTERVAL = 3600;

export const RETRY_THROTTLED = 60;
export const RETRY_SERVER_ERROR = 15 * 60;
/**
 * How long sending rests after APNs refused the provider's identity or topic. One alert then goes out as a probe, so a
 * repair on Apple's side is noticed with no change here, at no more than one refused request in this time. Longer than
 * `PROVIDER_TOKEN_LIFETIME`, so a probe always carries a newly signed token.
 */
export const HALT_COOLDOWN = 3600;
export const APNS_TIMEOUT_MS = 10_000;
/** APNs refuses a provider token older than an hour and one replaced more often than every 20 minutes. */
export const PROVIDER_TOKEN_LIFETIME = 40 * 60;

export const MAX_BINDINGS_PER_DAEMON = 10;
export const MAX_BINDINGS_PER_PHONE = 10;

const HOUR = 3600;
const DAY = 24 * HOUR;
export const IP_PAIRS = { window: DAY, max: 16 };
export const DEPLOYMENT_PAIRS = { window: DAY, max: 250 };
export const DAEMON_SENDS = { window: DAY, max: 100 };
export const PHONE_SENDS = { window: DAY, max: 100 };
export const NEW_REQUESTS = { window: DAY, max: 1200 };
export const NEW_SENDS = { window: DAY, max: 500 };
export const DEPLOYMENT_REVOCATIONS = { window: DAY, max: 500 };
export const DAEMON_REQUESTS = { window: HOUR, max: 1200 };
export const INSTALLATION_REQUESTS = { window: HOUR, max: 60 };
export const BINDING_SENDS = { window: HOUR, max: 300 };
export const DEPLOYMENT_SENDS = { window: DAY, max: 2000 };
/** Pairing, enrolling and refreshing. */
export const DEPLOYMENT_CHANGES = { window: DAY, max: 2000 };
/** Every request but revocations, which keeps the rest of the platform's daily quotas for them. */
export const DEPLOYMENT_REQUESTS = { window: DAY, max: 4000 };
/** Revocations of one signer. They count against nothing else, so no other traffic can use up their share. */
export const REVOCATIONS = { window: HOUR, max: 120 };
