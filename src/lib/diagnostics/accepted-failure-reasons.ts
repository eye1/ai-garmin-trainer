export const acceptedFailureReasons = {
  "stream-cleanup":
    "Closing a stream failed after its real outcome was already decided.",
  "observer-callback":
    "A progress or observation callback threw; the observed work must not change.",
  "caller-receives-failure":
    "A later queue entry runs although this earlier one failed; its own caller receives that failure.",
  "stored-metadata-unreadable":
    "Stored diagnostic metadata could not be read; it is reported as absent.",
  "optional-map-unavailable":
    "The optional Mapbox map could not be checked, loaded or removed; the standard route map stays shown.",
  "timer-no-replay":
    "A scheduled run failed; persistent state records it and the timer must not replay it.",
} as const;
