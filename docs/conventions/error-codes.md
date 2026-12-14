# Error code conventions

Declaring codes in the daemon, giving each its record, wording and remedy in the UI, and raising the UI's own failures.
Where an error is shown is in `docs/conventions/ui-standard.md`; the wire shape of `error` and `session_notice` is in
`apps/daemon/PROTOCOL.md`, "Coded messages".

## General principles

- **Every failure told to a person is a stable code with params, worded only in the catalogs**, whether it comes in
  `error` or `session_notice` or in a field of a record (a test's outcome, a sign-in's state). The daemon's English
  text, and a server's own words, are for the log and a detail line only, and a code read by every client cannot
  change meaning.
- **A refusal the user can fix carries a remedy.** A code whose record gives none is shown as an unexpected failure,
  which tells the user to file an Issue.
- **A failure's `cause` is read only through its normaliser.** A daemon newer than the client may send a cause it does
  not know, and only the normaliser gives every reader the same fallback.

## Daemon codes

What a client receives (a stable `code` and `params` on every `error` and `session_notice`, the English `message`, the
param conventions, what a code may never change, `internal_error`) is specified in `apps/daemon/PROTOCOL.md`, "Coded
messages". What code must do to meet it:

- **A core code is a `pub const NAME: Code = Code("code")` in `apps/daemon/src/protocol/codes.rs`**, in the module of
  its kind (`error_code`, `notice_code`, `models_unavailable_code`, `quota_unavailable_code`, `login_failure_code`).
  Every wire `code` field is a `Code`, made only there; a code a record stores and reads back (a scheduled task run's
  failure) is a `String` written from a `Code`'s `as_str()`, since a `Code` cannot be rebuilt from storage. A new
  reading of a situation is a new code, never a changed one.
- **A failure becomes an `error` reply only through `src/protocol/errors.rs`**, and is raised as a `CodedError`.
- **Translatable words are never baked into params.**
- **A code that names a provider for a client to act on (an account to log in, an agent to open) carries the provider's
  wire id as `agent_id`**, beside `agent`, the label a client shows. Not: a client mapping the label back to an id, or
  `agent` repurposed to hold the id (`provider_unsupported` is the one code that does, as `apps/daemon/PROTOCOL.md`,
  "Coded messages", says).
- **The param that carries the situation of a code covering several is named `cause`**, never `reason`, `reason_code` or
  `title`: `report_failed_launch` overwrites those on a launch failure. Its values are a fixed vocabulary. A code that
  wraps another failure is the exception: it carries that failure as `reason` and `reason_code` (`CodedError::nesting`),
  which the UI reads as the record's `nested` facet.
- **A condition the daemon finds outside a request's reply goes out with a code**, never a plain `anyhow` error (which
  goes out as `internal_error`, shown as a possible bug). About a session:
  `state.broadcast(Notice::new(code, message, params).about(&session_id))` with a `notice_code`; about no session:
  `Event::from_error(None, &CodedError::raised(code, message, params))` with an `error_code`.
- **Store code returns the store's `Result` (`src/store/failure.rs`), and a rusqlite error reaches `?` as itself**,
  never wrapped into `anyhow` first (`.context()`, `anyhow::Error::from`), which skips the classification. A caller
  outside the store unwraps with `Ok(store.x()?)`. Why: the daemon also opens agents' own SQLite files, whose failures
  must not be reported as Octoboard's data folder. Opening and migrating the store at startup, which has no reply to
  classify for, may wrap errors with context.

## Provider codes

- **A code only one provider raises is a `ProviderCode` named `provider.<id>.<code>`**, a `pub const` of
  `src/providers/<id>.rs`, listed in that descriptor's `codes`, and made only through `Code::of_provider`. Core codes
  are not namespaced. Not: a core code named after the provider.
- **Its record and wording are in the provider's presentation module** (`packages/ui/src/providers/<id>.ts`): the record
  in `codes`, the words in every language of `messages`, keyed by the code itself (`provider.<id>.<code>`, no `daemon.`
  before it).
- **A remedy of the code's own, where it has one, is `provider.<id>.<code>.remedy`, named as the record's `recovery`.**
  Not every provider code has one: a record may instead use a recovery group, `"none"`, or `"account"`. It may use the
  code's own params (`codeParams`, `uiParams`) beside `agent`, the module's `recoveryReferences`, the recovery params
  and the global placeholders, none of which a code param may share a name with (a record's own `uiParams.agent`, the
  module's label, is the same value). Every surface that shows a code's remedy draws it (the alert, a failure mark's
  popover), so it is worded to hold wherever the code is raised.

## The UI's record of a daemon code

- **A daemon code gets its record (`CODES` in `packages/ui/src/errors/codes.ts`) and its words (`daemon.<code>`) in the
  change that adds it**, as `packages/ui/src/daemonCodes.test.ts` checks; the rules below are what it cannot check.
- **Give the record a `recovery`, or say why none.** Reuse an `ErrorRecovery` group or add one with
  `error.recovery.<name>` in every catalog; the group's general remedy goes in that text, never in `daemon.<code>`.
  `causeOnly` is for a refusal whose sentence says why; `unexpected: "<why>"` only where the unexpected alert is right
  (a refusal of a request the window never makes, a failure the daemon did not foresee, or one classified by another
  code or `cause` it carries); `none` for a refusal the user can fix whose own sentence says it all.
- **An `unexpected` code's message states only what happened** (what was refused or failed), never a remedy or a
  guess at the cause: the unexpected alert already says what to do, and a remedy in the sentence contradicts it.
- **The daemon's English free text (an `anyhow` message, `message`, a param carrying a system's wording) never goes into
  a catalog sentence**; it is shown only as the alert's detail. Why: a sentence in the user's language with English
  inside reads as broken, and that text is not worded for users.
- **A remedy that must hold whatever the operating system's text says gets an early return in `classifyError`** ahead
  of the signature check, and the code is covered in `errorRecovery.test.ts` with a signature where the daemon puts
  it (its `detail`, or the message where the code sends none).
- **A code worded by a param uses `variantOf`**, with `daemon.<code>.<variant>` per variant; the code's own key is
  worded for any variant (what an unknown variant shows), never as a placeholder.
- **A notice shown as an error alert sets `failureNotice: true`**; nothing else makes it one.
- **A notice that is no failure but has to be read before the user goes on sets `acknowledgedNotice: true`**, never
  `failureNotice`: it is shown in the same alert until dismissed, titled "Session notice" unless it has an `alertTitle`,
  with its record's remedy where it has one and none otherwise. A provider's record may set it. Mark one only where a
  toast that closes by itself would lose what the user has to know (rules of theirs that are not in force, a path to
  act on); every other notice stays unmarked, a toast, which draws no remedy: its record gives none (`recovery` unset,
  except on a code the daemon also raises as an error, which keeps the `recovery` that route needs), and its own
  sentence says what to do.
- **Never add a per-code flag to force a code's catalog sentence**: a code is worded once every placeholder of its
  sentence is present (`isWordedFailure`).
- **A code with a step of its own sets `recoveryLine: true`** and has `.summary`, `.recovery` and the combined
  `daemon.<code>` keys.
- **A word the sentence names that the daemon does not send is a fixed `uiParams` entry**; if it varies with where the
  code is shown (the agent), it is put into the params at every place that words the code (`daemonMessage` and the
  raised `CodedError`). Why: with it missing, `isWordedFailure` takes the error as unworded and no test fails.
- **A code covering situations the user fixes differently sends a `cause`, and `classifyError` picks the remedy from
  `SOURCE_CAUSE_RECOVERY`**, never an explicit `recovery` at the call sites, so every route that raises the code gets
  it. The vocabulary is a closed type with a normaliser in `packages/ui/src/errors/causes.ts`; the table is keyed by
  that type, and both defaults (unknown cause, no cause) are covered in `errorRecovery.test.ts`.
- **Every reader of a coded failure's `params.cause` goes through that code's normaliser in
  `packages/ui/src/errors/causes.ts`**, whatever the cause picks (a remedy, a record's `variantOf`, a line of wording,
  a branch in a component), and so does a reader of a typed protocol field that carries the same vocabulary (the
  `account_sharing` event's `failure.cause`); never a comparison of the raw value, or a list of its values, at the
  reader. A normaliser whose unknown cause is worded by the code's own key returns `undefined`; one with a catch-all
  cause (`other`) returns that.
- **A `.summary` adds what the alert's title does not say.** Where it would repeat the title, the record is
  `noSummary: true` and the body starts with the remedy; keep it where the code is also shown with no title (a pane's
  failure, a mark's popover, beside a field), as `models_command_failed` and `quota_command_failed` do. A record with
  `detailBlock: true` has a `.summary` for every variant that could arrive with `detail` (the normaliser's
  unknown-cause default included), never dropped as unused unless the code is `noSummary`.
- **A code of a quota reading, a models list or a login needs only its message facets, with no recovery group**
  (`models_unavailable_code`, `quota_unavailable_code`, `login_failure_code`). Why: it is shown where it is read, so a
  group's general remedy does not apply. A provider code raised there too may still have its own `.remedy`, worded to
  hold both where it is read and where it is raised, since the surfaces that show the reading show it.
- **A remedy done in Settings' Agent accounts section gets a case in `recoveryAction`**
  (`packages/ui/src/components/alerts/ErrorGuidance.tsx`), and the recovery text says only what to do there.

## Raising a failure in the UI

- **Raise an error alert only through `raiseError` or `alertFailure`** (`src/components/alerts/raiseError.tsx`), passing
  `session` for a failure about a session, even where a dialog or row named it when the action started: the alert names
  the session from the store as it shows, and an action raised from a shortcut or after its dialog closed has nothing
  else on screen that says which session failed; alerts are drawn through `ErrorAlert`, `FailureAlert` and
  `ChoiceWarning`. Where an action goes through a dialog, `useDialogAction` or the `errorTitle` of `ConfirmDialog` and
  `RenameDialog` take the title. Daemon broadcasts and failures shown as notifications go through
  `broadcastNotification` (`src/store/notifications.ts`). Leave `session` out where the message already names the
  session it is about, or another session that may share its name.
- **Every route that raises an alert passes a title naming what failed**, with its key in every catalog. The routes are
  `raiseError`, `alertFailure`, `errorAlerts.report` called directly, `useDialogAction`'s `errorTitle`, and the
  `errorTitle` of `ConfirmDialog` and `RenameDialog`. Leave it undefined only in the cases `AlertOptions` lists: the
  alert is otherwise titled with a generic "Error", and `title: undefined` type-checks, so the compiler does not catch
  it. Pass a title even where the failure usually has a code with its own `alertTitle`; the call site's covers every
  other failure. Not: `alertFailure({ title: undefined })`.
- **A failure the UI itself detects or words is raised as `new ActionableError(message, recovery, { cause, detail })`**
  (`src/errors/actionableError.ts`), or with the route's `recovery` option (`"none"` where the body already says what to
  do). Not: a string, a plain `Error`, or a `CodedError` whose record gives no remedy: the alert calls it a bug. A plain
  `Error` is allowed where the failure is deliberately unexpected and a comment at the raise says so.
- **A call-site `recovery` that fits only some codes is chosen in one function in `errors/errorRecovery.ts` that every
  route calls** (`hostPathRecovery`, `pathLinkRecovery`), never in a code set at the call site. A remedy that depends
  on why the daemon refused goes by the code's `cause` in `classifyError`, not here.
- **A request that writes only the application's own data derives its remedy with `appDataRecovery`**:
  `alertAppDataFailure(title)` in a catch handler, `errorRecovery={appDataRecovery}` on `ConfirmDialog` or the third
  argument of `useDialogAction` on every confirm path. Keep the ordinary route where the action also writes to a folder
  the user chose.
- **The outcome of a long-running action the user started is raised from window-lifetime code**, not from the surface
  that sent the request (which may be closed by then): record in client store state that this window started it, keyed
  by what tells the run from an earlier one (the status's `started_at`), clear it when the request is refused, raise the
  outcome from a component `App` mounts for the window's life (`AgentCliUpdateAlerts`, `LoginPageOpener`), and on a
  fresh `snapshot` keep a record whose run is running or already ended.
