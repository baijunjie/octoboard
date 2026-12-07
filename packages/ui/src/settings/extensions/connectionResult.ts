// How the result of a connection test of an MCP server reads: one normaliser and one set of words for every place that
// shows it (the row's status, its details, an editor's footer).
import type { StatusBadgeColor } from "../../components/status/StatusBadge";
import type { Translate } from "../../i18n/catalog";
import type { ConnectionCheck, ConnectionFailure, ConnectionResult } from "../../protocol";
import { knownValues } from "../../values/knownValue";

const isKnownResult = knownValues<ConnectionResult>({ connected: true, auth_required: true, unreachable: true, failed: true, left_out: true });

/** How a test ended; a result this build does not know (a newer daemon's) reads as failed, which says only that the server
 * did not connect. */
export function connectionResult(connection: ConnectionCheck): ConnectionResult {
  return isKnownResult(connection.result) ? connection.result : "failed";
}

/** The words of a result, without the tools a connected server listed. */
export function resultWords(t: Translate, result: ConnectionResult): string {
  switch (result) {
    case "connected": return t("settings.extensions.connection.connected");
    case "auth_required": return t("settings.extensions.connection.authRequired");
    case "unreachable": return t("settings.extensions.connection.unreachable");
    case "failed": return t("settings.extensions.connection.failed");
    case "left_out": return t("settings.extensions.connection.leftOut");
  }
}

export const RESULT_COLOR: Record<ConnectionResult, StatusBadgeColor> = { connected: "success", auth_required: "warning", unreachable: "danger", failed: "danger", left_out: "default" };

const isKnownFailure = knownValues<ConnectionFailure>({
  http_status: true, sign_in_needed: true, timed_out: true, connect_failed: true, request_refused: true, session_ended: true, no_answer: true,
  answer_not_json: true, tools_not_a_list: true, output_too_large: true, no_sse_endpoint: true, command_not_found: true, start_failed: true,
  process_exited: true, server_error: true, internal_error: true, transport_failed: true,
});

/** What a test that did not connect found, in words: the failure's own sentence with the number it names (`status`, `exit_code`)
 * where it has one. Nothing for a failure this build does not know (a newer daemon's) or none given: the result's own words
 * then say all there is. */
export function failureWords(t: Translate, connection: ConnectionCheck): string | undefined {
  const { failure, status, exit_code: code } = connection;
  if (!isKnownFailure(failure)) return undefined;
  switch (failure) {
    case "http_status": return status === undefined ? t("settings.extensions.connection.failure.httpStatusNoCode") : t("settings.extensions.connection.failure.httpStatus", { status });
    case "sign_in_needed": return t("settings.extensions.connection.failure.signInNeeded");
    case "timed_out": return t("settings.extensions.connection.failure.timedOut");
    case "connect_failed": return t("settings.extensions.connection.failure.connectFailed");
    case "request_refused": return t("settings.extensions.connection.failure.requestRefused");
    case "session_ended": return t("settings.extensions.connection.failure.sessionEnded");
    case "no_answer": return t("settings.extensions.connection.failure.noAnswer");
    case "answer_not_json": return t("settings.extensions.connection.failure.answerNotJson");
    case "tools_not_a_list": return t("settings.extensions.connection.failure.toolsNotAList");
    case "output_too_large": return t("settings.extensions.connection.failure.outputTooLarge");
    case "no_sse_endpoint": return t("settings.extensions.connection.failure.noSseEndpoint");
    case "command_not_found": return t("settings.extensions.connection.failure.commandNotFound");
    case "start_failed": return t("settings.extensions.connection.failure.startFailed");
    case "process_exited": return code === undefined ? t("settings.extensions.connection.failure.processExited") : t("settings.extensions.connection.failure.processExitedCode", { code });
    case "server_error": return t("settings.extensions.connection.failure.serverError");
    case "internal_error": return t("settings.extensions.connection.failure.internalError");
    case "transport_failed": return t("settings.extensions.connection.failure.transportFailed");
  }
}
