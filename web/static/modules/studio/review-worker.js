/* Same-origin worker: expensive exact comparisons never block the editor. */
import { RoundtableReviewMetrics } from "./review-metrics.js";

self.onmessage = function (event) {
  const request = event.data || {};
  try {
    self.postMessage({ id: request.id, metrics: RoundtableReviewMetrics.analyze(request.diff, request.path) });
  } catch (_) {
    self.postMessage({ id: request.id, metrics: { status: 'unavailable', document: false, lines: null, reason: 'worker-comparison-failed' } });
  }
};
