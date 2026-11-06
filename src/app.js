import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import cors from "cors";
import express from "express";
import { Server } from "socket.io";
import { RoomManager, RoomError } from "./game/room-manager.js";

export function createGameServer({ manager, isMqttConnected, adminToken = "", corsOrigin = "*", trustProxy = false }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: corsOrigin }, maxHttpBufferSize: 4096 });
  const rooms = new RoomManager(manager);
  app.use(cors({ origin: corsOrigin }));
  app.use((_, response, next) => { response.set("Cache-Control", "no-store"); next(); });
  app.use(express.json({ limit: "4kb" }));
  // Limita tentativas de descoberta de código; o mapa tem tamanho limitado.
  const attempts = new Map();
  app.use("/api/rooms", (request, response, next) => {
    // Tentativas de entrada não podem impedir o organizador de encerrar a sala.
    if (request.method !== "POST" || !["/", "/join"].includes(request.path)) return next();
    const key = request.ip;
    const now = Date.now();
    let attempt = attempts.get(key);
    if (!attempt || now - attempt.at > 60_000) {
      if (attempts.size >= 10000) attempts.clear();
      attempt = { at: now, count: 0 }; attempts.set(key, attempt);
    }
    if (++attempt.count > 30) return response.set("Retry-After", String(Math.max(1, Math.ceil((60_000 - now + attempt.at) / 1000))))
      .status(429).json({ message: "Muitas tentativas. Aguarde um minuto e tente novamente." });
    next();
  });
  const route = (handler) => (request, response, next) => Promise.resolve().then(() => handler(request, response)).catch(next);
  const requireMqtt = () => {
    if (!isMqttConnected()) throw new RoomError(503, "O servidor está sem conexão com as pistas. Tente novamente em instantes.");
  };
  const bearer = (request) => /^Bearer ([a-f0-9]{64})$/i.exec(request.get("Authorization") ?? "")?.[1] ?? "";
  app.get("/health", (_, response) => response.json({ ok: true, mqttConnected: isMqttConnected(), roomsVersion: 1 }));
  app.post("/api/rooms", route(async (_, response) => {
    requireMqtt();
    response.status(201).json(await rooms.create());
  }));
  app.post("/api/rooms/join", route((request, response) => {
    response.json(rooms.join(request.body?.code));
  }));
  app.get("/api/rooms/:code", route((request, response) => {
    rooms.authorize(request.params.code, bearer(request));
    response.json(rooms.state());
  }));
  app.post("/api/rooms/:code/end", route(async (request, response) => {
    rooms.authorize(request.params.code, bearer(request), true);
    requireMqtt();
    const code = rooms.current.code;
    await rooms.end(code, bearer(request));
    io.to(code).emit("room:closed", { roomCode: code });
    io.in(code).disconnectSockets(true);
    response.status(204).end();
  }));
  // Mantém operações de manutenção, sem permitir que clientes antigos ignorem a sala.
  const admin = (request, _, next) => {
    const supplied = Buffer.from(request.get("x-admin-token") ?? "");
    const expected = Buffer.from(adminToken);
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return next(new RoomError(403, "Operação administrativa não autorizada."));
    }
    next();
  };
  app.get("/api/game", admin, (_, response) => response.json(manager.publicState()));
  app.post("/api/game/start", admin, route(async (_, response) => {
    if (rooms.current || rooms.busy || manager.transitioning) throw new RoomError(409, "Encerre a sala ativa antes de iniciar outra partida.");
    requireMqtt(); response.status(201).json(await manager.start());
  }));
  app.post("/api/game/end", admin, route(async (_, response) => {
    if (rooms.busy || manager.transitioning) throw new RoomError(409, "Aguarde a operação atual terminar.");
    requireMqtt();
    if (rooms.current) {
      const { code, organizerToken } = rooms.current;
      await rooms.end(code, organizerToken);
      io.to(code).emit("room:closed", { roomCode: code });
      io.in(code).disconnectSockets(true);
    } else { await manager.end("administrator"); }
    response.status(204).end();
  }));
  app.use((_, response) => response.status(404).json({ message: "Endpoint não encontrado. Confira a versão do app e do servidor." }));
  app.use((error, _, response, __) => {
    if (error.type === "entity.parse.failed") return response.status(400).json({ message: "Envie um corpo JSON válido." });
    if (error.type === "entity.too.large") return response.status(413).json({ message: "A requisição excede o tamanho permitido." });
    const status = error.status ?? 503;
    if (status >= 500) console.error("game operation failed", error.message);
    response.status(status).json({ message: status >= 500 ? "Não foi possível concluir a operação. Verifique a conexão do servidor com as pistas." : error.message });
  });
  io.use((socket, next) => {
    try {
      const { code, token } = socket.handshake.auth ?? {};
      rooms.authorize(code, token);
      socket.data.roomCode = rooms.current.code;
      next();
    } catch (error) { next(new Error(error.message)); }
  });
  io.on("connection", (socket) => {
    const code = socket.data.roomCode;
    // A sala pode encerrar entre a autenticação e a conexão.
    if (rooms.current?.code !== code) return socket.disconnect(true);
    socket.join(code);
    const sendState = () => {
      if (rooms.current?.code === code) socket.emit("game:state", { type: "GAME_STATE", game: rooms.state() });
    };
    sendState();
    socket.on("game:request-state", sendState);
  });
  manager.onChange(() => {
    if (rooms.current) io.to(rooms.current.code).emit("game:state", { type: "GAME_STATE", game: rooms.state() });
  });
  return { app, server, io, rooms };
}
