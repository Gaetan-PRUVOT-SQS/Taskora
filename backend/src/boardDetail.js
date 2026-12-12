function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

// Construit le détail complet d'un board pour GET /api/boards/:id

export async function getBoardDetail(db, boardId, options) {
  const opts = options || {};
  const includeArchived = opts.includeArchived === true;

  const board = await db
    .prepare("SELECT * FROM boards WHERE id = ?")
    .get(boardId);
  if (!board) {
    return null;
  }

  const members = await db
    .prepare(
      `SELECT u.id, u.name, u.email, bm.role
       FROM board_members bm
       JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = ?
       ORDER BY bm.role DESC, u.name ASC`
    )
    .all(boardId);

  const labels = await db
    .prepare(
      "SELECT id, name, color FROM labels WHERE board_id = ? ORDER BY name ASC"
    )
    .all(boardId);

  const visible = includeArchived ? "" : " AND co.archived_at IS NULL AND ca.archived_at IS NULL";
  const columns = await db.prepare(
    "SELECT id, title, position, archived_at FROM columns WHERE board_id = ?" +
    (includeArchived ? "" : " AND archived_at IS NULL") + " ORDER BY position ASC, id ASC"
  ).all(boardId);
  const cards = await db.prepare(
    `SELECT ca.id, ca.column_id, ca.title, ca.description, ca.position, ca.due_date, ca.archived_at,
            ca.cover_color, ca.assignee_id, ca.imported_assignee_name,
            u.name AS assignee_name, u.email AS assignee_email
     FROM cards ca JOIN columns co ON co.id = ca.column_id
     LEFT JOIN users u ON u.id = ca.assignee_id
     WHERE co.board_id = ?` + visible + " ORDER BY ca.position ASC, ca.id ASC"
  ).all(boardId);

  let labelRows = [];
  let checklists = [];
  let items = [];
  let comments = [];
  let attachments = [];
  if (cards.length) {
    // Nombre fixe de requêtes par tableau, au lieu de plusieurs par carte.
    labelRows = await db.prepare(
      `SELECT cl.card_id, cl.label_id FROM card_labels cl JOIN cards ca ON ca.id = cl.card_id
       JOIN columns co ON co.id = ca.column_id WHERE co.board_id = ?` + visible
    ).all(boardId);
    checklists = await db.prepare(
      `SELECT cl.id, cl.card_id, cl.title, cl.position FROM checklists cl
       JOIN cards ca ON ca.id = cl.card_id JOIN columns co ON co.id = ca.column_id
       WHERE co.board_id = ?` + visible + " ORDER BY cl.position ASC, cl.id ASC"
    ).all(boardId);
    if (checklists.length) {
      items = await db.prepare(
        `SELECT it.id, it.checklist_id, it.text, it.is_done, it.position FROM checklist_items it
         JOIN checklists cl ON cl.id = it.checklist_id JOIN cards ca ON ca.id = cl.card_id
         JOIN columns co ON co.id = ca.column_id WHERE co.board_id = ?` +
        visible + " ORDER BY it.position ASC, it.id ASC"
      ).all(boardId);
    }
    comments = await db.prepare(
      `SELECT cm.id, cm.card_id, cm.user_id, cm.body, cm.created_at, cm.updated_at, cm.imported_author_name,
              u.name AS user_name FROM card_comments cm JOIN users u ON u.id = cm.user_id
       JOIN cards ca ON ca.id = cm.card_id JOIN columns co ON co.id = ca.column_id
       WHERE co.board_id = ?` + visible + " ORDER BY cm.created_at ASC, cm.id ASC"
    ).all(boardId);
    try {
      attachments = await db.prepare(
        `SELECT att.id, att.card_id, att.filename, att.mime, att.size, att.uploaded_by, att.created_at
         FROM card_attachments att JOIN cards ca ON ca.id = att.card_id
         JOIN columns co ON co.id = ca.column_id WHERE co.board_id = ?` +
        visible + " ORDER BY att.created_at ASC, att.id ASC"
      ).all(boardId);
    } catch (err) {
      if (opts.strictAttachments) throw err;
    }
  }

  const cardsByColumn = groupBy(cards, "column_id");
  const labelsByCard = groupBy(labelRows, "card_id");
  const checklistsByCard = groupBy(checklists, "card_id");
  const itemsByChecklist = groupBy(items, "checklist_id");
  const commentsByCard = groupBy(comments, "card_id");
  const attachmentsByCard = groupBy(attachments, "card_id");
  const resultColumns = columns.map((col) => ({
    id: col.id,
    title: col.title,
    position: col.position,
    archived_at: col.archived_at || null,
    cards: (cardsByColumn.get(col.id) || []).map((card) => ({
      id: card.id,
      title: card.title,
      description: card.description || "",
      position: card.position,
      due_date: card.due_date || null,
      archived_at: card.archived_at || null,
      cover_color: card.cover_color || null,
      assignee_id: card.assignee_id || null,
      assignee_name: card.assignee_name || null,
      assignee_email: card.assignee_email || null,
      imported_assignee_name: card.imported_assignee_name || null,
      labelIds: (labelsByCard.get(card.id) || []).map((row) => row.label_id),
      checklists: (checklistsByCard.get(card.id) || []).map((cl) => ({
        id: cl.id,
        title: cl.title,
        position: cl.position,
        items: (itemsByChecklist.get(cl.id) || []).map((item) => ({
          id: item.id,
          text: item.text,
          is_done: item.is_done === 1 || item.is_done === true,
          position: item.position,
        })),
      })),
      comments: commentsByCard.get(card.id) || [],
      attachments: (attachmentsByCard.get(card.id) || []).map((attachment) => ({
        ...attachment,
        url: "/api/attachments/" + attachment.id + "/download",
      })),
    })),
  }));

  let archivedCards = [];
  if (includeArchived) {
    archivedCards = await db
      .prepare(
        `SELECT ca.id, ca.title, ca.description, ca.position, ca.due_date, ca.archived_at,
                ca.column_id, co.title AS column_title
         FROM cards ca
         JOIN columns co ON co.id = ca.column_id
         WHERE co.board_id = ? AND ca.archived_at IS NOT NULL
         ORDER BY ca.archived_at DESC`
      )
      .all(boardId);
  }

  return {
    id: board.id,
    title: board.title,
    description: board.description || "",
    owner_id: board.owner_id,
    created_at: board.created_at,
    members: members,
    labels: labels,
    columns: resultColumns,
    archived_cards: archivedCards,
  };
}
