import websocket from "@fastify/websocket";
import { verifyToken } from "./auth.js";
import { getMembership } from "./access.js";
import { joinRoom, leaveRoom, leaveAll } from "./broadcast.js";

const AUTH_WAIT_MS = 10000;
const MAX_FRAME_BYTES = 16 * 1024;
const BOARD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function expired(socket) {
  return typeof socket.taskoraExp === "number" && Date.now() / 1000 >= socket.taskoraExp;
}

export async function registerWebSocket(app) {
  await app.register(websocket, { options: { maxPayload: MAX_FRAME_BYTES } });

  app.get("/ws", { websocket: true }, function (socket, request) {
    if (request.query && typeof request.query.token === "string" && request.query.token !== "") {
      socket.close();
      return;
    }

    let user = null;
    let pending = false;
    const timer = setTimeout(function () {
      if (!user) {
        socket.close();
      }
    }, AUTH_WAIT_MS);

    socket.on("message", function (raw) {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch (err) {
        return;
      }

      if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
        return;
      }

      if (!user) {
        if (pending) {
          return;
        }
        if (msg.type !== "auth" || typeof msg.token !== "string") {
          clearTimeout(timer);
          socket.close();
          return;
        }
        let payload;
        try {
          payload = verifyToken(msg.token);
        } catch (err) {
          clearTimeout(timer);
          socket.close();
          return;
        }
        pending = true;
        app.db
          .prepare("SELECT id, email, name FROM users WHERE id = ?")
          .get(payload.id)
          .then(function (row) {
            if (!row || socket.readyState !== 1) {
              socket.close();
              return;
            }
            if (typeof payload.exp === "number" && Date.now() / 1000 >= payload.exp) {
              socket.close();
              return;
            }
            user = { id: row.id, email: row.email, name: row.name };
            socket.taskoraUserId = row.id;
            socket.taskoraExp = payload.exp;
            clearTimeout(timer);
            socket.send(JSON.stringify({ type: "auth-ok" }));
          })
          .catch(function () {
            socket.close();
          });
        return;
      }

      if (expired(socket)) {
        socket.close();
        return;
      }

      const validBoardId = typeof msg.boardId === "string" && BOARD_ID.test(msg.boardId);
      if (msg.type === "join" && validBoardId) {
        getMembership(app.db, msg.boardId, user.id)
          .then(function (member) {
            if (expired(socket)) {
              socket.close();
              return;
            }
            if (!member) {
              socket.send(JSON.stringify({ type: "error", error: "Accès refusé" }));
              return;
            }
            joinRoom(msg.boardId, socket);
            socket.send(JSON.stringify({ type: "joined", boardId: msg.boardId }));
          })
          .catch(function () {
            socket.send(JSON.stringify({ type: "error", error: "Erreur serveur" }));
          });
      }

      if (msg.type === "leave" && validBoardId) {
        leaveRoom(msg.boardId, socket);
      }
    });

    socket.on("close", function () {
      clearTimeout(timer);
      leaveAll(socket);
    });
  });
}
