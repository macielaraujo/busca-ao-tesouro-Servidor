const defaultCheckpoints = [
  { checkpointId: 1, clue: "Procure onde a luz indica o começo da aventura." },
  { checkpointId: 2, clue: "A próxima pista está próxima de algo que abre caminhos." },
  { checkpointId: 3, clue: "O tesouro aguarda onde histórias e descobertas se encontram." },
];

export function loadRoute() {
  const configured = process.env.GAME_SEQUENCE;
  const sequence = configured ? JSON.parse(configured) : defaultCheckpoints.map(({ checkpointId }) => checkpointId);
  if (!Array.isArray(sequence) || sequence.length === 0 ||
      !sequence.every((id) => Number.isInteger(id) && id >= 1 && id <= 65535)) {
    throw new Error("GAME_SEQUENCE deve ser um array JSON não vazio de IDs entre 1 e 65535");
  }
  if (new Set(sequence).size !== sequence.length) throw new Error("GAME_SEQUENCE não pode repetir checkpoints");
  const clues = new Map(defaultCheckpoints.map((checkpoint) => [checkpoint.checkpointId, checkpoint.clue]));
  return sequence.map((checkpointId) => ({
    checkpointId,
    clue: clues.get(checkpointId) ?? `Enigma da pista ${checkpointId}`,
  }));
}

export const checkpointIds = () => loadRoute().map(({ checkpointId }) => checkpointId);
