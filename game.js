/* STAR RAIDER - web version
 * Accounts and the leaderboard are stored online with Firebase.
 */
(() => {
  "use strict";

  // ---------- constants ----------
  const WIDTH = 800;
  const HEIGHT = 600;
  const STEP = 1000 / 60;           // fixed 60 Hz game logic
  const MAX_SCORES = 10;
  const NAME_MAX_LEN = 12;
  const DISPLAY_MAX_LEN = 16;
  const PASSWORD_MIN_LEN = 6;
  const SCORE_MAX = 1000000;         // must match the Firestore rules

  const COLORS = {
    black: "#080814",
    white: "#ffffff",
    cyan: "#00ffff",
    yellow: "#ffe600",
    red: "#ff3c3c",
    green: "#3cff78",
    purple: "#b450ff",
    orange: "#ff9628",
    gray: "#b4b4c8",
    dim: "#8c8ca0",
  };

  const FONT = 'Consolas, "Courier New", monospace';

  // ---------- dom ----------
  const $ = (id) => document.getElementById(id);
  const canvas = $("game");
  const ctx = canvas.getContext("2d");

  const overlayEls = {
    login: $("login"),
    menu: $("menu"),
    gameover: $("gameover"),
    scores: $("scores"),
    pause: $("pause"),
    crash: $("crash"),
  };

  // ---------- state ----------
  let screen = "login";              // login | menu | playing | paused | gameover | scores
  let currentUser = null;            // Firebase user
  let currentName = "";              // username (used for login and the row id)
  let currentDisplay = "";           // name shown on the leaderboard
  let pendingName = "";              // username chosen during registration
  let pendingDisplay = "";           // display name chosen during registration
  let highlightUid = null;
  let authBusy = false;

  // =====================================================================
  //  online accounts (Firebase Auth + Firestore)
  // =====================================================================
  const FB_CONFIG = window.FIREBASE_CONFIG || {};
  const FIREBASE_READY =
    typeof firebase !== "undefined" &&
    typeof FB_CONFIG.apiKey === "string" &&
    typeof FB_CONFIG.projectId === "string" &&
    typeof FB_CONFIG.appId === "string" &&
    FB_CONFIG.apiKey.length > 0 &&
    FB_CONFIG.apiKey.indexOf("PASTE") === -1 &&
    FB_CONFIG.projectId.indexOf("PASTE") === -1 &&
    FB_CONFIG.appId.indexOf("PASTE") === -1;

  let auth = null;
  let db = null;

  if (FIREBASE_READY) {
    try {
      firebase.initializeApp(FB_CONFIG);
      auth = firebase.auth();
      db = firebase.firestore();
    } catch (err) {
      console.error("Firebase init failed:", err);
    }
  }

  function firebaseOk() {
    return !!(auth && db);
  }

  function usernameKey(name) {
    const trimmed = String(name || "").trim();
    return trimmed.normalize ? trimmed.normalize("NFKC").toLowerCase() : trimmed.toLowerCase();
  }

  // Firestore document ids use the exact username text. Only one casing can
  // exist per username because Firebase Auth rejects duplicates
  // case-insensitively, so the rules can compare the row id with the stored
  // profile name without any Unicode case mapping.
  function tableKey(name) {
    return String(name || "").trim();
  }

  // Firebase Auth needs an email-shaped identifier. The game builds one from
  // the username locally, so players never see or enter an email address.
  function authEmail(name) {
    const bytes = new TextEncoder().encode(usernameKey(name));
    let hex = "";
    for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
    return "u" + hex + "@players.starraider.app";
  }

  function authMessage(err) {
    const code = (err && err.code) || "";
    const messages = {
      "auth/email-already-in-use": "That username is already taken.",
      "auth/invalid-email": "Invalid username.",
      "auth/weak-password": "Password must be at least " + PASSWORD_MIN_LEN + " characters.",
      "auth/user-not-found": "Wrong username or password.",
      "auth/wrong-password": "Wrong username or password.",
      "auth/invalid-credential": "Wrong username or password.",
      "auth/invalid-login-credentials": "Wrong username or password.",
      "auth/too-many-requests": "Too many attempts. Try again in a minute.",
      "auth/network-request-failed": "Network error. Check your connection.",
      "auth/configuration-not-found": "Firebase Authentication is not set up. Enable Email/Password in the Firebase console.",
      "auth/operation-not-allowed": "Email/Password sign-in is disabled. Enable it in the Firebase console.",
      "auth/unauthorized-domain": "This domain is not allowed. Add it in Firebase Authentication -> Settings -> Authorized domains.",
      "permission-denied": "The online database rejected this. Check the Firestore rules.",
    };
    return messages[code] || (err && err.message) || "Something went wrong.";
  }

  function safeUsernameFromEmail(email) {
    const match = /^u([0-9a-f]+)@players\.starraider\.app$/i.exec(String(email || ""));
    if (!match) return "";
    try {
      const bytes = new Uint8Array(match[1].match(/.{2}/g).map((hex) => parseInt(hex, 16)));
      return new TextDecoder().decode(bytes);
    } catch (err) {
      return "";
    }
  }

  function isNewLeaderboardEntry(data) {
    return typeof data.uid === "string" && data.uid.length > 0;
  }

  async function fetchLeaderboard(limit) {
    // New rows are stored under the username key; older rows used the Firebase
    // uid. Read a few extra and keep one row per player (the newest format
    // wins) so legacy duplicates never appear.
    const snap = await db
      .collection("leaderboard")
      .orderBy("score", "desc")
      .limit(Math.max(limit * 3 + 20, 30))
      .get();

    const byUid = new Map();
    snap.docs.forEach((doc) => {
      const data = doc.data() || {};
      const fresh = isNewLeaderboardEntry(data);
      const uid = fresh ? data.uid : doc.id;
      const row = {
        uid: uid,
        name: String(data.name || "player").trim() || "player",
        score: Number(data.score) || 0,
        level: Number(data.level) || 1,
        date: data.date || "",
      };
      const previous = byUid.get(uid);
      if (!previous || (!previous.fresh && fresh)) {
        byUid.set(uid, { row: row, fresh: fresh });
      }
    });

    return Array.from(byUid.values())
      .map((entry) => entry.row)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  // Older versions stored the row under the random Firebase uid. Move it to
  // the username key the first time a player logs in with the new version.
  async function migrateLegacyEntry(uid, username, display) {
    if (!uid || !username) return;
    const legacy = await db.collection("leaderboard").doc(uid).get();
    if (!legacy.exists) return;
    const old = legacy.data() || {};
    if (isNewLeaderboardEntry(old)) return;

    const ref = db.collection("leaderboard").doc(tableKey(username));
    const existing = await ref.get();
    if (existing.exists) return;

    await ref.set({
      uid: uid,
      username: username,
      name: display || username,
      score: Math.min(SCORE_MAX, Math.max(0, Math.floor(Number(old.score) || 0))),
      level: Math.max(1, Math.floor(Number(old.level) || 1)),
      date: old.date || today(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }

  async function fetchBest(uid, username, display) {
    if (!uid || !username) return null;
    const ref = db.collection("leaderboard").doc(tableKey(username));
    const doc = await ref.get();
    if (doc.exists && isNewLeaderboardEntry(doc.data() || {})) {
      const data = doc.data() || {};
      return {
        score: Number(data.score) || 0,
        level: Number(data.level) || 1,
        date: data.date || "",
      };
    }

    const legacy = await db.collection("leaderboard").doc(uid).get();
    if (!legacy.exists) return null;
    const old = legacy.data() || {};
    if (isNewLeaderboardEntry(old)) return null;

    try {
      await migrateLegacyEntry(uid, username, display);
    } catch (err) {
      console.warn("Could not move the old score to the new table:", err);
    }

    return {
      score: Number(old.score) || 0,
      level: Number(old.level) || 1,
      date: old.date || "",
    };
  }

  async function saveScore(uid, username, display, score, level) {
    if (score <= 0 || !uid || !username) return false;
    const ref = db.collection("leaderboard").doc(tableKey(username));
    const doc = await ref.get();
    const data = doc.exists ? (doc.data() || {}) : {};
    const best = isNewLeaderboardEntry(data) ? Number(data.score) || 0 : -1;
    if (score <= best) return false;
    await ref.set({
      uid: uid,
      username: username,
      name: display || username,
      score: Math.min(SCORE_MAX, Math.floor(score)),
      level: Math.max(1, Math.floor(level)),
      date: today(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  }

  function validUsername(name) {
    return /^[\p{L}\p{N}_-]{1,12}$/u.test(name);
  }

  function validDisplayName(name) {
    return /^[\p{L}\p{N} _-]{1,16}$/u.test(name);
  }

  function today() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  // =====================================================================
  //  ui helpers
  // =====================================================================
  function showOverlay(name) {
    for (const key of Object.keys(overlayEls)) {
      overlayEls[key].classList.toggle("hidden", key !== name);
    }
  }

  function hideOverlays() {
    for (const key of Object.keys(overlayEls)) overlayEls[key].classList.add("hidden");
  }

  function setLoginError(message) {
    $("login-error").textContent = message || "";
  }

  function setAuthBusy(busy) {
    authBusy = busy;
    $("login-btn").disabled = busy;
    $("register-btn").disabled = busy;
  }

  function renderTable(table, rows, limit, highlight) {
    table.textContent = "";
    const head = document.createElement("tr");
    ["#", "PLAYER", "SCORE", "LV", "DATE"].forEach((label) => {
      const th = document.createElement("th");
      th.textContent = label;
      head.appendChild(th);
    });
    table.appendChild(head);

    if (rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "empty";
      td.textContent = "No scores yet. Go play!";
      tr.appendChild(td);
      table.appendChild(tr);
      return;
    }

    const needle = highlight || "";
    rows.slice(0, limit).forEach((row, index) => {
      const tr = document.createElement("tr");
      if (needle && row.uid === needle) tr.className = "me";
      [index + 1 + ".", row.name, row.score, row.level, row.date].forEach((value) => {
        const td = document.createElement("td");
        td.textContent = String(value);
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });
  }

  async function refreshMenu() {
    if (!currentUser) return;
    $("menu-user").textContent = currentDisplay && currentDisplay !== currentName
      ? "Logged in as: " + currentName + "  (" + currentDisplay + ")"
      : "Logged in as: " + currentName;
    try {
      const best = await fetchBest(currentUser.uid, currentName, currentDisplay);
      $("menu-best").textContent = best && best.score > 0
        ? "Your best: " + best.score + "  (Level " + best.level + ")"
        : "Your best: no games yet";
    } catch (err) {
      console.error(err);
      $("menu-best").textContent = "Could not load your score";
    }
    try {
      const rows = await fetchLeaderboard(6);
      renderTable($("menu-scores"), rows, 6, highlightUid);
    } catch (err) {
      console.error(err);
      renderTable($("menu-scores"), [], 6, highlightUid);
    }
  }

  function showLogin() {
    screen = "login";
    setLoginError("");
    $("password").value = "";
    $("display-name").value = "";
    showOverlay("login");
    $("config-msg").textContent = firebaseOk()
      ? ""
      : (typeof firebase === "undefined"
          ? "Could not load Firebase. Check your internet connection."
          : "Online accounts are not configured yet. Open README.md and follow the Firebase setup.");
    setTimeout(() => $("username").focus(), 0);
  }

  async function enterMenu() {
    screen = "menu";
    keys.clear();
    showOverlay("menu");
    await refreshMenu();
  }

  function backToMenu() {
    if (!currentUser) {
      showLogin();
      return;
    }
    enterMenu();
  }

  async function showScoreTable() {
    screen = "scores";
    renderTable($("table-scores"), [], MAX_SCORES, highlightUid);
    showOverlay("scores");
    try {
      const rows = await fetchLeaderboard(MAX_SCORES);
      renderTable($("table-scores"), rows, MAX_SCORES, highlightUid);
    } catch (err) {
      console.error(err);
    }
  }

  // =====================================================================
  //  auth actions
  // =====================================================================
  async function doLogin() {
    if (authBusy) return;
    if (!firebaseOk()) {
      setLoginError("Online accounts are not configured yet. See README.md.");
      return;
    }
    const username = $("username").value.trim();
    const password = $("password").value;
    if (!username) { setLoginError("Enter your username"); return; }
    if (!password) { setLoginError("Enter your password"); return; }

    setLoginError("");
    setAuthBusy(true);
    try {
      await auth.signInWithEmailAndPassword(authEmail(username), password);
      $("password").value = "";
    } catch (err) {
      setLoginError(authMessage(err));
    } finally {
      setAuthBusy(false);
    }
  }

  async function doRegister() {
    if (authBusy) return;
    if (!firebaseOk()) {
      setLoginError("Online accounts are not configured yet. See README.md.");
      return;
    }
    const name = $("username").value.trim();
    const password = $("password").value;
    const display = ($("display-name").value || "").trim().replace(/\s+/g, " ") || name;

    setLoginError("");
    if (!validUsername(name)) {
      setLoginError("Username: 1-" + NAME_MAX_LEN + " letters, numbers, _ or -");
      return;
    }
    if (!validDisplayName(display)) {
      setLoginError("Display name: 1-" + DISPLAY_MAX_LEN + " letters, numbers, spaces, _ or -");
      return;
    }
    if (password.length < PASSWORD_MIN_LEN) {
      setLoginError("Password must be at least " + PASSWORD_MIN_LEN + " characters");
      return;
    }

    setAuthBusy(true);
    try {
      pendingName = name;
      pendingDisplay = display;
      const cred = await auth.createUserWithEmailAndPassword(authEmail(name), password);
      const user = cred.user;
      currentName = name;
      currentDisplay = display;
      highlightUid = user.uid;
      try {
        await user.updateProfile({ displayName: display });
        await db.collection("players").doc(user.uid).set({
          name: name,
          displayName: display,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
      } catch (profileErr) {
        console.warn("Could not save the profile:", profileErr);
      }
      $("password").value = "";
      // onAuthStateChanged opens the menu.
    } catch (err) {
      pendingName = "";
      pendingDisplay = "";
      console.error(err);
      setLoginError(authMessage(err));
    } finally {
      setAuthBusy(false);
    }
  }

  async function logout() {
    if (auth) {
      try { await auth.signOut(); } catch (err) { console.error(err); }
    }
    currentUser = null;
    currentName = "";
    currentDisplay = "";
    highlightUid = null;
    showLogin();
  }

  // =====================================================================
  //  input
  // =====================================================================
  const keys = new Set();
  const GAME_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"];

  window.addEventListener("keydown", (event) => {
    const tag = (event.target && event.target.tagName ? event.target.tagName : "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;

    if (GAME_KEYS.indexOf(event.code) !== -1 && (screen === "playing" || screen === "paused")) {
      event.preventDefault();
    }
    if (event.repeat) return;

    keys.add(event.code);

    if (event.code === "Escape" || event.code === "KeyP") {
      if (screen === "playing" || screen === "paused") togglePause();
      else if (screen === "scores" || screen === "gameover") backToMenu();
    }
  });

  window.addEventListener("keyup", (event) => {
    keys.delete(event.code);
  });

  window.addEventListener("blur", () => {
    keys.clear();
  });

  function wireTouchControls() {
    const root = $("touch-controls");
    if (!root) return;

    const release = (code, btn) => {
      keys.delete(code);
      if (btn) btn.classList.remove("pressed");
    };

    root.querySelectorAll("[data-key]").forEach((btn) => {
      const code = btn.dataset.key;
      const press = (event) => {
        event.preventDefault();
        keys.add(code);
        btn.classList.add("pressed");
      };
      const up = (event) => {
        event.preventDefault();
        release(code, btn);
      };
      btn.addEventListener("pointerdown", press);
      btn.addEventListener("pointerup", up);
      btn.addEventListener("pointercancel", up);
      btn.addEventListener("pointerleave", up);
      btn.addEventListener("contextmenu", (event) => event.preventDefault());
    });

    root.querySelectorAll("[data-action='pause']").forEach((btn) => {
      btn.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        btn.classList.add("pressed");
        if (screen === "playing" || screen === "paused") togglePause();
      });
      const up = (event) => { event.preventDefault(); btn.classList.remove("pressed"); };
      btn.addEventListener("pointerup", up);
      btn.addEventListener("pointercancel", up);
      btn.addEventListener("pointerleave", up);
    });

    window.addEventListener("blur", () => {
      root.querySelectorAll(".pressed").forEach((btn) => btn.classList.remove("pressed"));
    });
  }
  wireTouchControls();

  function togglePause() {
    if (screen === "playing") {
      screen = "paused";
      showOverlay("pause");
    } else if (screen === "paused") {
      screen = "playing";
      hideOverlays();
      if (document.activeElement) document.activeElement.blur();
    }
  }

  // =====================================================================
  //  game world
  // =====================================================================
  const rand = (min, max) => min + Math.random() * (max - min);
  const randInt = (min, max) => Math.floor(rand(min, max + 1));
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function weightedChoice(items, weights) {
    const total = weights.reduce((a, b) => a + b, 0);
    let roll = Math.random() * total;
    for (let i = 0; i < items.length; i++) {
      roll -= weights[i];
      if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  function overlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  const stars = [];
  for (let i = 0; i < 120; i++) {
    stars.push({
      x: rand(0, WIDTH),
      y: rand(0, HEIGHT),
      speed: rand(0.5, 3),
      size: weightedChoice([1, 2, 3], [3, 2, 1]),
      draw() {
        const brightness = Math.min(255, Math.floor(120 + this.speed * 40));
        ctx.fillStyle = "rgb(" + brightness + "," + brightness + "," + brightness + ")";
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
        ctx.fill();
      },
    });
  }

  function updateStars(factor) {
    for (const star of stars) {
      star.y += star.speed * factor;
      if (star.y > HEIGHT) {
        star.y = 0;
        star.x = rand(0, WIDTH);
      }
    }
  }

  class Particle {
    constructor(x, y, color) {
      this.x = x;
      this.y = y;
      const angle = rand(0, Math.PI * 2);
      const speed = rand(1, 6);
      this.vx = Math.cos(angle) * speed;
      this.vy = Math.sin(angle) * speed;
      this.life = randInt(20, 40);
      this.maxLife = this.life;
      this.color = color;
      this.size = rand(1.5, 4);
    }

    update() {
      this.x += this.vx;
      this.y += this.vy;
      this.vx *= 0.96;
      this.vy *= 0.96;
      this.life -= 1;
    }

    draw() {
      if (this.life <= 0) return;
      const alpha = this.life / this.maxLife;
      const r = Math.max(1, this.size * alpha);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = this.color;
      ctx.beginPath();
      ctx.arc(this.x, this.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function spawnExplosion(x, y, color, count) {
    const n = count === undefined ? 18 : count;
    for (let i = 0; i < n; i++) g.particles.push(new Particle(x, y, color));
  }

  class Bullet {
    constructor(x, y, direction, color, speed) {
      this.x = x;
      this.y = y;
      this.direction = direction;
      this.color = color;
      this.speed = speed === undefined ? 9 : speed;
      this.r = 4;
    }

    get rect() {
      return { x: this.x - this.r, y: this.y - this.r, w: this.r * 2, h: this.r * 2 };
    }

    update() {
      this.y += this.speed * this.direction;
    }

    draw() {
      ctx.fillStyle = this.color;
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = COLORS.white;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    offscreen() {
      return this.y < -10 || this.y > HEIGHT + 10;
    }
  }

  class Player {
    constructor() {
      this.x = WIDTH / 2;
      this.y = HEIGHT - 80;
      this.w = 40;
      this.h = 40;
      this.speed = 6;
      this.cooldown = 0;
      this.lives = 3;
      this.invincible = 0;
      this.thrustTimer = 0;
    }

    get rect() {
      return { x: this.x - this.w / 2, y: this.y - this.h / 2, w: this.w, h: this.h };
    }

    update(down) {
      if (down("ArrowLeft") || down("KeyA")) this.x -= this.speed;
      if (down("ArrowRight") || down("KeyD")) this.x += this.speed;
      if (down("ArrowUp") || down("KeyW")) this.y -= this.speed;
      if (down("ArrowDown") || down("KeyS")) this.y += this.speed;

      this.x = clamp(this.x, this.w / 2, WIDTH - this.w / 2);
      this.y = clamp(this.y, this.h / 2, HEIGHT - this.h / 2);

      if (this.cooldown > 0) this.cooldown -= 1;
      if (this.invincible > 0) this.invincible -= 1;
      this.thrustTimer += 1;
    }

    shoot(bullets) {
      if (this.cooldown > 0) return;
      bullets.push(new Bullet(this.x - 12, this.y, -1, COLORS.cyan));
      bullets.push(new Bullet(this.x + 12, this.y, -1, COLORS.cyan));
      this.cooldown = 10;
    }

    draw() {
      if (this.invincible > 0 && this.invincible % 6 < 3) return;

      const x = this.x;
      const y = this.y;
      const points = [
        [x, y - 22],
        [x - 18, y + 16],
        [x - 8, y + 10],
        [x, y + 16],
        [x + 8, y + 10],
        [x + 18, y + 16],
      ];
      ctx.fillStyle = COLORS.cyan;
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = COLORS.white;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = COLORS.yellow;
      ctx.beginPath();
      ctx.arc(x, y - 2, 5, 0, Math.PI * 2);
      ctx.fill();

      const flameLength = 10 + 4 * Math.sin(this.thrustTimer * 0.5);
      ctx.fillStyle = COLORS.orange;
      ctx.beginPath();
      ctx.moveTo(x - 8, y + 16);
      ctx.lineTo(x + 8, y + 16);
      ctx.lineTo(x, y + 16 + flameLength);
      ctx.closePath();
      ctx.fill();
    }
  }

  class Enemy {
    constructor(level) {
      this.x = rand(40, WIDTH - 40);
      this.y = -30;
      this.kind = weightedChoice(["basic", "zigzag", "shooter"], [5, 3, 2]);
      this.t = 0;

      if (this.kind === "basic") {
        this.speed = rand(1.5, 2.5) + level * 0.15;
        this.color = COLORS.red;
        this.hp = 1;
        this.size = 18;
        this.score = 10;
      } else if (this.kind === "zigzag") {
        this.speed = rand(1.8, 2.6) + level * 0.15;
        this.color = COLORS.purple;
        this.hp = 2;
        this.size = 20;
        this.score = 20;
      } else {
        this.speed = rand(1.0, 1.6) + level * 0.1;
        this.color = COLORS.orange;
        this.hp = 3;
        this.size = 22;
        this.score = 30;
        this.shootCd = randInt(60, 120);
      }
    }

    get rect() {
      return { x: this.x - this.size, y: this.y - this.size, w: this.size * 2, h: this.size * 2 };
    }

    update(enemyBullets) {
      this.t += 1;
      this.y += this.speed;
      if (this.kind === "zigzag") this.x += Math.sin(this.t * 0.1) * 3;
      if (this.kind === "shooter") {
        this.shootCd -= 1;
        if (this.shootCd <= 0 && this.y > 0) {
          enemyBullets.push(new Bullet(this.x, this.y, 1, COLORS.red, 5));
          this.shootCd = randInt(70, 130);
        }
      }
    }

    draw() {
      const x = this.x;
      const y = this.y;
      const s = this.size;

      if (this.kind === "basic") {
        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.moveTo(x, y + s);
        ctx.lineTo(x - s, y - s);
        ctx.lineTo(x + s, y - s);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = COLORS.white;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (this.kind === "zigzag") {
        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.arc(x, y, s, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = COLORS.white;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillStyle = this.color;
        roundRectPath(x - s, y - s, s * 2, s * 2, 6);
        ctx.fill();
        ctx.strokeStyle = COLORS.white;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    offscreen() {
      return this.y > HEIGHT + 50;
    }
  }

  class PowerUp {
    constructor(x, y) {
      this.x = x;
      this.y = y;
      this.speed = 2;
      this.size = 12;
      this.t = 0;
    }

    get rect() {
      return { x: this.x - this.size, y: this.y - this.size, w: this.size * 2, h: this.size * 2 };
    }

    update() {
      this.y += this.speed;
      this.t += 1;
    }

    offscreen() {
      return this.y > HEIGHT + 40;
    }

    draw() {
      const pulse = 3 * Math.sin(this.t * 0.2);
      ctx.fillStyle = COLORS.green;
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.size + pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = COLORS.white;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = COLORS.white;
      ctx.font = "20px " + FONT;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("+", this.x, this.y + 1);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }
  }

  function roundRectPath(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // ---------- game object ----------
  let g = null;

  function startGame() {
    g = {
      player: new Player(),
      bullets: [],
      enemyBullets: [],
      enemies: [],
      powerups: [],
      particles: [],
      score: 0,
      level: 1,
      spawnTimer: 0,
      shake: 0,
    };
    accumulator = 0;
    lastTime = 0;
    keys.clear();
    hideOverlays();
    screen = "playing";
    if (document.activeElement) document.activeElement.blur();
  }

  async function endGame() {
    const finalScore = g.score;
    const finalLevel = g.level;
    screen = "gameover";
    $("final-score").textContent = "Score: " + finalScore + "   Level: " + finalLevel;
    $("saved-msg").textContent = "";
    showOverlay("gameover");

    if (!currentUser || !firebaseOk()) {
      $("saved-msg").textContent = "Log in to save your score online";
      return;
    }

    $("saved-msg").textContent = "Saving score...";
    try {
      const saved = await saveScore(currentUser.uid, currentName, currentDisplay, finalScore, finalLevel);
      $("saved-msg").textContent = saved
        ? "Score saved to the online leaderboard"
        : "Best score unchanged";
      if (saved) highlightUid = currentUser.uid;
    } catch (err) {
      console.error(err);
      $("saved-msg").textContent = "Could not save score: " + authMessage(err);
    }
  }

  function update() {
    if (!g) return;

    const player = g.player;
    const down = (code) => keys.has(code);

    player.update(down);
    if (down("Space")) player.shoot(g.bullets);

    g.spawnTimer += 1;
    const spawnRate = Math.max(20, 55 - g.level * 3);
    if (g.spawnTimer >= spawnRate) {
      g.spawnTimer = 0;
      g.enemies.push(new Enemy(g.level));
    }

    for (const bullet of g.bullets) bullet.update();
    g.bullets = g.bullets.filter((b) => !b.offscreen());

    for (const bullet of g.enemyBullets) bullet.update();
    g.enemyBullets = g.enemyBullets.filter((b) => !b.offscreen());

    for (const enemy of g.enemies) enemy.update(g.enemyBullets);

    for (const powerup of g.powerups) powerup.update();
    g.powerups = g.powerups.filter((p) => !p.offscreen());

    // player bullets vs enemies
    for (const enemy of g.enemies.slice()) {
      for (const bullet of g.bullets.slice()) {
        if (!overlap(enemy.rect, bullet.rect)) continue;
        const bulletIndex = g.bullets.indexOf(bullet);
        if (bulletIndex !== -1) g.bullets.splice(bulletIndex, 1);
        enemy.hp -= 1;
        spawnExplosion(bullet.x, bullet.y, enemy.color, 6);
        if (enemy.hp <= 0) {
          spawnExplosion(enemy.x, enemy.y, enemy.color, 22);
          g.score += enemy.score;
          if (Math.random() < 0.12) g.powerups.push(new PowerUp(enemy.x, enemy.y));
          const enemyIndex = g.enemies.indexOf(enemy);
          if (enemyIndex !== -1) g.enemies.splice(enemyIndex, 1);
        }
        break;
      }
    }

    g.enemies = g.enemies.filter((e) => !e.offscreen());

    // enemy vs player
    if (player.invincible <= 0) {
      for (const enemy of g.enemies.slice()) {
        if (!overlap(enemy.rect, player.rect)) continue;
        g.enemies.splice(g.enemies.indexOf(enemy), 1);
        spawnExplosion(player.x, player.y, COLORS.red, 25);
        player.lives -= 1;
        player.invincible = 90;
        g.shake = 15;
        break;
      }
    }

    // enemy bullets vs player
    if (player.invincible <= 0) {
      for (const bullet of g.enemyBullets.slice()) {
        if (!overlap(bullet.rect, player.rect)) continue;
        g.enemyBullets.splice(g.enemyBullets.indexOf(bullet), 1);
        spawnExplosion(player.x, player.y, COLORS.red, 20);
        player.lives -= 1;
        player.invincible = 90;
        g.shake = 12;
        break;
      }
    }

    // power-ups
    for (const powerup of g.powerups.slice()) {
      if (!overlap(powerup.rect, player.rect)) continue;
      g.powerups.splice(g.powerups.indexOf(powerup), 1);
      player.lives = Math.min(5, player.lives + 1);
      spawnExplosion(powerup.x, powerup.y, COLORS.green, 14);
    }

    if (player.lives <= 0) {
      endGame();
      return;
    }

    g.level = 1 + Math.floor(g.score / 150);
    updateEffects();
  }

  function updateEffects() {
    if (!g) return;
    for (const particle of g.particles) particle.update();
    g.particles = g.particles.filter((p) => p.life > 0);
    if (g.shake > 0) g.shake -= 1;
  }

  // =====================================================================
  //  rendering
  // =====================================================================
  let dpr = 1;

  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(WIDTH * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
  }

  function drawHUD() {
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = COLORS.white;
    ctx.font = "20px " + FONT;
    ctx.fillText("Score: " + g.score, 16, 14);
    ctx.fillStyle = COLORS.yellow;
    ctx.fillText("Level: " + g.level, 16, 40);

    ctx.fillStyle = COLORS.red;
    for (let i = 0; i < g.player.lives; i++) {
      const right = WIDTH - 24 - i * 30;
      ctx.beginPath();
      ctx.moveTo(right, 14);
      ctx.lineTo(right - 10, 34);
      ctx.lineTo(right + 10, 34);
      ctx.closePath();
      ctx.fill();
    }
  }

  function render() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.black;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    for (const star of stars) star.draw();

    if (!g) return;

    let offsetX = 0;
    let offsetY = 0;
    if (g.shake > 0) {
      offsetX = randInt(-g.shake, g.shake);
      offsetY = randInt(-g.shake, g.shake);
    }

    ctx.save();
    ctx.translate(offsetX, offsetY);

    for (const enemy of g.enemies) enemy.draw();
    for (const bullet of g.bullets) bullet.draw();
    for (const bullet of g.enemyBullets) bullet.draw();
    for (const powerup of g.powerups) powerup.draw();
    if (screen === "playing" || screen === "paused") g.player.draw();
    for (const particle of g.particles) particle.draw();

    ctx.restore();

    if (screen === "playing" || screen === "paused") drawHUD();
  }

  // =====================================================================
  //  main loop
  // =====================================================================
  let lastTime = 0;
  let accumulator = 0;
  let crashed = false;

  function frame(now) {
    requestAnimationFrame(frame);
    if (crashed) return;

    try {
      if (!lastTime) lastTime = now;
      const elapsed = Math.min(now - lastTime, 100);
      lastTime = now;

      updateStars(elapsed / STEP);

      if (screen === "playing" || screen === "gameover") {
        accumulator += elapsed;
        while (accumulator >= STEP) {
          accumulator -= STEP;
          if (screen === "playing") update();
          else updateEffects();
          if (screen !== "playing" && screen !== "gameover") {
            accumulator = 0;
            break;
          }
        }
      } else {
        accumulator = 0;
      }

      render();
    } catch (err) {
      crashed = true;
      console.error("STAR RAIDER stopped:", err);
      $("crash-msg").textContent = err && err.message ? err.message : String(err);
      screen = "error";
      showOverlay("crash");
    }
  }

  // =====================================================================
  //  wiring
  // =====================================================================
  $("login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    doLogin();
  });
  $("register-btn").addEventListener("click", doRegister);
  $("play-btn").addEventListener("click", startGame);
  $("logout-btn").addEventListener("click", logout);
  $("scores-btn").addEventListener("click", showScoreTable);
  $("again-btn").addEventListener("click", startGame);
  $("back-btn").addEventListener("click", backToMenu);
  $("resume-btn").addEventListener("click", togglePause);
  $("quit-btn").addEventListener("click", backToMenu);
  $("reload-btn").addEventListener("click", () => location.reload());

  window.addEventListener("resize", resizeCanvas);

  resizeCanvas();

  // Restore the Firebase session (works on every device).
  if (firebaseOk()) {
    auth.onAuthStateChanged(async (user) => {
      if (user) {
        currentUser = user;

        let profile = null;
        let profileLoaded = false;
        try {
          const doc = await Promise.race([
            db.collection("players").doc(user.uid).get(),
            new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
          ]);
          profileLoaded = true;
          if (doc.exists) profile = doc.data() || {};
        } catch (err) {
          console.warn("Could not load the profile:", err);
        }

        currentName = String((profile && profile.name) || pendingName || "").trim();
        if (!currentName) currentName = safeUsernameFromEmail(user.email);
        if (!currentName) currentName = (user.displayName || "").trim();
        if (!currentName) currentName = "player";

        currentDisplay = String((profile && profile.displayName) || pendingDisplay || "").trim();
        // Accounts created before display names existed show their username.
        if (!currentDisplay) currentDisplay = currentName;

        pendingName = "";
        pendingDisplay = "";
        highlightUid = user.uid;

        // The leaderboard rules read this profile to verify that the row id is
        // really this player's username, so make sure it exists.
        if (profileLoaded && !profile) {
          try {
            await db.collection("players").doc(user.uid).set({
              name: currentName,
              displayName: currentDisplay,
              createdAt: firebase.firestore.FieldValue.serverTimestamp(),
            });
          } catch (err) {
            console.warn("Could not create the profile:", err);
          }
        }

        enterMenu();
      } else {
        currentUser = null;
        currentName = "";
        currentDisplay = "";
        highlightUid = null;
        showLogin();
      }
    });
  } else {
    showLogin();
  }

  // Optional test/debug hook, enabled only with index.html?debug
  if (/[?&]debug\b/.test(location.search)) {
    window.__starRaider = {
      get screen() { return screen; },
      get state() { return g; },
      get user() {
        return currentUser
          ? {
              uid: currentUser.uid,
              email: currentUser.email,
              name: currentName,
              display: currentDisplay,
            }
          : null;
      },
      start: startGame,
      hurt(n) {
        if (g) {
          g.player.lives -= (n || 1);
          g.player.invincible = 0;
        }
      },
      step(count) {
        const n = Math.max(0, Math.floor(count || 0));
        for (let i = 0; i < n && g && screen === "playing"; i++) update();
        render();
        return {
          screen: screen,
          score: g ? g.score : 0,
          level: g ? g.level : 0,
          enemies: g ? g.enemies.length : 0,
          bullets: g ? g.bullets.length : 0,
          enemyBullets: g ? g.enemyBullets.length : 0,
          particles: g ? g.particles.length : 0,
        };
      },
    };
  }

  requestAnimationFrame(frame);
})();
