import { constants } from "node:fs";
import fs from "node:fs/promises";
import { getUploadDir } from "./db.js";
import { isSafeCssColor, resolveUploadPath, sanitizeFilename } from "./security.js";

export const BOARD_FORMAT = "taskora-board-v2";
export const LEGACY_FORMAT = "taskora-board-v1";
// Nginx (Docker) accepte 3 Mio par défaut, backend 4 Mio.
export const BOARD_MAX_BYTES = 3 * 1024 * 1024;
const FILE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 5000;

export class BoardTransferError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function record(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BoardTransferError("Export invalide : objet attendu");
  }
  return value;
}

function list(value) {
  if (value == null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new BoardTransferError("Export invalide : liste attendue");
  }
  return value;
}

function str(value, fallback = "") {
  if (value == null || value === "") {
    return fallback;
  }
  if (typeof value !== "string" || value.includes("\0")) {
    throw new BoardTransferError("Export invalide : texte attendu");
  }
  return value;
}

function position(value, fallback) {
  if (value == null) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
    throw new BoardTransferError("Export invalide : position non entière");
  }
  return value;
}

function color(value, fallback) {
  const cleaned = str(value, fallback);
  if (!isSafeCssColor(cleaned)) {
    throw new BoardTransferError("Export invalide : couleur incorrecte");
  }
  return cleaned;
}

function attachmentBytes(value) {
  const encoded = str(value);
  if (!encoded || encoded.length > Math.ceil(FILE_MAX_BYTES / 3) * 4) {
    throw new BoardTransferError("Pièce jointe vide ou supérieure à 2 Mio");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > FILE_MAX_BYTES || bytes.toString("base64") !== encoded) {
    throw new BoardTransferError("Pièce jointe invalide");
  }
  return bytes;
}

export function parseBoardImport(body) {
  const input = record(body);
  const format = str(input.format);
  if (format && format !== BOARD_FORMAT && format !== LEGACY_FORMAT) {
    throw new BoardTransferError("Format de tableau non pris en charge");
  }
  if (Buffer.byteLength(JSON.stringify(input)) > BOARD_MAX_BYTES) {
    throw new BoardTransferError("Ce fichier de tableau dépasse 3 Mio", 413);
  }
  const payload = record(input.board ?? input);
  const title = str(payload.title).trim();
  if (!title) {
    throw new BoardTransferError("Export invalide (title manquant)");
  }
  let entries = 0;
  let missingAttachments = 0;
  function rows(value, mapper) {
    const source = list(value);
    entries += source.length;
    if (entries > MAX_ENTRIES) {
      throw new BoardTransferError("Ce tableau dépasse 5 000 éléments", 413);
    }
    return source.map((row, i) => mapper(record(row), i));
  }
  const labels = rows(payload.labels, (label) => ({
    id: str(label.id),
    name: str(label.name, "Libellé"),
    color: color(label.color, "#d4ff00"),
  }));
  const columns = rows(payload.columns, (col, i) => ({
    title: str(col.title, "Colonne"),
    position: position(col.position, i),
    archived_at: str(col.archived_at, null),
    cards: rows(col.cards, (card, j) => ({
      title: str(card.title, "Carte"),
      description: str(card.description),
      position: position(card.position, j),
      due_date: str(card.due_date, null),
      archived_at: str(card.archived_at, null),
      cover_color: color(card.cover_color, null),
      assignee_id: str(card.assignee_id, null),
      assignee_name: str(card.imported_assignee_name || card.assignee_name, null),
      labelIds: [...new Set(list(card.labelIds).map((id) => str(id)))],
      checklists: rows(card.checklists, (cl, k) => ({
        title: str(cl.title, "Checklist"),
        position: position(cl.position, k),
        items: rows(cl.items, (item, l) => ({
          text: str(item.text),
          is_done: item.is_done === true || item.is_done === 1 ? 1 : 0,
          position: position(item.position, l),
        })),
      })),
      comments: rows(card.comments, (comment) => ({
        body: str(comment.body),
        created_at: str(comment.created_at, null),
        updated_at: str(comment.updated_at, null),
        author_name: str(comment.imported_author_name || comment.user_name, "Auteur inconnu"),
      })),
      attachments: rows(card.attachments, (attachment) => {
        if (format !== BOARD_FORMAT && !attachment.content_base64) {
          missingAttachments++;
          return null;
        }
        const mime = str(attachment.mime, "application/octet-stream");
        return {
          filename: sanitizeFilename(str(attachment.filename)),
          mime: /^[a-zA-Z0-9!#$&\-^_+.]+\/[a-zA-Z0-9!#$&\-^_+.]+$/.test(mime) && mime.length <= 100
            ? mime
            : "application/octet-stream",
          created_at: str(attachment.created_at, null),
          bytes: attachmentBytes(attachment.content_base64),
        };
      }).filter(Boolean),
    })),
  }));
  return { title, description: str(payload.description), labels, columns, missingAttachments };
}

export async function makeBoardExport(db, detail) {
  let totalEncoded = 0;
  const file = {
    format: BOARD_FORMAT,
    exported_at: new Date().toISOString(),
    board: { title: detail.title, description: detail.description, labels: detail.labels, columns: detail.columns },
  };
  for (const column of detail.columns) {
    for (const card of column.cards) {
      delete card.assignee_email;
      for (const comment of card.comments) {
        delete comment.user_id;
      }
      for (const attachment of card.attachments) {
        const row = await db.prepare(
          "SELECT storage_name, size FROM card_attachments WHERE id = ? AND card_id = ?"
        ).get(attachment.id, card.id);
        const missing = new BoardTransferError("Pièce jointe indisponible : export annulé", 409);
        const filePath = row && resolveUploadPath(getUploadDir(), row.storage_name);
        if (!filePath || !Number.isInteger(row.size) || row.size <= 0 || row.size > FILE_MAX_BYTES) {
          throw missing;
        }
        totalEncoded += Math.ceil(row.size / 3) * 4;
        if (totalEncoded > BOARD_MAX_BYTES) {
          throw new BoardTransferError("Ce tableau dépasse 3 Mio ; utilisez la sauvegarde d’instance", 413);
        }
        let source;
        try {
          source = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          const stat = await source.stat();
          if (!stat.isFile() || stat.size !== row.size) {
            throw missing;
          }
          // Borne aussi la lecture sur un fichier qui serait modifié après stat().
          const bytes = Buffer.alloc(row.size + 1);
          let offset = 0;
          while (offset < bytes.length) {
            const read = await source.read(bytes, offset, bytes.length - offset, offset);
            if (!read.bytesRead) break;
            offset += read.bytesRead;
          }
          if (offset !== row.size) throw missing;
          attachment.content_base64 = bytes.subarray(0, offset).toString("base64");
        } catch (error) {
          if (error instanceof BoardTransferError || ["ENOENT", "ELOOP", "ENOTDIR"].includes(error.code)) {
            throw missing;
          }
          throw error;
        } finally {
          if (source) await source.close();
        }
        delete attachment.url;
        delete attachment.uploaded_by;
      }
    }
  }
  // Ne jamais proposer un export que la route d’import ne pourrait accepter.
  try {
    parseBoardImport(file);
  } catch (error) {
    if (error instanceof BoardTransferError && error.statusCode === 413) {
      throw new BoardTransferError(error.message + " ; utilisez la sauvegarde d’instance", 413);
    }
    throw error;
  }
  return file;
}
