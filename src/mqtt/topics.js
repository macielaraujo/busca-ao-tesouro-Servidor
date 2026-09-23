export const checkpointBase = (gameId, checkpointId) =>
  `treasure/game/${gameId}/checkpoint/${checkpointId}`;

export const checkpointTopics = (gameId, checkpointId) => {
  const base = checkpointBase(gameId, checkpointId);
  return { event: `${base}/event`, command: `${base}/cmd`, status: `${base}/status`, telemetry: `${base}/telemetry` };
};

export const wildcard = (gameId) => `treasure/game/${gameId}/checkpoint/+/+`;
