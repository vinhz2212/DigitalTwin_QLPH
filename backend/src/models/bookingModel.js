const db = require("../config/database");

const bookingSelect = `
  SELECT b.*, r.code AS room_code, r.name AS room_name,
         f.floor_number, bl.code AS building_code, bl.name AS building_name,
         u.full_name AS user_name, u.email AS user_email
  FROM Bookings b
  JOIN Rooms r ON b.room_id = r.id
  JOIN Floors f ON r.floor_id = f.id
  JOIN Buildings bl ON f.building_id = bl.id
  JOIN Users u ON b.user_id = u.id
`;

const BookingModel = {
  getApprovedForTimetable: async (includeDetails = false) => {
    const [rows] = await db.query(`
      SELECT b.id, b.room_id,
             DATE_FORMAT(b.date, '%Y-%m-%d') AS class_date,
             b.start_time, b.end_time,
             r.code AS room_code, r.name AS room_name,
             f.floor_number, bl.name AS building_name,
             u.full_name AS booked_by_name${includeDetails ? ", b.purpose, b.note" : ""}
      FROM Bookings b
      JOIN Rooms r ON b.room_id = r.id
      JOIN Floors f ON r.floor_id = f.id
      JOIN Buildings bl ON f.building_id = bl.id
      JOIN Users u ON b.user_id = u.id
      WHERE b.status = 'da_duyet'
    `);
    return rows;
  },

  getAll: async () => {
    const [rows] = await db.query(`
      ${bookingSelect}
      ORDER BY b.created_at DESC
    `);

    return rows;
  },

  // Lấy các lượt đặt của riêng một người dùng
  getByUser: async (userId) => {
    const [rows] = await db.query(
      `
        ${bookingSelect}
        WHERE b.user_id = ?
        ORDER BY b.created_at DESC
      `,
      [userId],
    );

    return rows;
  },

  getById: async (id, executor = db, forUpdate = false) => {
    const [rows] = await executor.query(
      `SELECT b.*, DATE_FORMAT(b.date, '%Y-%m-%d') AS date_key
             ${forUpdate ? "" : ", r.code AS room_code"}
       FROM Bookings b
       ${forUpdate ? "" : "JOIN Rooms r ON b.room_id = r.id"}
       WHERE b.id = ?
       LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
      [id],
    );
    return rows[0] || null;
  },

  getStats: async () => {
    const [rows] = await db.query(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(status = 'cho_duyet'), 0) AS pending,
        COALESCE(SUM(status = 'da_duyet'), 0) AS approved,
        COALESCE(SUM(status = 'tu_choi'), 0) AS rejected,
        COALESCE(SUM(status = 'da_huy'), 0) AS cancelled
      FROM Bookings
    `);

    return rows[0];
  },

  findRoomConflict: async ({
    room_id,
    date,
    start_time,
    end_time,
    exclude_id,
  }, executor = db) => {
    const [rows] = await executor.query(
      `SELECT id, room_id, \`date\`, start_time, end_time, status
       FROM Bookings
       WHERE room_id = ?
         AND \`date\` = ?
         AND status IN ('cho_duyet', 'da_duyet')
         AND start_time < ?
         AND end_time > ?
         AND (? IS NULL OR id <> ?)
       ORDER BY start_time ASC
       LIMIT 1`,
      [
        room_id,
        date,
        end_time,
        start_time,
        exclude_id ?? null,
        exclude_id ?? null,
      ],
    );
    return rows[0] || null;
  },

  findScheduleConflict: async (
    { room_id, date, start_time, end_time },
    executor = db,
  ) => {
    const [rows] = await executor.query(
      `SELECT id, subject, start_time, end_time
       FROM Schedules
       WHERE room_id = ?
         AND class_date = ?
         AND start_time < ?
         AND end_time > ?
       ORDER BY start_time ASC
       LIMIT 1`,
      [room_id, date, end_time, start_time],
    );
    return rows[0] || null;
  },

  getRoomStatus: async (roomId, executor = db) => {
    const [rows] = await executor.query(
      "SELECT status, power_status FROM Rooms WHERE id = ? LIMIT 1",
      [roomId],
    );
    return rows[0] || null;
  },

  create: async (data, executor = db) => {
    const { user_id, room_id, date, start_time, end_time, purpose, note } =
      data;

    const [result] = await executor.query(
      `
        INSERT INTO Bookings
          (user_id, room_id, date, start_time, end_time, purpose, note)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [user_id, room_id, date, start_time, end_time, purpose, note],
    );

    return result.insertId;
  },

  updateStatus: async (id, status, executor = db) => {
    const [result] = await executor.query(
      "UPDATE Bookings SET status = ? WHERE id = ?",
      [status, id],
    );
    return result.affectedRows;
  },

  update: async (id, data, executor = db) => {
    const { room_id, date, start_time, end_time, purpose, note } = data;
    await executor.query(
      `UPDATE Bookings
       SET room_id = ?, \`date\` = ?, start_time = ?, end_time = ?, purpose = ?, note = ?
       WHERE id = ?`,
      [room_id, date, start_time, end_time, purpose, note, id],
    );
  },

  delete: async (id) => {
    const [result] = await db.query("DELETE FROM Bookings WHERE id = ?", [id]);
    return result.affectedRows;
  },
};

module.exports = BookingModel;
