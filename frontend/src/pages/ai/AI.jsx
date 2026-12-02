import { useCallback, useEffect, useRef, useState } from "react";
import api from "../../services/api";
import useSocket from "../../hooks/useSocket";
import {
  AlertTriangle,
  Bot,
  Building2,
  ChevronRight,
  CircleHelp,
  Clock3,
  Eraser,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  User,
  Wrench,
} from "lucide-react";

const QUICK_QUESTIONS = [
  "Có bao nhiêu phòng đang trống?",
  "Thiết bị nào đang hỏng?",
  "Sự cố nào đang xảy ra?",
  "Đề xuất lịch bảo trì",
  "Tìm phòng cho 40 người",
];

const INCIDENT_TYPES = {
  chay: "🔥 Cháy",
  mat_dien: "⚡ Mất điện",
  may_chieu_hong: "📽️ Máy chiếu hỏng",
  dieu_hoa_hong: "❄️ Điều hòa hỏng",
  mat_internet: "🌐 Mất Internet",
  qua_tai: "👥 Quá tải",
};

const AI_REQUEST_TIMEOUT_MS = 150000;
const MIN_THINKING_MS = 3000;

function waitForMinimumThinking(startedAt) {
  const remaining = Math.max(0, MIN_THINKING_MS - (Date.now() - startedAt));
  return new Promise((resolve) => window.setTimeout(resolve, remaining));
}

function getAIRequestErrorMessage(error, fallbackMessage) {
  if (error.response?.data?.message) {
    return error.response.data.message;
  }

  if (["ECONNABORTED", "ETIMEDOUT"].includes(error.code)) {
    return "AI phản hồi quá lâu. Gemini có thể đang quá tải; vui lòng đợi một chút rồi thử lại.";
  }

  if (!error.response) {
    return "Không kết nối được backend. Hãy kiểm tra backend đang chạy rồi thử lại.";
  }

  return fallbackMessage;
}

const DEVICE_TYPES = [
  { value: "den", label: "💡 Đèn" },
  { value: "dieu_hoa", label: "❄️ Điều hòa" },
  { value: "may_chieu", label: "📽️ Máy chiếu" },
  { value: "quat", label: "🌀 Quạt" },
  { value: "loa", label: "🔊 Loa" },
  { value: "may_tinh", label: "💻 Máy tính" },
];

const ROOM_TYPES = [
  { value: "", label: "Bất kỳ loại phòng" },
  { value: "ly_thuyet", label: "📖 Lý thuyết" },
  { value: "thuc_hanh", label: "💻 Thực hành" },
  { value: "hoi_truong", label: "🎭 Hội trường" },
];

const STORAGE_KEY = "ai_messages";
const WORKSPACE_STORAGE_KEY = "ai_workspace_state";
const ALERT_WATERMARK_KEY = "ai_alert_cleared_before";

const DEFAULT_INCIDENT_FORM = {
  incident_type: "chay",
  description: "",
  room_code: "",
};

const DEFAULT_MAINTENANCE_FORM = {
  device_name: "",
  device_type: "den",
  last_maintenance: "",
  issue: "",
};

const DEFAULT_ROOM_FORM = {
  capacity: 40,
  type: "",
  time: "",
  date: "",
};

function loadSavedWorkspace() {
  try {
    const saved = sessionStorage.getItem(WORKSPACE_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : {};

    return {
      incidentForm: { ...DEFAULT_INCIDENT_FORM, ...parsed.incidentForm },
      incidentResult:
        typeof parsed.incidentResult === "string" ? parsed.incidentResult : "",
      maintenanceForm: {
        ...DEFAULT_MAINTENANCE_FORM,
        ...parsed.maintenanceForm,
      },
      maintenanceResult:
        typeof parsed.maintenanceResult === "string"
          ? parsed.maintenanceResult
          : "",
      roomForm: { ...DEFAULT_ROOM_FORM, ...parsed.roomForm },
      roomResult:
        parsed.roomResult && typeof parsed.roomResult === "object"
          ? parsed.roomResult
          : null,
    };
  } catch {
    return {
      incidentForm: DEFAULT_INCIDENT_FORM,
      incidentResult: "",
      maintenanceForm: DEFAULT_MAINTENANCE_FORM,
      maintenanceResult: "",
      roomForm: DEFAULT_ROOM_FORM,
      roomResult: null,
    };
  }
}

function getCurrentTime() {
  return new Date().toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function createWelcomeMessage() {
  return {
    role: "assistant",
    content:
      "Xin chào! Tôi là trợ lý AI của Smart Campus.\n\nTôi có thể giúp bạn phân tích sự cố, tìm phòng học phù hợp, đề xuất bảo trì thiết bị hoặc trả lời câu hỏi về hệ thống.\n\nBạn muốn bắt đầu với việc gì?",
    time: getCurrentTime(),
  };
}

function loadSavedMessages() {
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (!saved) return [createWelcomeMessage()];

    const parsed = JSON.parse(saved);
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (message) =>
          message &&
          ["assistant", "user"].includes(message.role) &&
          typeof message.content === "string",
      )
    ) {
      return [createWelcomeMessage()];
    }

    return parsed.length > 0
      ? parsed.map((message) => ({ ...message, animate: false }))
      : [createWelcomeMessage()];
  } catch {
    return [createWelcomeMessage()];
  }
}

function loadAlertWatermark() {
  try {
    const value = Number(sessionStorage.getItem(ALERT_WATERMARK_KEY));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function createAutomaticAlertMessage(alert) {
  return {
    role: "assistant",
    content: alert.content,
    autoAlertId: Number(alert.id),
    time: alert.created_at
      ? new Date(alert.created_at).toLocaleTimeString("vi-VN", {
          hour: "2-digit",
          minute: "2-digit",
        })
      : getCurrentTime(),
  };
}

function MessageText({ content }) {
  const removeBoldMarkers = (text) =>
    text.replace(/\*\*/g, "").replace(/__/g, "");

  return (
    <div className="space-y-1.5 break-words text-sm leading-6">
      {String(content || "")
        .split("\n")
        .map((line, index) => {
          const trimmed = line.trim();
          const isHeading =
            /^#{1,6}\s/.test(trimmed) ||
            /^\d+\.\s+\*\*.+\*\*$/.test(trimmed) ||
            /^\*\*.+\*\*$/.test(trimmed);

          if (!trimmed) {
            return <div key={index} className="h-1" />;
          }

          if (/^(?:---+|___+|\*\*\*)$/.test(trimmed)) {
            return null;
          }

          if (isHeading) {
            return (
              <p key={index} className="font-bold">
                {removeBoldMarkers(trimmed.replace(/^#{1,6}\s*/, ""))}
              </p>
            );
          }

          if (/^[•*-]\s/.test(trimmed)) {
            return (
              <p key={index} className="pl-2">
                <span className="mr-1">•</span>
                {removeBoldMarkers(trimmed.replace(/^[•*-]\s*/, ""))}
              </p>
            );
          }

          if (/^\d+[.)]\s/.test(trimmed)) {
            return (
              <p key={index} className="pl-2">
                {removeBoldMarkers(trimmed)}
              </p>
            );
          }

          return <p key={index}>{removeBoldMarkers(trimmed)}</p>;
        })}
    </div>
  );
}

function RevealedMessage({ content, animate = false, onComplete, onProgress }) {
  const [visibleLength, setVisibleLength] = useState(() =>
    animate ? 0 : Array.from(String(content || "")).length,
  );
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    if (animate) onProgress?.();
  }, [animate, onProgress, visibleLength]);

  useEffect(() => {
    const characters = Array.from(String(content || ""));
    if (
      !animate ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setVisibleLength(characters.length);
      if (animate) onCompleteRef.current?.();
      return;
    }

    let currentLength = 0;
    const charactersPerTick = Math.max(1, Math.ceil(characters.length / 160));
    const timer = window.setInterval(() => {
      currentLength = Math.min(
        currentLength + charactersPerTick,
        characters.length,
      );
      setVisibleLength(currentLength);
      if (currentLength === characters.length) {
        window.clearInterval(timer);
        onCompleteRef.current?.();
      }
    }, 16);

    return () => window.clearInterval(timer);
  }, [content, animate]);

  const characters = Array.from(String(content || ""));
  const isRevealing = animate && visibleLength < characters.length;

  return (
    <>
      <div aria-hidden={isRevealing ? "true" : undefined}>
        <MessageText content={characters.slice(0, visibleLength).join("")} />
        {isRevealing && (
          <span
            aria-hidden="true"
            className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-blue-600 align-middle"
          />
        )}
      </div>
      {isRevealing && (
        <span className="sr-only" aria-live="polite">
          {content}
        </span>
      )}
    </>
  );
}

function MessageBubble({ message, onAnimationComplete, onReveal }) {
  const isAssistant = message.role === "assistant";

  return (
    <div
      className={`flex items-end gap-2.5 sm:gap-3 ${
        isAssistant ? "" : "flex-row-reverse"
      }`}
    >
      <div
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
          isAssistant
            ? "bg-blue-600 text-white shadow-sm shadow-blue-200"
            : "bg-slate-100 text-slate-500"
        }`}
      >
        {isAssistant ? <Bot size={16} /> : <User size={16} />}
      </div>

      <div
        className={`max-w-[88%] rounded-2xl px-4 py-3 shadow-sm sm:max-w-[78%] ${
          isAssistant
            ? message.autoAlertId
              ? "rounded-bl-md border border-amber-200 bg-amber-50 text-slate-800"
              : "rounded-bl-md border border-slate-100 bg-white text-slate-700"
            : "rounded-br-md bg-blue-600 text-white"
        }`}
      >
        {message.autoAlertId && (
          <p className="mb-2 text-xs font-bold text-amber-800">
            Cảnh báo tự động
          </p>
        )}
        <RevealedMessage
          content={message.content}
          animate={Boolean(message.animate)}
          onComplete={onAnimationComplete}
          onProgress={onReveal}
        />
        <p
          className={`mt-2 flex items-center gap-1 text-[11px] ${
            isAssistant ? "text-slate-400" : "text-blue-100"
          }`}
        >
          <Clock3 size={11} />
          {message.time || ""}
        </p>
      </div>
    </div>
  );
}

function ResultContent({ content, animate = false, onAnimationComplete }) {
  const scrollRef = useRef(null);
  if (!content) return null;

  return (
    <div
      ref={scrollRef}
      className="max-h-80 space-y-1.5 overflow-y-auto rounded-xl border border-slate-100 bg-slate-50 p-4 text-sm leading-6 text-slate-700"
    >
      <RevealedMessage
        content={content}
        animate={animate}
        onComplete={onAnimationComplete}
        onProgress={() => {
          const container = scrollRef.current;
          if (
            container &&
            container.scrollHeight - container.scrollTop - container.clientHeight < 180
          ) {
            container.scrollTop = container.scrollHeight;
          }
        }}
      />
    </div>
  );
}

function SectionHeading({
  icon: Icon,
  title,
  description,
  tone = "blue",
  action,
}) {
  const tones = {
    blue: "bg-blue-50 text-blue-600",
    red: "bg-red-50 text-red-600",
    amber: "bg-amber-50 text-amber-600",
    green: "bg-emerald-50 text-emerald-600",
  };

  return (
    <div className="mb-5 flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}
        >
          <Icon size={19} />
        </span>
        <div>
          <h2 className="font-bold text-slate-900">{title}</h2>
          <p className="mt-0.5 text-xs text-slate-500">{description}</p>
        </div>
      </div>
      {action}
    </div>
  );
}

function RefreshButton({ onClick, disabled = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title="Làm mới phần này"
      aria-label="Làm mới phần này"
      className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <RefreshCw size={14} />
      <span>Làm mới</span>
    </button>
  );
}

function FormField({ label, children }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-semibold text-slate-700">{label}</span>
      {children}
    </label>
  );
}

const inputClassName =
  "w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-50";

function ResultPanel({ title, description, icon: Icon, children }) {
  return (
    <section className="min-h-[220px] rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <SectionHeading icon={Icon} title={title} description={description} />
      {children}
    </section>
  );
}

function EmptyResult({ icon: Icon = Sparkles, text }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 text-center text-slate-400">
      <Icon size={34} className="mb-3 text-slate-300" />
      <p className="text-sm">{text}</p>
    </div>
  );
}

function ThinkingDots({ panel = false }) {
  const [showDots, setShowDots] = useState(true);

  useEffect(() => {
    const timer = window.setTimeout(() => setShowDots(false), MIN_THINKING_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      aria-label="AI đang xử lý"
      className={
        panel
          ? "flex min-h-40 items-center justify-center gap-1.5 rounded-xl border border-dashed border-blue-200 bg-blue-50/50"
          : "flex items-center gap-1.5"
      }
    >
      {showDots ? (
        [0, 1, 2].map((index) => (
          <span
            key={index}
            aria-hidden="true"
            className="h-2.5 w-2.5 animate-bounce rounded-full bg-blue-500 motion-reduce:animate-none"
            style={{ animationDelay: `${index * 150}ms` }}
          />
        ))
      ) : (
        <>
          <LoaderCircle size={16} className="animate-spin text-blue-600" />
          <span className="ml-1 text-sm text-slate-500">AI đang trả lời...</span>
        </>
      )}
    </div>
  );
}

export default function AIAssistant() {
  const [messages, setMessages] = useState(loadSavedMessages);
  const [savedWorkspace] = useState(loadSavedWorkspace);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("chat");
  const chatScrollRef = useRef(null);
  const alertWatermarkRef = useRef(loadAlertWatermark());
  const alertFetchVersionRef = useRef(0);

  const [incidentForm, setIncidentForm] = useState(savedWorkspace.incidentForm);
  const [incidentResult, setIncidentResult] = useState(
    savedWorkspace.incidentResult,
  );
  const [incidentError, setIncidentError] = useState("");
  const [incidentLoading, setIncidentLoading] = useState(false);
  const [incidentAnimating, setIncidentAnimating] = useState(false);

  const [maintenanceForm, setMaintenanceForm] = useState(
    savedWorkspace.maintenanceForm,
  );
  const [maintenanceResult, setMaintenanceResult] = useState(
    savedWorkspace.maintenanceResult,
  );
  const [maintenanceError, setMaintenanceError] = useState("");
  const [maintenanceLoading, setMaintenanceLoading] = useState(false);
  const [maintenanceAnimating, setMaintenanceAnimating] = useState(false);

  const [roomForm, setRoomForm] = useState(savedWorkspace.roomForm);
  const [roomResult, setRoomResult] = useState(savedWorkspace.roomResult);
  const [roomError, setRoomError] = useState("");
  const [roomLoading, setRoomLoading] = useState(false);
  const [roomAnimating, setRoomAnimating] = useState(false);

  const appendAutomaticAlerts = useCallback((alerts) => {
    if (!Array.isArray(alerts) || alerts.length === 0) return;
    setMessages((previous) => {
      const existing = new Set(previous.map((message) => message.autoAlertId));
      const incoming = alerts
        .filter(
          (alert) =>
            Number(alert.id) > alertWatermarkRef.current &&
            typeof alert.content === "string" &&
            !existing.has(Number(alert.id)),
        )
        .map(createAutomaticAlertMessage);
      return incoming.length ? [...previous, ...incoming] : previous;
    });
  }, []);

  useSocket({ ai_incident_alert: (alert) => appendAutomaticAlerts([alert]) });

  useEffect(() => {
    let cancelled = false;
    const fetchVersion = alertFetchVersionRef.current;
    api.get("/ai/incident-alerts")
      .then(({ data }) => {
        if (cancelled || !Array.isArray(data)) return;
        if (fetchVersion !== alertFetchVersionRef.current) {
          const latestId = Math.max(0, ...data.map((alert) => Number(alert.id) || 0));
          alertWatermarkRef.current = Math.max(alertWatermarkRef.current, latestId);
          sessionStorage.setItem(ALERT_WATERMARK_KEY, String(alertWatermarkRef.current));
          return;
        }
        appendAutomaticAlerts(data);
      })
      .catch((error) => {
        console.error("Không thể tải cảnh báo AI:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [appendAutomaticAlerts]);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    } catch (error) {
      console.warn("Không thể lưu lịch sử chat:", error);
    }
  }, [messages]);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        WORKSPACE_STORAGE_KEY,
        JSON.stringify({
          incidentForm,
          incidentResult,
          maintenanceForm,
          maintenanceResult,
          roomForm,
          roomResult,
        }),
      );
    } catch (error) {
      console.warn("Không thể lưu nội dung các công cụ AI:", error);
    }
  }, [
    incidentForm,
    incidentResult,
    maintenanceForm,
    maintenanceResult,
    roomForm,
    roomResult,
  ]);

  useEffect(() => {
    const container = chatScrollRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
    }
  }, [messages, loading]);

  const addAssistantMessage = (content, animate = false) => {
    setMessages((previous) => [
      ...previous,
      {
        role: "assistant",
        content,
        time: getCurrentTime(),
        animate,
      },
    ]);
  };

  const finishChatAnimation = (index) => {
    setMessages((previous) =>
      previous.map((message, messageIndex) =>
        messageIndex === index ? { ...message, animate: false } : message,
      ),
    );
  };

  const handleSend = async (event) => {
    event?.preventDefault();

    const message = input.trim();
    if (!message || loading) return;

    const userMessage = {
      role: "user",
      content: message,
      time: getCurrentTime(),
    };

    const history = messages
      .filter((item) => !item.autoAlertId)
      .map(({ role, content }) => ({ role, content }));

    setMessages((previous) => [...previous, userMessage]);
    setInput("");
    setLoading(true);
    const startedAt = Date.now();

    try {
      const response = await api.post(
        "/ai/chat",
        { message, history },
        { timeout: AI_REQUEST_TIMEOUT_MS },
      );
      await waitForMinimumThinking(startedAt);
      const answer = response.data?.response;

      addAssistantMessage(
        answer || "AI chưa trả về nội dung. Bạn thử gửi lại câu hỏi nhé.",
        Boolean(answer),
      );
    } catch (error) {
      addAssistantMessage(
        getAIRequestErrorMessage(
          error,
          "Mình chưa thể trả lời lúc này. Bạn thử lại nhé.",
        ),
      );
    } finally {
      setLoading(false);
    }
  };

  const handleClearChat = () => {
    alertFetchVersionRef.current += 1;
    const latestAlertId = Math.max(
      alertWatermarkRef.current,
      ...messages.map((message) => Number(message.autoAlertId) || 0),
    );
    alertWatermarkRef.current = latestAlertId;
    const welcome = createWelcomeMessage();
    setMessages([welcome]);
    setInput("");

    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify([welcome]));
      sessionStorage.setItem(ALERT_WATERMARK_KEY, String(latestAlertId));
    } catch (error) {
      console.warn("Không thể xóa lịch sử chat đã lưu:", error);
    }
  };

  const handleResetIncident = () => {
    setIncidentForm({ ...DEFAULT_INCIDENT_FORM });
    setIncidentResult("");
    setIncidentError("");
    setIncidentAnimating(false);
  };

  const handleResetMaintenance = () => {
    setMaintenanceForm({ ...DEFAULT_MAINTENANCE_FORM });
    setMaintenanceResult("");
    setMaintenanceError("");
    setMaintenanceAnimating(false);
  };

  const handleResetRoom = () => {
    setRoomForm({ ...DEFAULT_ROOM_FORM });
    setRoomResult(null);
    setRoomError("");
    setRoomAnimating(false);
  };

  const handleAnalyzeIncident = async (event) => {
    event.preventDefault();
    const startedAt = Date.now();
    setIncidentLoading(true);
    setIncidentError("");
    setIncidentResult("");
    setIncidentAnimating(false);

    try {
      const response = await api.post(
        "/ai/analyze-incident",
        incidentForm,
        { timeout: AI_REQUEST_TIMEOUT_MS },
      );
      await waitForMinimumThinking(startedAt);
      const answer = response.data?.response;
      setIncidentResult(answer || "AI chưa trả về nội dung phân tích.");
      setIncidentAnimating(Boolean(answer));
    } catch (error) {
      setIncidentError(
        getAIRequestErrorMessage(error, "Không thể phân tích sự cố."),
      );
    } finally {
      setIncidentLoading(false);
    }
  };

  const handleSuggestMaintenance = async (event) => {
    event.preventDefault();
    const startedAt = Date.now();
    setMaintenanceLoading(true);
    setMaintenanceError("");
    setMaintenanceResult("");
    setMaintenanceAnimating(false);

    try {
      const response = await api.post(
        "/ai/suggest-maintenance",
        maintenanceForm,
        { timeout: AI_REQUEST_TIMEOUT_MS },
      );
      await waitForMinimumThinking(startedAt);
      const answer = response.data?.response;
      setMaintenanceResult(answer || "AI chưa trả về đề xuất bảo trì.");
      setMaintenanceAnimating(Boolean(answer));
    } catch (error) {
      setMaintenanceError(
        getAIRequestErrorMessage(error, "Không thể tạo đề xuất bảo trì."),
      );
    } finally {
      setMaintenanceLoading(false);
    }
  };

  const handleFindRoom = async (event) => {
    event.preventDefault();
    const startedAt = Date.now();
    setRoomLoading(true);
    setRoomError("");
    setRoomResult(null);
    setRoomAnimating(false);

    try {
      const response = await api.post(
        "/ai/find-room",
        {
          ...roomForm,
          capacity: Number(roomForm.capacity),
        },
        { timeout: AI_REQUEST_TIMEOUT_MS },
      );
      await waitForMinimumThinking(startedAt);
      setRoomResult(response.data);
      setRoomAnimating(Boolean(response.data?.response));
    } catch (error) {
      setRoomError(
        getAIRequestErrorMessage(error, "Không thể tìm phòng."),
      );
    } finally {
      setRoomLoading(false);
    }
  };

  const tabs = [
    { id: "chat", icon: MessageSquare, label: "Chat AI" },
    { id: "incident", icon: AlertTriangle, label: "Phân tích sự cố" },
    { id: "maintenance", icon: Wrench, label: "Bảo trì thiết bị" },
    { id: "room", icon: Search, label: "Tìm phòng" },
  ];

  const handleTabChange = (tabId) => {
    if (tabId !== "chat") {
      setMessages((previous) =>
        previous.map((message) =>
          message.animate ? { ...message, animate: false } : message,
        ),
      );
    }
    if (tabId !== "incident") setIncidentAnimating(false);
    if (tabId !== "maintenance") setMaintenanceAnimating(false);
    if (tabId !== "room") setRoomAnimating(false);
    setActiveTab(tabId);
  };

  const renderError = (message) =>
    message ? (
      <div
        role="alert"
        className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
      >
        {message}
      </div>
    ) : null;

  const renderSubmitButton = (isLoading, idleText, loadingText, tone) => {
    const colors = {
      red: "bg-red-600 hover:bg-red-700 focus:ring-red-100",
      amber: "bg-amber-500 hover:bg-amber-600 focus:ring-amber-100",
      green: "bg-emerald-600 hover:bg-emerald-700 focus:ring-emerald-100",
    };

    return (
      <button
        type="submit"
        disabled={isLoading}
        className={`inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-white shadow-sm transition focus:outline-none focus:ring-4 disabled:cursor-not-allowed disabled:opacity-60 ${colors[tone]}`}
      >
        {isLoading ? (
          <>
            <LoaderCircle size={17} className="animate-spin" />
            {loadingText}
          </>
        ) : (
          <>
            {idleText}
            <ChevronRight size={17} />
          </>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-4 pb-4">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
            <Sparkles size={14} />
            Trợ lý cho Smart Campus
          </div>
          <h1 className="flex items-center gap-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[26px]">
            AI Assistant
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Hỏi về hệ thống, phân tích sự cố hoặc tìm phòng phù hợp.
          </p>
        </div>
      </header>

      <nav
        aria-label="Chức năng AI"
        className="flex w-full gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleTabChange(tab.id)}
              aria-current={isActive ? "page" : undefined}
              className={`flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition ${
                isActive
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"
              }`}
            >
              <Icon size={16} />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {activeTab === "chat" && (
        <section className="flex h-[min(56vh,560px)] min-h-[400px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm sm:h-[min(64vh,640px)] sm:min-h-[420px]">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 sm:px-5">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <Bot size={18} />
              </span>
              <div>
                <p className="text-sm font-bold text-slate-800">
                  Trò chuyện với AI
                </p>
                <p className="text-xs text-slate-400">
                  Lịch sử được lưu trong phiên trình duyệt này
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleClearChat}
              title="Xóa cuộc trò chuyện"
              aria-label="Xóa cuộc trò chuyện"
              className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
            >
              <Eraser size={15} />
              <span className="hidden sm:inline">Làm mới</span>
            </button>
          </div>

          <div
            ref={chatScrollRef}
            className="flex-1 space-y-4 overflow-y-auto bg-slate-50/60 p-4 sm:p-5"
            aria-live="polite"
          >
            {messages.map((message, index) => (
              <MessageBubble
                key={`${message.time || "message"}-${index}`}
                message={message}
                onAnimationComplete={() => finishChatAnimation(index)}
                onReveal={() => {
                  const container = chatScrollRef.current;
                  if (
                    container &&
                    container.scrollHeight - container.scrollTop - container.clientHeight < 180
                  ) {
                    container.scrollTop = container.scrollHeight;
                  }
                }}
              />
            ))}

            {loading && (
              <div className="flex items-end gap-3">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-white">
                  <Bot size={16} />
                </span>
                <div className="flex items-center gap-2 rounded-2xl rounded-bl-md border border-slate-100 bg-white px-4 py-3 text-sm text-slate-500 shadow-sm">
                  <ThinkingDots />
                </div>
              </div>
            )}

          </div>

          <div className="border-t border-slate-100 bg-white px-3 py-3 sm:px-4">
            <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
              {QUICK_QUESTIONS.map((question) => (
                <button
                  key={question}
                  type="button"
                  onClick={() => setInput(question)}
                  className="shrink-0 rounded-full border border-blue-100 bg-white px-3 py-1.5 text-xs font-medium text-blue-700 transition hover:bg-blue-50"
                >
                  {question}
                </button>
              ))}
            </div>

            <form onSubmit={handleSend} className="flex items-center gap-2">
              <input
                type="text"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Nhập câu hỏi của bạn..."
                aria-label="Câu hỏi cho AI"
                className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-50"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                aria-label="Gửi câu hỏi"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {loading ? (
                  <LoaderCircle size={18} className="animate-spin" />
                ) : (
                  <Send size={17} />
                )}
              </button>
            </form>
          </div>
        </section>
      )}

      {activeTab === "incident" && (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <SectionHeading
              icon={AlertTriangle}
              title="Phân tích sự cố"
              description="Nhập thông tin để AI đề xuất hướng xử lý."
              tone="red"
              action={
                <RefreshButton
                  onClick={handleResetIncident}
                  disabled={incidentLoading}
                />
              }
            />

            {renderError(incidentError)}

            <form onSubmit={handleAnalyzeIncident} className="space-y-4">
              <FormField label="Loại sự cố">
                <select
                  value={incidentForm.incident_type}
                  onChange={(event) =>
                    setIncidentForm((previous) => ({
                      ...previous,
                      incident_type: event.target.value,
                    }))
                  }
                  className={inputClassName}
                >
                  {Object.entries(INCIDENT_TYPES).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField label="Mã phòng">
                <input
                  type="text"
                  value={incidentForm.room_code}
                  onChange={(event) =>
                    setIncidentForm((previous) => ({
                      ...previous,
                      room_code: event.target.value,
                    }))
                  }
                  placeholder="Ví dụ: A101"
                  className={inputClassName}
                  required
                />
              </FormField>

              <FormField label="Mô tả chi tiết">
                <textarea
                  value={incidentForm.description}
                  onChange={(event) =>
                    setIncidentForm((previous) => ({
                      ...previous,
                      description: event.target.value,
                    }))
                  }
                  rows={4}
                  placeholder="Mô tả tình trạng đang xảy ra..."
                  className={`${inputClassName} resize-y`}
                  required
                />
              </FormField>

              {renderSubmitButton(
                incidentLoading,
                "Phân tích sự cố",
                "Đang phân tích...",
                "red",
              )}
            </form>
          </section>

          <ResultPanel
            title="Kết quả phân tích"
            description="Nguyên nhân và hướng xử lý đề xuất"
            icon={Sparkles}
          >
            {incidentLoading ? (
              <ThinkingDots panel />
            ) : incidentResult ? (
              <ResultContent
                content={incidentResult}
                animate={incidentAnimating}
                onAnimationComplete={() => setIncidentAnimating(false)}
              />
            ) : (
              <EmptyResult
                icon={AlertTriangle}
                text="Kết quả phân tích sẽ xuất hiện tại đây."
              />
            )}
          </ResultPanel>
        </div>
      )}

      {activeTab === "maintenance" && (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <SectionHeading
              icon={Wrench}
              title="Đề xuất bảo trì"
              description="Mô tả thiết bị và vấn đề cần xử lý."
              tone="amber"
              action={
                <RefreshButton
                  onClick={handleResetMaintenance}
                  disabled={maintenanceLoading}
                />
              }
            />

            {renderError(maintenanceError)}

            <form onSubmit={handleSuggestMaintenance} className="space-y-4">
              <FormField label="Tên thiết bị">
                <input
                  type="text"
                  value={maintenanceForm.device_name}
                  onChange={(event) =>
                    setMaintenanceForm((previous) => ({
                      ...previous,
                      device_name: event.target.value,
                    }))
                  }
                  placeholder="Ví dụ: Máy chiếu phòng A101"
                  className={inputClassName}
                  required
                />
              </FormField>

              <FormField label="Loại thiết bị">
                <select
                  value={maintenanceForm.device_type}
                  onChange={(event) =>
                    setMaintenanceForm((previous) => ({
                      ...previous,
                      device_type: event.target.value,
                    }))
                  }
                  className={inputClassName}
                >
                  {DEVICE_TYPES.map((device) => (
                    <option key={device.value} value={device.value}>
                      {device.label}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField label="Ngày bảo trì gần nhất">
                <input
                  type="date"
                  value={maintenanceForm.last_maintenance}
                  onChange={(event) =>
                    setMaintenanceForm((previous) => ({
                      ...previous,
                      last_maintenance: event.target.value,
                    }))
                  }
                  className={inputClassName}
                />
              </FormField>

              <FormField label="Vấn đề hiện tại">
                <textarea
                  value={maintenanceForm.issue}
                  onChange={(event) =>
                    setMaintenanceForm((previous) => ({
                      ...previous,
                      issue: event.target.value,
                    }))
                  }
                  rows={4}
                  placeholder="Mô tả dấu hiệu hoặc lỗi của thiết bị..."
                  className={`${inputClassName} resize-y`}
                  required
                />
              </FormField>

              {renderSubmitButton(
                maintenanceLoading,
                "Đề xuất bảo trì",
                "Đang tạo đề xuất...",
                "amber",
              )}
            </form>
          </section>

          <ResultPanel
            title="Đề xuất từ AI"
            description="Các bước bảo trì và lịch dự kiến"
            icon={Wrench}
          >
            {maintenanceLoading ? (
              <ThinkingDots panel />
            ) : maintenanceResult ? (
              <ResultContent
                content={maintenanceResult}
                animate={maintenanceAnimating}
                onAnimationComplete={() => setMaintenanceAnimating(false)}
              />
            ) : (
              <EmptyResult
                icon={Wrench}
                text="Đề xuất bảo trì sẽ xuất hiện tại đây."
              />
            )}
          </ResultPanel>
        </div>
      )}

      {activeTab === "room" && (
        <div className="grid gap-4 xl:min-h-[min(64vh,640px)] xl:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <SectionHeading
              icon={Building2}
              title="Tìm phòng phù hợp"
              description="Chọn sức chứa và điều kiện sử dụng."
              tone="green"
              action={
                <RefreshButton onClick={handleResetRoom} disabled={roomLoading} />
              }
            />

            {renderError(roomError)}

            <form onSubmit={handleFindRoom} className="space-y-4">
              <FormField label="Sức chứa tối thiểu">
                <input
                  type="number"
                  min="1"
                  value={roomForm.capacity}
                  onChange={(event) =>
                    setRoomForm((previous) => ({
                      ...previous,
                      capacity: event.target.value,
                    }))
                  }
                  className={inputClassName}
                  required
                />
              </FormField>

              <FormField label="Loại phòng">
                <select
                  value={roomForm.type}
                  onChange={(event) =>
                    setRoomForm((previous) => ({
                      ...previous,
                      type: event.target.value,
                    }))
                  }
                  className={inputClassName}
                >
                  {ROOM_TYPES.map((roomType) => (
                    <option key={roomType.value} value={roomType.value}>
                      {roomType.label}
                    </option>
                  ))}
                </select>
              </FormField>

              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Ngày cần phòng">
                  <input
                    type="date"
                    value={roomForm.date}
                    onChange={(event) =>
                      setRoomForm((previous) => ({
                        ...previous,
                        date: event.target.value,
                      }))
                    }
                    className={inputClassName}
                  />
                </FormField>

                <FormField label="Giờ bắt đầu">
                  <input
                    type="time"
                    value={roomForm.time}
                    onChange={(event) =>
                      setRoomForm((previous) => ({
                        ...previous,
                        time: event.target.value,
                      }))
                    }
                    className={inputClassName}
                  />
                </FormField>
              </div>

              {renderSubmitButton(
                roomLoading,
                "Tìm phòng",
                "Đang tìm phòng...",
                "green",
              )}
            </form>
          </section>

          <ResultPanel
            title="Kết quả tìm phòng"
            description="Các phòng trống phù hợp với yêu cầu"
            icon={Search}
          >
            {roomLoading ? (
              <ThinkingDots panel />
            ) : roomResult ? (
              <div className="space-y-4">
                {Array.isArray(roomResult.rooms) &&
                roomResult.rooms.length > 0 ? (
                  <div className="space-y-2">
                    {roomResult.rooms.map((room) => (
                      <div
                        key={room.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-100 bg-emerald-50/70 p-3"
                      >
                        <div>
                          <p className="font-bold text-emerald-800">
                            {room.code}
                          </p>
                          <p className="text-xs text-slate-500">
                            {room.building_code
                              ? `${room.building_code} · `
                              : ""}
                            Tầng {room.floor_number}
                          </p>
                        </div>
                        <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-emerald-700">
                          {room.capacity} chỗ
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                    Không tìm thấy phòng trống phù hợp với sức chứa đã chọn.
                  </p>
                )}

                {roomResult.response && (
                  <ResultContent
                    content={roomResult.response}
                    animate={roomAnimating}
                    onAnimationComplete={() => setRoomAnimating(false)}
                  />
                )}
              </div>
            ) : (
              <EmptyResult
                icon={CircleHelp}
                text="Kết quả tìm phòng sẽ xuất hiện tại đây."
              />
            )}
          </ResultPanel>
        </div>
      )}
    </div>
  );
}
