import fs from "node:fs/promises";
import { v4 as uuidv4 } from "uuid";
import { authMiddleware } from "../auth.js";
import { requireMember } from "../access.js";
import { getBoardDetail } from "../boardDetail.js";
import { getUploadDir } from "../db.js";
import { resolveUploadPath } from "../security.js";
import { makeBoardExport, parseBoardImport } from "../boardTransfer.js";

export async function createExportImportRoutes(app) {
  app.get(
    "/api/boards/:id/export",
    { preHandler: authMiddleware },
    async function (request, reply) {
      const access = await requireMember(
        app.db,
        request.params.id,
        request.user.id
      );
      if (access.error) {
        return reply
          .code(access.error.code)
          .send({ error: access.error.message });
      }

      const detail = await getBoardDetail(app.db, request.params.id, {
        includeArchived: true,
        strictAttachments: true,
      });
      if (!detail) {
        return reply.code(404).send({ error: "Board introuvable" });
      }

      return makeBoardExport(app.db, detail);
    }
  );

  app.post(
    "/api/boards/import",
    { preHandler: authMiddleware },
    async function (request, reply) {
      const payload = parseBoardImport(request.body || {});
      const { columns, labels, description } = payload;
      const boardId = uuidv4();
      const now = new Date().toISOString();
      const title = payload.title + " (import)";
      const labelMap = new Map();
      const writtenFiles = [];

      try {
        await app.db.transaction(async function (tx) {
          await tx
            .prepare(
              "INSERT INTO boards (id, title, description, owner_id, created_at) VALUES (?, ?, ?, ?, ?)"
            )
            .run(boardId, title, description, request.user.id, now);
          await tx
            .prepare(
              "INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)"
            )
            .run(boardId, request.user.id, "owner");

          for (let i = 0; i < labels.length; i++) {
            const newId = uuidv4();
            if (labels[i].id) labelMap.set(labels[i].id, newId);
            await tx
              .prepare(
                "INSERT INTO labels (id, board_id, name, color) VALUES (?, ?, ?, ?)"
              )
              .run(
                newId,
                boardId,
                labels[i].name,
                labels[i].color || "#d4ff00"
              );
          }

          for (let c = 0; c < columns.length; c++) {
            const col = columns[c];
            const colId = uuidv4();
            await tx
              .prepare(
                "INSERT INTO columns (id, board_id, title, position, archived_at) VALUES (?, ?, ?, ?, ?)"
              )
              .run(
                colId,
                boardId,
                col.title || "Colonne",
                col.position != null ? col.position : c,
                col.archived_at || null
              );
            const cards = col.cards || [];
            for (let k = 0; k < cards.length; k++) {
              const card = cards[k];
              const cardId = uuidv4();
              const ownAssignment = card.assignee_id === request.user.id;
              await tx
                .prepare(
                  `INSERT INTO cards (id, column_id, title, description, position, due_date, archived_at, cover_color, assignee_id, imported_assignee_name)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  cardId,
                  colId,
                  card.title || "Carte",
                  card.description || "",
                  card.position != null ? card.position : k,
                  card.due_date || null,
                  card.archived_at || null,
                  card.cover_color,
                  ownAssignment ? request.user.id : null,
                  ownAssignment ? null : card.assignee_name
                );
              const lids = card.labelIds || [];
              for (let L = 0; L < lids.length; L++) {
                const mapped = labelMap.get(lids[L]);
                if (mapped) {
                  await tx
                    .prepare(
                      "INSERT INTO card_labels (card_id, label_id) VALUES (?, ?)"
                    )
                    .run(cardId, mapped);
                }
              }
              for (const checklist of card.checklists) {
                const checklistId = uuidv4();
                await tx.prepare(
                  "INSERT INTO checklists (id, card_id, title, position) VALUES (?, ?, ?, ?)"
                ).run(checklistId, cardId, checklist.title, checklist.position);
                for (const item of checklist.items) {
                  await tx.prepare(
                    "INSERT INTO checklist_items (id, checklist_id, text, is_done, position) VALUES (?, ?, ?, ?, ?)"
                  ).run(uuidv4(), checklistId, item.text, item.is_done, item.position);
                }
              }
              for (const comment of card.comments) {
                const createdAt = comment.created_at || now;
                await tx.prepare(
                  `INSERT INTO card_comments
                     (id, card_id, user_id, body, created_at, updated_at, imported_author_name)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`
                ).run(uuidv4(), cardId, request.user.id, comment.body,
                  createdAt, comment.updated_at || createdAt, comment.author_name);
              }
              for (const attachment of card.attachments) {
                const id = uuidv4();
                const storageName = id + "_" + attachment.filename;
                const filePath = resolveUploadPath(getUploadDir(), storageName);
                const target = await fs.open(filePath, "wx", 0o600);
                writtenFiles.push(filePath);
                try {
                  await target.writeFile(attachment.bytes);
                } finally {
                  await target.close();
                }
                await tx.prepare(
                  `INSERT INTO card_attachments
                     (id, card_id, filename, mime, size, storage_name, uploaded_by, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
                ).run(id, cardId, attachment.filename, attachment.mime, attachment.bytes.length,
                  storageName, request.user.id, attachment.created_at || now);
              }
            }
          }

          if (columns.length === 0) {
            const defaults = ["À faire", "En cours", "À tester", "Terminé"];
            for (let d = 0; d < defaults.length; d++) {
              await tx
                .prepare(
                  "INSERT INTO columns (id, board_id, title, position, archived_at) VALUES (?, ?, ?, ?, ?)"
                )
                .run(uuidv4(), boardId, defaults[d], d, null);
            }
          }
        });
      } catch (error) {
        const cleanup = await Promise.allSettled(writtenFiles.map((filePath) => fs.unlink(filePath)));
        if (cleanup.some((result) => result.status === "rejected")) {
          request.log.error("Nettoyage incomplet des pièces jointes de l’import annulé");
        }
        throw error;
      }

      return reply.code(201).send({
        id: boardId,
        title: title,
        description: description,
        owner_id: request.user.id,
        created_at: now,
        missing_attachments: payload.missingAttachments,
      });
    }
  );
}
