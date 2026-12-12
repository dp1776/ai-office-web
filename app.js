/* AI 비서실 웹 대시보드
 * - Google 로그인 게이트 → 세션 토큰은 sessionStorage 에만 저장
 * - 탭 1 비서실 지시 : 대상 선택 → 1회 질문, 25초 폴링, 띄우면 즉시 ack
 * - 탭 2 에이전트 채팅방 : 28초마다 피드 동기화, 3인 말풍선
 * 프론트엔드에는 비밀값이 없습니다. config.js 의 공개값 2개만 사용합니다.
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var BASE = String(CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "");

  var SESSION_KEY = "aiOffice.session";
  var OFFICE_KEY = "aiOffice.office";
  var ROOM_KEY = "aiOffice.room";

  var OFFICE_POLL_MS = 25000; /* 비서실 지시: 25초 폴링 */
  var ROOM_SYNC_MS = 28000; /* 에이전트 채팅방: 28초 동기화 */

  var SPEAKERS = {
    me: { name: "나", initial: "나" },
    pickle: { name: "피클AI", initial: "피" },
    muse: { name: "메타 뮤즈", initial: "뮤" },
  };
  /* source = 그 항목을 답하는 쪽. web·agent-room 은 메타 뮤즈, pickle 은 피클AI. */
  var SOURCE_SPEAKER = { web: "muse", "agent-room": "muse", pickle: "pickle" };
  /* 지시를 보낼 때: 피클AI 는 source=pickle, 메타 뮤즈는 source=web */
  var TARGET_SOURCE = { pickle: "pickle", muse: "web" };

  var state = {
    token: "",
    email: "",
    expiresAt: 0,
    tab: "office",
    office: { target: "pickle", items: [] },
    room: { mode: "single", turns: 4, target: "pickle", items: [], tidied: false },
    timers: { office: null, room: null },
    googleReady: false,
  };

  var el = {};

  /* ------------------------------------------------------------- 유틸 */
  function $(id) {
    return document.getElementById(id);
  }

  function show(node, visible) {
    if (!node) return;
    node.classList.toggle("hidden", !visible);
  }

  function readJSON(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      /* 저장 실패는 화면 동작에 영향 없음 */
    }
  }

  function timeLabel(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function toast(message) {
    el.toast.textContent = message;
    show(el.toast, true);
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      show(el.toast, false);
    }, 3200);
  }

  function stripMeetingHead(text) {
    return String(text || "").replace(/^\[자동 회의 \d+\/\d+\]\s*/, "");
  }

  function isConfigured() {
    return (
      /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(CLIENT_ID) ||
      (/\.apps\.googleusercontent\.com$/i.test(CLIENT_ID) && CLIENT_ID.indexOf("YOUR_") !== 0)
    ) && /^https?:\/\//i.test(BASE) && BASE.indexOf("YOUR-RELAY") === -1;
  }

  /* --------------------------------------------------------------- API */
  function api(path, options) {
    options = options || {};
    var headers = { "Content-Type": "application/json" };
    if (state.token) headers.Authorization = "Bearer " + state.token;
    return fetch(BASE + path, {
      method: options.method || "GET",
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
    }).then(function (res) {
      if (res.status === 401) {
        var err = new Error("unauthorized");
        err.unauthorized = true;
        throw err;
      }
      if (!res.ok) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            var msg = data && data.detail ? data.detail : "요청이 실패했어요 (" + res.status + ")";
            throw new Error(typeof msg === "string" ? msg : "요청이 실패했어요 (" + res.status + ")");
          });
      }
      return res.json();
    });
  }

  function handleError(err) {
    if (err && err.unauthorized) {
      logout("세션이 만료됐어요. 다시 로그인해 주세요.");
      return;
    }
    toast(err && err.message ? err.message : "잠시 뒤 다시 시도해 주세요.");
  }

  /* ------------------------------------------------------------ 로그인 */
  function loadSession() {
    var saved = readJSON(SESSION_KEY, null);
    if (!saved || !saved.token) return false;
    if (saved.expiresAt && Date.now() >= saved.expiresAt * 1000) {
      sessionStorage.removeItem(SESSION_KEY);
      return false;
    }
    state.token = saved.token;
    state.email = saved.email || "";
    state.expiresAt = saved.expiresAt || 0;
    return true;
  }

  function saveSession(payload) {
    state.token = payload.token;
    state.email = payload.email || "";
    state.expiresAt = payload.expires_at || 0;
    writeJSON(SESSION_KEY, {
      token: state.token,
      email: state.email,
      expiresAt: state.expiresAt,
    });
  }

  function showLogin(message, isError) {
    show(el.loginView, true);
    show(el.appView, false);
    show(el.userBox, false);
    el.loginStatus.textContent = message || "Google 계정으로 로그인해 주세요.";
    el.loginStatus.classList.toggle("is-error", !!isError);
    stopTimers();
  }

  function enterApp() {
    show(el.loginView, false);
    show(el.appView, true);
    show(el.userBox, true);
    el.userEmail.textContent = state.email || "";
    if (state.expiresAt) {
      var mins = Math.max(1, Math.round((state.expiresAt * 1000 - Date.now()) / 60000));
      el.officeStatus.textContent = "로그인 유지 " + mins + "분 · 다음 답변을 기다려요";
    }
    switchTab(state.tab);
    syncFeed();
  }

  function logout(message) {
    sessionStorage.removeItem(SESSION_KEY);
    state.token = "";
    state.email = "";
    state.expiresAt = 0;
    state.office.items = [];
    state.room.items = [];
    writeJSON(OFFICE_KEY, { target: state.office.target, items: [] });
    if (window.google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.disableAutoSelect();
      } catch (e) {
        /* 무시 */
      }
    }
    renderOffice();
    renderRoom();
    showLogin(message || "로그인해 주세요.", !!message);
  }

  function onCredential(response) {
    if (!response || !response.credential) return;
    el.loginStatus.textContent = "확인 중…";
    api("/api/auth/google", { method: "POST", body: { id_token: response.credential } })
      .then(function (data) {
        saveSession(data);
        el.loginStatus.textContent = "";
        enterApp();
      })
      .catch(function (err) {
        var text =
          err && err.message === "unauthorized"
            ? "이 계정으로는 들어올 수 없어요."
            : err && err.message
            ? err.message
            : "로그인에 실패했어요.";
        el.loginStatus.textContent = text;
        el.loginStatus.classList.add("is-error");
      });
  }

  function initGoogle(attempt) {
    attempt = attempt || 0;
    if (!window.google || !google.accounts || !google.accounts.id) {
      if (attempt < 40) {
        setTimeout(function () {
          initGoogle(attempt + 1);
        }, 250);
      } else {
        el.loginStatus.textContent = "Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.";
        el.loginStatus.classList.add("is-error");
      }
      return;
    }
    if (state.googleReady) return;
    state.googleReady = true;
    google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    google.accounts.id.renderButton(el.googleButton, {
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "ko",
      width: 280,
    });
  }

  /* --------------------------------------------------------- 공용 렌더러 */
  function makeAvatar(speaker) {
    var node = document.createElement("div");
    node.className = "avatar avatar--" + speaker;
    node.textContent = SPEAKERS[speaker].initial;
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function makeBubble(speaker, text, opts) {
    opts = opts || {};
    var wrap = document.createElement("div");
    wrap.className = "msg" + (speaker === "me" ? " msg--me" : "");

    var body = document.createElement("div");
    body.className = "msg__body";

    var name = document.createElement("div");
    name.className = "nameplate";
    name.textContent = SPEAKERS[speaker].name + (opts.to ? " → " + opts.to : "");
    body.appendChild(name);

    var bubble = document.createElement("div");
    bubble.className = "bubble bubble--" + speaker + (opts.pending ? " bubble--pending" : "");
    bubble.textContent = text;
    body.appendChild(bubble);

    var metaParts = [];
    if (opts.turn) metaParts.push(opts.turn);
    if (opts.time) metaParts.push(opts.time);
    if (metaParts.length) {
      var meta = document.createElement("div");
      meta.className = "bubble__meta";
      if (opts.turn) {
        var badge = document.createElement("span");
        badge.className = "turn-badge";
        badge.textContent = opts.turn;
        meta.appendChild(badge);
      }
      if (opts.time) {
        var t = document.createElement("span");
        t.textContent = opts.time;
        meta.appendChild(t);
      }
      body.appendChild(meta);
    }

    wrap.appendChild(makeAvatar(speaker));
    wrap.appendChild(body);
    return wrap;
  }

  function makeRelayBadge(text) {
    var node = document.createElement("div");
    node.className = "relay-badge";
    node.textContent = text;
    return node;
  }

  function makeTyping() {
    var node = document.createElement("div");
    node.className = "typing";
    node.innerHTML = "<span>답변 준비 중</span><i></i><i></i><i></i>";
    return node;
  }

  /* ------------------------------------------------- 탭 1: 비서실 지시 */
  function persistOffice() {
    writeJSON(OFFICE_KEY, {
      target: state.office.target,
      items: state.office.items.slice(-40),
    });
  }

  function renderOffice() {
    var thread = el.officeThread;
    thread.innerHTML = "";
    var items = state.office.items;
    if (!items.length) {
      var empty = document.createElement("div");
      empty.className = "empty";
      empty.innerHTML = "아직 지시한 내용이 없어요.<br />한 줄 적으면 25초 안에 답이 옵니다.";
      thread.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      thread.appendChild(
        makeBubble("me", item.message, {
          time: timeLabel(item.created_at),
          to: answererName(item.source),
        })
      );
      var speaker = SOURCE_SPEAKER[item.source] || "pickle";
      if (item.reply) {
        thread.appendChild(
          makeBubble(speaker, item.reply, { time: timeLabel(item.replied_at) })
        );
      } else {
        thread.appendChild(makeBubble(speaker, "…", { pending: true }));
        thread.appendChild(makeTyping());
      }
    });
    thread.scrollTop = thread.scrollHeight;
  }

  function sendOffice() {
    var text = el.officeInput.value.trim();
    if (!text) return;
    var target = state.office.target;
    el.officeSend.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, source: TARGET_SOURCE[target], meeting_turns: 1 },
    })
      .then(function (data) {
        el.officeInput.value = "";
        autoGrow(el.officeInput);
        var item = data.item;
        state.office.items.push({
          id: item.id,
          message: item.message,
          source: item.source,
          status: item.status,
          reply: null,
          created_at: item.created_at,
          replied_at: null,
        });
        persistOffice();
        renderOffice();
        el.officeStatus.textContent =
          (target === "pickle" ? "피클AI" : "메타 뮤즈") + "에게 보냈어요 · 다음 답변을 기다려요";
        pollOfficeReplies();
      })
      .catch(handleError)
      .then(function () {
        el.officeSend.disabled = false;
      });
  }

  /* 25초 폴링: 완료·미확인 답변을 가져와 붙이고, 띄우자마자 ack */
  function pollOfficeReplies() {
    if (!state.token) return;
    api("/api/muse-chat/replies?limit=50")
      .then(function (data) {
        var items = (data && data.items) || [];
        if (!items.length) return;
        var byId = {};
        state.office.items.forEach(function (item) {
          byId[item.id] = item;
        });
        var ackIds = [];
        var changed = false;
        items.forEach(function (incoming) {
          if (!byId[incoming.id]) return;
          if (!incoming.reply) return;
          byId[incoming.id].reply = incoming.reply;
          byId[incoming.id].status = "done";
          byId[incoming.id].replied_at = incoming.replied_at;
          ackIds.push(incoming.id);
          changed = true;
        });
        if (!changed) return;
        persistOffice();
        renderOffice();
        el.officeStatus.textContent = "답변이 도착했어요 · " + timeLabel(new Date().toISOString());
        api("/api/muse-chat/ack", { method: "POST", body: { ids: ackIds } }).catch(function () {
          /* ack 실패는 다음 폴링에서 다시 시도 */
        });
      })
      .catch(function (err) {
        if (err && err.unauthorized) handleError(err);
      });
  }

  /* --------------------------------------------- 탭 2: 에이전트 채팅방 */
  function recipientName(source) {
    var speaker = SOURCE_SPEAKER[source] || "pickle";
    return SPEAKERS[speaker].name;
  }

  /* 1회 질문도 누가 답하는지 이름표에 보여 준다 */
  function answererName(source) {
    return recipientName(source);
  }

  function renderRoom() {
    var thread = el.roomThread;
    thread.innerHTML = "";

    if (state.room.tidied) {
      var note = document.createElement("div");
      note.className = "empty";
      note.innerHTML = "화면을 정리했어요.<br />되돌리기를 누르면 다시 보입니다.";
      thread.appendChild(note);
      el.restoreBtn.disabled = false;
      return;
    }
    el.restoreBtn.disabled = true;

    var items = state.room.items;
    if (!items.length) {
      var empty = document.createElement("div");
      empty.className = "empty";
      empty.innerHTML =
        "조용한 방이에요.<br />여기서 말을 걸면 피클과 뮤즈가 서로 이어서 답합니다.";
      thread.appendChild(empty);
      return;
    }

    items.forEach(function (item) {
      var isMeeting = !!item.meeting_id;
      var turn = isMeeting ? item.turn_index || 1 : 0;
      var max = isMeeting ? item.max_turns || 0 : 0;
      var turnText = isMeeting && turn ? turn + "/" + max : "";

      if (isMeeting && turn >= 2) {
        /* 2턴 이후 중계문은 접고 가운데 배지 한 줄로 */
        var who = recipientName(item.source);
        var label =
          item.status === "done"
            ? "🤝 회의 " + turn + "/" + max + " · " + who + " 전달 완료"
            : "🤝 회의 " + turn + "/" + max + " · " + who + "에게 전달 중";
        thread.appendChild(makeRelayBadge(label));
      } else {
        var text = isMeeting ? stripMeetingHead(item.message) : item.message;
        thread.appendChild(
          makeBubble("me", text, {
            turn: turnText,
            time: timeLabel(item.created_at),
            to: answererName(item.source),
          })
        );
      }

      if (item.reply) {
        var speaker = SOURCE_SPEAKER[item.source] || "pickle";
        thread.appendChild(
          makeBubble(speaker, item.reply, {
            turn: turnText,
            time: timeLabel(item.replied_at),
          })
        );
      } else if (item.status === "pending") {
        thread.appendChild(makeTyping());
      }
    });
    thread.scrollTop = thread.scrollHeight;
  }

  /* 28초마다 피드 동기화 */
  function syncFeed() {
    if (!state.token) return;
    api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.room.items = (data && data.items) || [];
        renderRoom();
        var pending = state.room.items.filter(function (i) {
          return i.status === "pending";
        });
        var stamp = timeLabel(new Date().toISOString());
        if (pending.length) {
          el.roomStatus.textContent =
            "다음 답변을 기다려요 · 대기 " + pending.length + "건 · " + stamp + " 동기화";
        } else {
          el.roomStatus.textContent = "모두 답변 완료 · " + stamp + " 동기화";
        }
      })
      .catch(function (err) {
        if (err && err.unauthorized) handleError(err);
      });
  }

  function sendRoom() {
    var text = el.roomInput.value.trim();
    if (!text) return;
    var isMeeting = state.room.mode === "meeting";
    var body = isMeeting
      ? { message: text, source: "web", meeting_turns: state.room.turns }
      : { message: text, source: TARGET_SOURCE[state.room.target], meeting_turns: 1 };

    el.roomSend.disabled = true;
    api("/api/muse-chat/send", { method: "POST", body: body })
      .then(function () {
        el.roomInput.value = "";
        autoGrow(el.roomInput);
        if (state.room.tidied) {
          state.room.tidied = false;
          el.restoreBtn.disabled = true;
        }
        el.roomStatus.textContent = isMeeting
          ? "자동 회의 " + state.room.turns + "턴을 시작했어요 · 다음 답변을 기다려요"
          : "보냈어요 · 다음 답변을 기다려요";
        return syncFeed();
      })
      .catch(handleError)
      .then(function () {
        el.roomSend.disabled = false;
      });
  }

  /* ------------------------------------------------------------- 타이머 */
  function startTimers() {
    stopTimers();
    state.timers.office = setInterval(pollOfficeReplies, OFFICE_POLL_MS);
    state.timers.room = setInterval(syncFeed, ROOM_SYNC_MS);
  }

  function stopTimers() {
    if (state.timers.office) clearInterval(state.timers.office);
    if (state.timers.room) clearInterval(state.timers.room);
    state.timers.office = null;
    state.timers.room = null;
  }

  /* --------------------------------------------------------------- 탭 전환 */
  function switchTab(tab) {
    state.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (node) {
      node.classList.toggle("is-active", node.dataset.tab === tab);
    });
    show($("tab-office"), tab === "office");
    show($("tab-room"), tab === "room");
    if (tab === "office") pollOfficeReplies();
    else syncFeed();
  }

  /* ----------------------------------------------------------- 입력 도우미 */
  function autoGrow(node) {
    node.style.height = "auto";
    node.style.height = Math.min(node.scrollHeight, 120) + "px";
  }

  function bindChips(container, attr, onPick) {
    if (!container) return;
    Array.prototype.forEach.call(container.querySelectorAll(".chip"), function (chip) {
      chip.addEventListener("click", function () {
        Array.prototype.forEach.call(container.querySelectorAll(".chip"), function (other) {
          other.classList.toggle("is-active", other === chip);
        });
        onPick(chip.dataset[attr]);
      });
    });
  }

  function persistRoom() {
    writeJSON(ROOM_KEY, {
      mode: state.room.mode,
      turns: state.room.turns,
      target: state.room.target,
    });
  }

  function applyRoomUi() {
    show(el.turnsSelect, state.room.mode === "meeting");
    show(el.roomTargetRow, state.room.mode === "single");
    Array.prototype.forEach.call(el.modeChips.querySelectorAll(".chip"), function (chip) {
      chip.classList.toggle("is-active", chip.dataset.mode === state.room.mode);
    });
    el.turnsSelect.value = String(state.room.turns);
  }

  /* ---------------------------------------------------------------- 부트 */
  function boot() {
    el.loginView = $("login-view");
    el.appView = $("app-view");
    el.googleButton = $("google-button");
    el.loginStatus = $("login-status");
    el.userBox = $("user-box");
    el.userEmail = $("user-email");
    el.officeThread = $("office-thread");
    el.officeStatus = $("office-status");
    el.officeForm = $("office-form");
    el.officeInput = $("office-input");
    el.officeSend = $("office-send");
    el.roomThread = $("room-thread");
    el.roomStatus = $("room-status");
    el.roomForm = $("room-form");
    el.roomInput = $("room-input");
    el.roomSend = $("room-send");
    el.restoreBtn = $("restore-btn");
    el.tidyingBtn = $("tidying-btn");
    el.turnsSelect = $("turns-select");
    el.modeChips = $("mode-chips");
    el.roomTargetRow = $("room-target-row");
    el.toast = $("toast");

    var savedOffice = readJSON(OFFICE_KEY, { target: "pickle", items: [] });
    state.office.target = savedOffice.target === "muse" ? "muse" : "pickle";
    state.office.items = Array.isArray(savedOffice.items) ? savedOffice.items : [];

    var savedRoom = readJSON(ROOM_KEY, { mode: "single", turns: 4, target: "pickle" });
    state.room.mode = savedRoom.mode === "meeting" ? "meeting" : "single";
    state.room.turns = [4, 6, 8].indexOf(Number(savedRoom.turns)) >= 0 ? Number(savedRoom.turns) : 4;
    state.room.target = savedRoom.target === "muse" ? "muse" : "pickle";

    /* 탭 · 칩 초기 상태 */
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (node) {
      node.addEventListener("click", function () {
        switchTab(node.dataset.tab);
      });
    });

    Array.prototype.forEach.call($("office-targets").querySelectorAll(".chip"), function (chip) {
      chip.classList.toggle("is-active", chip.dataset.target === state.office.target);
    });
    bindChips($("office-targets"), "target", function (value) {
      state.office.target = value;
      persistOffice();
    });
    bindChips(el.roomTargets || $("room-targets"), "target", function (value) {
      state.room.target = value;
      persistRoom();
    });
    Array.prototype.forEach.call($("room-targets").querySelectorAll(".chip"), function (chip) {
      chip.classList.toggle("is-active", chip.dataset.target === state.room.target);
    });
    bindChips(el.modeChips, "mode", function (value) {
      state.room.mode = value === "meeting" ? "meeting" : "single";
      persistRoom();
      applyRoomUi();
    });
    el.turnsSelect.addEventListener("change", function () {
      state.room.turns = Number(el.turnsSelect.value) || 4;
      persistRoom();
    });
    applyRoomUi();

    /* 전송 */
    el.officeForm.addEventListener("submit", function (event) {
      event.preventDefault();
      sendOffice();
    });
    el.roomForm.addEventListener("submit", function (event) {
      event.preventDefault();
      sendRoom();
    });
    [el.officeInput, el.roomInput].forEach(function (node) {
      node.addEventListener("input", function () {
        autoGrow(node);
      });
      node.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          node.form.dispatchEvent(new Event("submit", { cancelable: true }));
        }
      });
    });

    /* 정리·되돌리기 — 화면에서만 */
    el.tidyingBtn.addEventListener("click", function () {
      state.room.tidied = true;
      renderRoom();
      el.roomStatus.textContent = "화면만 정리했어요 · 서버 기록은 그대로입니다";
    });
    el.restoreBtn.addEventListener("click", function () {
      state.room.tidied = false;
      renderRoom();
      syncFeed();
    });
    $("logout-btn").addEventListener("click", function () {
      logout("로그아웃했어요.");
    });

    renderOffice();
    renderRoom();

    if (!isConfigured()) {
      show(el.googleButton, false);
      el.loginStatus.textContent =
        "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 먼저 넣어 주세요.";
      el.loginStatus.classList.add("is-error");
      return;
    }

    if (loadSession()) {
      enterApp();
      startTimers();
    } else {
      showLogin();
      startTimers();
    }
    initGoogle(0);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
