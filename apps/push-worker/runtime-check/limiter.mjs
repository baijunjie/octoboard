import { WorkerEntrypoint } from "cloudflare:workers";

// Stands in for the rate limiting binding, which workerd does not have. It always lets a request through.
export default class extends WorkerEntrypoint {
  limit() {
    return { success: true };
  }
}
