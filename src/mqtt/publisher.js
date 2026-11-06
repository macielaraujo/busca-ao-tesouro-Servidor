// QoS 1 confirma entrega ao broker, não o acionamento físico da ESP.
export function createPublisher(client, { timeoutMs = 10000, isReady = () => client.connected } = {}) {
  return (topic, message) => new Promise((resolve, reject) => {
    if (!client.connected || !isReady()) return reject(new Error("MQTT unavailable"));
    let settled = false;
    let messageId;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.removeListener("close", abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => {
      finish(new Error("MQTT connection closed before acknowledgement"));
      if (messageId != null) client.removeOutgoingMessage(messageId);
    };
    const timer = setTimeout(() => {
      finish(new Error("MQTT acknowledgement timeout"));
      if (messageId != null) client.removeOutgoingMessage(messageId);
    }, timeoutMs);
    client.once("close", abort);
    try {
      // O cliente utiliza o armazenamento padrão em memória. A alocação do ID
      // é síncrona e consultada antes de qualquer outro comando nesta conexão.
      client.publish(topic, JSON.stringify(message), { qos: 1, retain: false }, finish);
      if (!settled) messageId = client.getLastMessageId();
    } catch (error) { finish(error); }
  });
}
