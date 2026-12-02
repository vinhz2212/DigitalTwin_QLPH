const test = require("node:test");
const assert = require("node:assert/strict");

let geminiCalls = 0;
let completedCases = [];
let deviceRows = [];
let scheduleRows = [];
let roomRows = [];
let incidentRows = [];
let lastIncidentParams = [];

function mockModule(path, exports) {
  const filename = require.resolve(path);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

mockModule("../src/config/gemini", {
  generateContent: async () => {
    geminiCalls += 1;
    const error = new Error("Service unavailable");
    error.code = "GEMINI_TEMPORARILY_UNAVAILABLE";
    throw error;
  },
});
mockModule("../src/config/database", {
  query: async (sql, params) => {
    if (sql.includes("FROM Maintenance m") && sql.includes("m.notes")) {
      return [completedCases];
    }
    if (sql.includes("FROM Devices d") && sql.includes("SELECT d.name, d.status")) {
      return [deviceRows];
    }
    if (sql.includes("FROM Rooms r") && sql.includes("WHERE UPPER(r.code) = ?")) {
      return [roomRows];
    }
    if (sql.includes("FROM Schedules")) return [scheduleRows];
    if (sql.includes("FROM Incidents i")) {
      lastIncidentParams = params;
      return [incidentRows];
    }
    if (sql.includes("FROM Devices") && sql.includes("AS broken")) {
      return [[{ total: 240, active: 92, off: 147, broken: 1, repairing: 0 }]];
    }
    if (sql.includes("INSERT INTO AIAnalysis")) return [{ insertId: 1 }];
    throw new Error(`Unexpected query: ${sql}`);
  },
});
mockModule("../src/models/roomModel", {
  getStats: async () => ({
    total: 40,
    trong: 34,
    dang_hoc: 5,
    bao_tri: 0,
    su_co: 1,
    ngat_dien: 2,
  }),
});
mockModule("../src/services/roomOperationalStatusService", {});
mockModule("../src/services/automaticIncidentAlertService", {});

const aiController = require("../src/controllers/aiController");

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function makeRequest(body) {
  return { body, user: { id: 1 } };
}

test("common projector issue uses a completed matching case without Gemini", async () => {
  geminiCalls = 0;
  completedCases = [
    { id: 42, description: "Hình ảnh máy chiếu bị mờ", notes: "Đã chỉnh lấy nét." },
  ];
  const res = makeResponse();
  await aiController.suggestMaintenance(
    makeRequest({
      device_name: "máy chiếu A101",
      device_type: "may_chieu",
      last_maintenance: "2026-10-29",
      issue: "hình ảnh mờ",
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "local");
  assert.match(res.body.response, /phiếu bảo trì #42 đã hoàn tất/);
  assert.match(res.body.response, /Đã chỉnh lấy nét/);
  assert.match(res.body.response, /cần được kiểm tra lại/);
  assert.equal(geminiCalls, 0);
});

test("unknown maintenance issue returns a cautious answer on Gemini 503", async () => {
  geminiCalls = 0;
  completedCases = [];
  const res = makeResponse();
  await aiController.suggestMaintenance(
    makeRequest({
      device_name: "loa A101",
      device_type: "loa",
      last_maintenance: "",
      issue: "âm thanh rè không rõ nguyên nhân",
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "fallback");
  assert.match(res.body.response, /Gemini hiện chưa phản hồi/);
  assert.equal(geminiCalls, 1);
});

test("fire incident gives immediate guidance without calling Gemini", async () => {
  geminiCalls = 0;
  incidentRows = [];
  const res = makeResponse();
  await aiController.analyzeIncident(
    makeRequest({ incident_type: "chay", room_code: "A101", description: "Có khói" }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "local");
  assert.match(res.body.response, /Sơ tán/);
  assert.match(res.body.response, /Nguyên nhân có thể/);
  assert.match(res.body.response, /Chưa tìm thấy sự cố cùng loại đang mở/);
  assert.equal(geminiCalls, 0);
});

test("incident analysis labels a matching open record as system evidence", async () => {
  geminiCalls = 0;
  incidentRows = [{
    description: "Khói tại ổ cắm",
    status: "dang_xu_ly",
  }];
  const res = makeResponse();
  await aiController.analyzeIncident(
    makeRequest({ incident_type: "chay", room_code: "A101", description: "quá tải điện" }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /Dữ liệu hệ thống: Có sự cố cùng loại đang xử lý tại phòng A101/);
  assert.match(res.body.response, /mô tả đã ghi: Khói tại ổ cắm/);
  assert.match(res.body.response, /theo mô tả, chưa xác minh/);
  assert.deepEqual(lastIncidentParams, ["A101", "chay"]);
  assert.equal(geminiCalls, 0);
});

test("incident analysis uses the reported electrical overload as an unverified cause", async () => {
  geminiCalls = 0;
  incidentRows = [];
  const res = makeResponse();
  await aiController.analyzeIncident(
    makeRequest({
      incident_type: "chay",
      room_code: "A101",
      description: "quá tải điện",
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /Nguyên nhân có thể: Quá tải điện làm dây dẫn hoặc thiết bị quá nhiệt \(theo mô tả, chưa xác minh\)/);
  assert.equal(geminiCalls, 0);
});

test("complex incident returns labeled guidance when Gemini is unavailable", async () => {
  geminiCalls = 0;
  incidentRows = [];
  const res = makeResponse();
  await aiController.analyzeIncident(
    makeRequest({
      incident_type: "chay",
      room_code: "A101",
      description: "Có khói và nhiều thông tin cần kiểm tra tại hiện trường. ".repeat(5),
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "fallback");
  assert.match(res.body.response, /Gemini hiện chưa phản hồi/);
  assert.equal(geminiCalls, 1);
});

test("room power count reads MySQL stats without Gemini", async () => {
  geminiCalls = 0;
  const res = makeResponse();
  await aiController.chat(makeRequest({ message: "Có bao nhiêu phòng ngắt điện?" }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /2 phòng đang ngắt điện/);
  assert.equal(geminiCalls, 0);
});

test("follow-up about a broken device fetches its current name from MySQL", async () => {
  geminiCalls = 0;
  deviceRows = [{
    name: "Máy chiếu A101",
    status: "hong",
    device_type: "may_chieu",
    room_code: "A101",
    building_code: "A",
  }];
  const first = makeResponse();
  await aiController.chat(
    makeRequest({ message: "Bạn cho tôi biết có bao nhiêu thiết bị bị hỏng không?" }),
    first,
  );
  assert.match(first.body.response, /1 thiết bị bị hỏng/);

  const followUp = makeResponse();
  await aiController.chat(
    makeRequest({
      message: "thiết bị đó là gì",
      history: [
        { role: "user", content: "Bạn cho tôi biết có bao nhiêu thiết bị bị hỏng không?" },
        { role: "assistant", content: first.body.response },
      ],
    }),
    followUp,
  );
  assert.equal(followUp.statusCode, 200);
  assert.match(followUp.body.response, /Máy chiếu A101 \(A101, Tòa A\)/);
  assert.equal(geminiCalls, 0);
});

test("a named device in a room reports its current status and power from MySQL", async () => {
  geminiCalls = 0;
  deviceRows = [{
    name: "may_chieu - A101",
    status: "tat",
    power_status: "co_dien",
    room_code: "A101",
    room_power_status: "ngat_dien",
  }];
  const res = makeResponse();
  await aiController.chat(makeRequest({ message: "Máy chiếu A101 thế nào?" }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /may_chieu - A101/);
  assert.match(res.body.response, /đã tắt/);
  assert.match(res.body.response, /nguồn điện phòng đang ngắt/);
  assert.doesNotMatch(res.body.response, /bị hỏng/);
  assert.equal(geminiCalls, 0);
});

test("a missing device type in a room is not invented", async () => {
  geminiCalls = 0;
  deviceRows = [];
  const res = makeResponse();
  await aiController.chat(makeRequest({ message: "Điều hòa A101 có hỏng không?" }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /Không tìm thấy điều hòa ở phòng A101/);
  assert.equal(geminiCalls, 0);
});

test("a reported fire in a room is read from current incident records", async () => {
  geminiCalls = 0;
  incidentRows = [{
    type: "chay",
    description: "Có khói ở khu vực ổ cắm",
    severity: "cao",
    status: "dang_xay_ra",
    room_code: "A101",
    building_code: "A",
  }];
  const res = makeResponse();
  await aiController.chat(makeRequest({ message: "Có sự cố cháy ở A101 không?" }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /1 sự cố tại phòng A101/);
  assert.match(res.body.response, /Cháy, phòng A101/);
  assert.match(res.body.response, /Có khói ở khu vực ổ cắm/);
  assert.deepEqual(lastIncidentParams, ["dang_xay_ra", "dang_xu_ly", "chay", "A101"]);
  assert.equal(geminiCalls, 0);
});

test("a room with no matching incident does not invent one", async () => {
  geminiCalls = 0;
  incidentRows = [];
  const res = makeResponse();
  await aiController.chat(makeRequest({ message: "Có sự cố cháy ở A101 không?" }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /không có sự cố phù hợp tại phòng A101/);
  assert.equal(geminiCalls, 0);
});

test("chat answers a projector blur guidance question without Gemini", async () => {
  geminiCalls = 0;
  const res = makeResponse();
  await aiController.chat(
    makeRequest({ message: "Đề xuất bảo trì máy chiếu A101 hình ảnh mờ" }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, "local");
  assert.match(res.body.response, /lấy nét/);
  assert.equal(geminiCalls, 0);
});

test("chat answers a dated schedule question without a server error", async () => {
  geminiCalls = 0;
  scheduleRows = [];
  const res = makeResponse();
  await aiController.chat(
    makeRequest({ message: "Lịch học ngày 15/10/2026" }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /ngày 2026-10-15/);
  assert.equal(geminiCalls, 0);
});

test("room status answer reads the current room and power state from MySQL", async () => {
  geminiCalls = 0;
  roomRows = [{
    id: 1,
    code: "A101",
    name: "Phòng A101",
    status: "bao_tri",
    power_status: "ngat_dien",
    capacity: 40,
    building_code: "A",
    floor_number: 1,
  }];
  scheduleRows = [];
  const res = makeResponse();
  await aiController.chat(makeRequest({ message: "Tình trạng A101 thế nào?" }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /A101/);
  assert.match(res.body.response, /bảo trì/);
  assert.match(res.body.response, /nguồn điện đang ngắt điện/);
  assert.equal(geminiCalls, 0);
});

test("room schedule for a specified date does not call it today", async () => {
  geminiCalls = 0;
  roomRows = [{
    id: 1,
    code: "A101",
    status: "trong",
    power_status: "co_dien",
    capacity: 40,
    building_code: "A",
    floor_number: 1,
  }];
  scheduleRows = [];
  const res = makeResponse();
  await aiController.chat(
    makeRequest({ message: "Lịch học phòng A101 ngày 15/10/2026" }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.match(res.body.response, /ngày 2026-10-15/);
  assert.doesNotMatch(res.body.response, /hôm nay/);
  assert.equal(geminiCalls, 0);
});

test("future maintenance date is rejected before any AI request", async () => {
  geminiCalls = 0;
  const res = makeResponse();
  await aiController.suggestMaintenance(
    makeRequest({
      device_name: "máy chiếu A101",
      device_type: "may_chieu",
      last_maintenance: "2099-01-01",
      issue: "hình ảnh mờ",
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.equal(geminiCalls, 0);
});
