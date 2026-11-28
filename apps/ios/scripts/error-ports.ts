// The desktop's modules the app's failure classification and issue report port, loaded as one module graph by the
// generator of their case tables (`error-cases.mjs`): loaded apart, each would hold its own `CodedError` class, and a
// failure made with one would not be an instance of another's.
export * as recovery from "../../../packages/ui/src/errors/errorRecovery.ts";
export * as presentation from "../../../packages/ui/src/errors/errorPresentation.ts";
export * as report from "../../../packages/ui/src/errors/issueReport.ts";
export * as text from "../../../packages/ui/src/errors/errorText.ts";
export * as coded from "../../../packages/ui/src/errors/codedError.ts";
export * as codes from "../../../packages/ui/src/errors/codes.ts";
