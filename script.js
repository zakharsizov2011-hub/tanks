"use strict";

(() => {
  const $ = (id) => document.getElementById(id);

  const canvas = $("game");
  const ctx = canvas.getContext("2d");

  const W = canvas.width;
  const H = canvas.height;
  const TILE = 40;

  const TAU = Math.PI * 2;

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const random = (min, max) => min + Math.random() * (max - min);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const angleTo = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);

  const defaults = {
    difficulty: "normal",
    sound: true,
    volume: 45,
    particles: true,
    shake: !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  };

  let saved = {};

  try {
    saved = JSON.parse(localStorage.getItem("neon-armor-settings") || "{}");
  } catch {
    saved = {};
  }

  const settings = { ...defaults, ...saved };

  if (!["easy", "normal", "hard"].includes(settings.difficulty)) {
    settings.difficulty = "normal";
  }

  settings.volume = clamp(Number(settings.volume) || 0, 0, 100);

  let record = 0;

  try {
    record = Math.max(0, Number(localStorage.getItem("neon-armor-record")) || 0);
  } catch {
    record = 0;
  }

  function saveSettings() {
    try {
      localStorage.setItem("neon-armor-settings", JSON.stringify(settings));
    } catch {
      // Игра работает и при недоступном localStorage.
    }

    syncSettings();
  }

  function saveRecord() {
    if (score > record) {
      record = score;

      try {
        localStorage.setItem("neon-armor-record", String(record));
      } catch {
        // Сохранение может быть запрещено настройками браузера.
      }
    }

    $("recordValue").textContent = record.toLocaleString("ru-RU");
  }

  function syncSettings() {
    $("difficulty").value = settings.difficulty;
    $("soundEnabled").checked = Boolean(settings.sound);
    $("volume").value = settings.volume;
    $("particlesEnabled").checked = Boolean(settings.particles);
    $("shakeEnabled").checked = Boolean(settings.shake);

    $("soundButton").classList.toggle("muted", !settings.sound);
    $("soundButton").textContent = settings.sound ? "♪" : "×";
    $("soundButton").setAttribute(
      "aria-label",
      settings.sound ? "Выключить звук" : "Включить звук"
    );
  }

  const difficultyTable = {
    easy: {
      speed: 0.8,
      damage: 0.7,
      count: 0.8,
      fire: 1.25,
      score: 0.8
    },

    normal: {
      speed: 1,
      damage: 1,
      count: 1,
      fire: 1,
      score: 1
    },

    hard: {
      speed: 1.18,
      damage: 1.35,
      count: 1.2,
      fire: 0.8,
      score: 1.3
    }
  };

  function difficulty() {
    return difficultyTable[settings.difficulty];
  }

  // ---------------- Звук ----------------

  let audio = null;

  function unlockAudio() {
    try {
      if (!audio) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;

        if (AudioContext) {
          audio = new AudioContext();
        }
      }

      if (audio?.state === "suspended") {
        audio.resume().catch(() => {});
      }
    } catch {
      audio = null;
    }
  }

  function sound(type) {
    if (!settings.sound || !audio || settings.volume <= 0) {
      return;
    }

    try {
      const presets = {
        shot: [190, 70, 0.075, "square", 0.045],
        enemyShot: [120, 55, 0.07, "triangle", 0.035],
        hit: [95, 35, 0.1, "sawtooth", 0.065],
        explosion: [75, 18, 0.3, "sawtooth", 0.12],
        pickup: [430, 950, 0.18, "sine", 0.1],
        wave: [310, 620, 0.24, "triangle", 0.08],
        click: [650, 450, 0.04, "sine", 0.035]
      };

      const [start, end, duration, waveType, level] =
        presets[type] || presets.click;

      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      const now = audio.currentTime;

      oscillator.type = waveType;
      oscillator.frequency.setValueAtTime(start, now);
      oscillator.frequency.exponentialRampToValueAtTime(end, now + duration);

      gain.gain.setValueAtTime(
        Math.max(0.0001, level * settings.volume / 100),
        now
      );

      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      oscillator.connect(gain);
      gain.connect(audio.destination);

      oscillator.start(now);
      oscillator.stop(now + duration + 0.02);

      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    } catch {
      // Звук необязателен для работы игры.
    }
  }

  // ---------------- Состояние игры ----------------

  const screenIds = {
    menu: "menuScreen",
    paused: "pauseScreen",
    settings: "settingsScreen",
    help: "helpScreen",
    gameover: "gameoverScreen"
  };

  let mode = "menu";
  let settingsReturn = "menu";

  let player;
  let base;
  let walls = [];
  let enemies = [];
  let bullets = [];
  let particles = [];
  let pickups = [];

  let score = 0;
  let wave = 0;
  let lives = 3;
  let kills = 0;

  let pendingEnemies = 0;
  let spawnTimer = 0;
  let nextWaveTimer = -1;
  let noticeTimer = 0;
  let shake = 0;
  let clock = 0;

  const keys = new Set();

  let mouseDown = false;
  let touchFiring = false;
  let mouseActive = false;

  const mouse = { x: W / 2, y: H / 2 };

  function clearInput() {
    keys.clear();
    mouseDown = false;
    touchFiring = false;

    document.querySelectorAll(".pressed").forEach((button) => {
      button.classList.remove("pressed");
    });
  }

  function showScreen(next) {
    mode = next;

    Object.values(screenIds).forEach((id) => {
      $(id).classList.add("hidden");
    });

    if (screenIds[next]) {
      $(screenIds[next]).classList.remove("hidden");
    }

    if (next !== "playing") {
      clearInput();
    }

    $("pauseButton").textContent = next === "playing" ? "Ⅱ" : "▶";
  }

  function notify(text, duration = 2.2) {
    $("notice").textContent = text;
    $("notice").classList.add("visible");
    noticeTimer = duration;
  }

  function addScore(amount) {
    score += Math.round(amount * difficulty().score);
    saveRecord();
  }

  function updateHUD() {
    $("scoreValue").textContent = String(score).padStart(6, "0");
    $("waveValue").textContent = String(Math.max(1, wave)).padStart(2, "0");
    $("livesValue").textContent = lives;

    const hp = Math.max(0, Math.round(player.hp));
    const baseHP = Math.max(0, Math.round(base.hp / base.maxHp * 100));

    $("healthValue").textContent = hp + "%";
    $("healthBar").style.width = hp + "%";

    $("healthBar").style.background =
      hp < 30
        ? "linear-gradient(90deg, #ee586f, #ffad86)"
        : "linear-gradient(90deg, #49b795, #97f6b1)";

    $("baseValue").textContent = baseHP + "%";
    $("baseValue").style.color = baseHP < 30 ? "#ff8595" : "#eef5ff";
  }

  // ---------------- Создание карты ----------------

  function makePlayer() {
    return {
      x: W / 2,
      y: 574,
      r: 18,
      angle: -Math.PI / 2,
      turret: -Math.PI / 2,

      hp: 100,
      maxHp: 100,
      speed: 190,

      cooldown: 0,
      shield: 3,
      rapid: 0,
      flash: 0,

      color: "#97f6b1",
      dark: "#315b4c"
    };
  }

  function createArena() {
    walls = [];
    enemies = [];
    bullets = [];
    particles = [];
    pickups = [];

    player = makePlayer();

    base = {
      x: W / 2,
      y: 660,
      w: 64,
      h: 54,
      hp: 180,
      maxHp: 180,
      flash: 0
    };

    function block(col, row, cols, rows, metal = false) {
      for (let y = row; y < row + rows; y++) {
        for (let x = col; x < col + cols; x++) {
          walls.push({
            x: x * TILE,
            y: y * TILE,
            w: TILE,
            h: TILE,
            metal,
            hp: metal ? Infinity : 2
          });
        }
      }
    }

    // Симметричные укрытия с широкими проходами.
    block(4, 3, 3, 2);
    block(11, 3, 2, 2, true);
    block(15, 3, 2, 2, true);
    block(21, 3, 3, 2);

    block(2, 8, 3, 1, true);
    block(8, 7, 2, 3);
    block(13, 7, 2, 2);
    block(18, 7, 2, 3);
    block(23, 8, 3, 1, true);

    block(4, 12, 3, 2);
    block(11, 11, 2, 2);
    block(15, 11, 2, 2);
    block(21, 12, 3, 2);

    // Боковая защита базы.
    block(11, 15, 1, 2);
    block(16, 15, 1, 2);
  }

  function startGame() {
    unlockAudio();

    score = 0;
    wave = 0;
    lives = 3;
    kills = 0;

    shake = 0;
    pendingEnemies = 0;
    nextWaveTimer = -1;
    mouseActive = false;

    clearInput();
    createArena();
    showScreen("playing");
    beginWave();
    updateHUD();
  }

  function beginWave() {
    wave++;

    pendingEnemies = Math.min(
      24,
      Math.max(3, Math.round((3 + wave * 2) * difficulty().count))
    );

    spawnTimer = 0.6;
    nextWaveTimer = -1;

    if (wave > 1) {
      player.hp = Math.min(100, player.hp + 10);
      addScore(150);
    }

    notify(`ВОЛНА ${wave} · ПРОТИВНИКОВ: ${pendingEnemies}`, 2.7);
    sound("wave");
  }

  function gameOver(reason) {
    if (mode !== "playing") {
      return;
    }

    saveRecord();

    $("resultReason").textContent = reason;
    $("finalScore").textContent = score.toLocaleString("ru-RU");
    $("finalStats").textContent =
      `Волна ${wave} · Уничтожено: ${kills}`;

    $("notice").classList.remove("visible");

    showScreen("gameover");
    updateHUD();
  }

  function goToMenu() {
    saveRecord();
    $("notice").classList.remove("visible");
    showScreen("menu");
  }

  // ---------------- Столкновения ----------------

  function circleRect(x, y, r, rect) {
    const closestX = clamp(x, rect.x, rect.x + rect.w);
    const closestY = clamp(y, rect.y, rect.y + rect.h);

    return (x - closestX) ** 2 + (y - closestY) ** 2 < r ** 2;
  }

  function baseRect() {
    return {
      x: base.x - base.w / 2,
      y: base.y - base.h / 2,
      w: base.w,
      h: base.h
    };
  }

  function canMove(tank, x, y) {
    if (
      x < tank.r + 8 ||
      x > W - tank.r - 8 ||
      y < tank.r + 8 ||
      y > H - tank.r - 8
    ) {
      return false;
    }

    for (const wall of walls) {
      if (circleRect(x, y, tank.r, wall)) {
        return false;
      }
    }

    if (circleRect(x, y, tank.r, baseRect())) {
      return false;
    }

    return true;
  }

  function moveTank(tank, dx, dy) {
    const oldX = tank.x;
    const oldY = tank.y;

    if (canMove(tank, tank.x + dx, tank.y)) {
      tank.x += dx;
    }

    if (canMove(tank, tank.x, tank.y + dy)) {
      tank.y += dy;
    }

    return Math.hypot(tank.x - oldX, tank.y - oldY);
  }

  function turnAngle(current, target, speed) {
    const difference = Math.atan2(
      Math.sin(target - current),
      Math.cos(target - current)
    );

    return current + clamp(difference, -speed, speed);
  }

  // ---------------- Противники ----------------

  function spawnEnemy() {
    const spots = [
      { x: 80, y: 65 },
      { x: 360, y: 65 },
      { x: 560, y: 65 },
      { x: 760, y: 65 },
      { x: 1040, y: 65 },
      { x: 60, y: 255 },
      { x: 1060, y: 255 }
    ];

    const valid = spots.filter((spot) => {
      return distance(spot, player) > 160 &&
        enemies.every((enemy) => distance(spot, enemy) > 75);
    });

    if (!valid.length) {
      return false;
    }

    const spot = valid[Math.floor(Math.random() * valid.length)];
    const roll = Math.random();

    let type = "normal";

    if (wave >= 3 && roll < 0.23) {
      type = "heavy";
    } else if (wave >= 2 && roll < 0.48) {
      type = "scout";
    }

    const data = {
      normal: {
        hp: 68,
        speed: 75,
        color: "#ff9d80",
        dark: "#713e37",
        reward: 100
      },

      heavy: {
        hp: 125,
        speed: 51,
        color: "#c4a3ff",
        dark: "#54406f",
        reward: 220
      },

      scout: {
        hp: 42,
        speed: 112,
        color: "#ffd580",
        dark: "#715c31",
        reward: 130
      }
    }[type];

    enemies.push({
      ...data,
      ...spot,

      maxHp: data.hp,
      type,
      r: type === "heavy" ? 21 : 18,

      angle: Math.PI / 2,
      turret: Math.PI / 2,

      cooldown: random(0.7, 1.9),
      flash: 0,
      detour: 0,
      detourAngle: 0,
      stuck: 0
    });

    burst(spot.x, spot.y, "#ff9d80", 10, 50);
    return true;
  }

  function updateEnemies(dt) {
    for (const enemy of enemies) {
      enemy.cooldown -= dt;
      enemy.flash = Math.max(0, enemy.flash - dt);
      enemy.detour -= dt;

      // Рядом с игроком враг атакует танк, иначе идёт к базе.
      const target = distance(enemy, player) < 310 ? player : base;
      const desired = angleTo(enemy, target);

      enemy.turret = turnAngle(enemy.turret, desired, dt * 3.1);

      const targetDistance = distance(enemy, target);
      const stopDistance = target === base ? 115 : 165;

      let movingAngle = desired;
      let shouldMove = targetDistance > stopDistance;

      if (enemy.detour > 0) {
        movingAngle = enemy.detourAngle;
        shouldMove = true;
      }

      if (shouldMove) {
        enemy.angle = turnAngle(enemy.angle, movingAngle, dt * 4);

        const speed =
          enemy.speed *
          difficulty().speed *
          Math.min(1.4, 1 + wave * 0.018);

        const moved = moveTank(
          enemy,
          Math.cos(enemy.angle) * speed * dt,
          Math.sin(enemy.angle) * speed * dt
        );

        if (moved < speed * dt * 0.2) {
          enemy.stuck += dt;
        } else {
          enemy.stuck = Math.max(0, enemy.stuck - dt);
        }

        if (enemy.stuck > 0.22) {
          enemy.detour = random(0.65, 1.5);
          enemy.detourAngle =
            desired +
            (Math.random() < 0.5 ? -1 : 1) * random(1.0, 2.5);

          enemy.stuck = 0;
        }
      }

      const aimError = Math.abs(
        Math.atan2(
          Math.sin(desired - enemy.turret),
          Math.cos(desired - enemy.turret)
        )
      );

      if (enemy.cooldown <= 0 && aimError < 0.2) {
        fire(enemy, false);

        enemy.cooldown =
          random(1.25, 2.2) *
          difficulty().fire /
          Math.min(1.5, 1 + wave * 0.025);
      }
    }
  }

  // ---------------- Выстрелы и урон ----------------

  function fire(tank, friendly) {
    const a = tank.turret;

    const muzzleX = tank.x + Math.cos(a) * 32;
    const muzzleY = tank.y + Math.sin(a) * 32;

    bullets.push({
      x: muzzleX,
      y: muzzleY,

      vx: Math.cos(a) * (friendly ? 560 : 330),
      vy: Math.sin(a) * (friendly ? 560 : 330),

      friendly,
      life: 2.7,
      damage: friendly ? 34 : (tank.type === "heavy" ? 20 : 13),
      r: friendly ? 4 : 4.5
    });

    burst(muzzleX, muzzleY, friendly ? "#dbffb5" : "#ffbb88", 5, 70);
    sound(friendly ? "shot" : "enemyShot");
  }

  function hurtPlayer(damage) {
    if (player.shield > 0 || mode !== "playing") {
      return;
    }

    player.hp -= damage;
    player.flash = 0.15;

    if (settings.shake) {
      shake = Math.max(shake, 5);
    }

    sound("hit");

    if (player.hp <= 0) {
      burst(player.x, player.y, "#97f6b1", 45, 220);
      sound("explosion");

      lives--;

      if (lives <= 0) {
        player.hp = 0;
        gameOver("ТАНК УНИЧТОЖЕН");
        return;
      }

      player = makePlayer();
      player.shield = 4;

      // Убираем снаряды у точки возрождения.
      bullets = bullets.filter((bullet) => {
        return bullet.friendly || distance(bullet, player) > 180;
      });

      notify(`НОВЫЙ ТАНК · ОСТАЛОСЬ ЖИЗНЕЙ: ${lives}`);
    }
  }

  function destroyEnemy(enemy) {
    const index = enemies.indexOf(enemy);

    if (index === -1) {
      return;
    }

    enemies.splice(index, 1);
    kills++;

    addScore(enemy.reward);
    burst(enemy.x, enemy.y, enemy.color, 32, 180);
    sound("explosion");

    if (settings.shake) {
      shake = Math.max(shake, enemy.type === "heavy" ? 7 : 4);
    }

    if (Math.random() < 0.24) {
      const types = ["repair", "shield", "rapid"];

      pickups.push({
        x: enemy.x,
        y: enemy.y,
        type: types[Math.floor(Math.random() * types.length)],
        life: 14,
        phase: random(0, TAU)
      });
    }
  }

  function updateBullets(dt) {
    // Обратный цикл позволяет безопасно удалять снаряды.
    for (let i = bullets.length - 1; i >= 0; i--) {
      if (mode !== "playing") {
        break;
      }

      const bullet = bullets[i];

      if (!bullet) {
        continue;
      }

      const oldX = bullet.x;
      const oldY = bullet.y;

      bullet.x += bullet.vx * dt;
      bullet.y += bullet.vy * dt;
      bullet.life -= dt;

      let consumed =
        bullet.life <= 0 ||
        bullet.x < -10 ||
        bullet.x > W + 10 ||
        bullet.y < -10 ||
        bullet.y > H + 10;

      // Дополнительные точки проверки не дают пролетать сквозь стены.
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(bullet.x - oldX, bullet.y - oldY) / 6)
      );

      for (let step = 1; step <= steps && !consumed; step++) {
        const x = oldX + (bullet.x - oldX) * step / steps;
        const y = oldY + (bullet.y - oldY) * step / steps;

        for (let j = walls.length - 1; j >= 0; j--) {
          const wall = walls[j];

          if (!circleRect(x, y, bullet.r, wall)) {
            continue;
          }

          consumed = true;

          burst(
            x,
            y,
            wall.metal ? "#a7c7db" : "#c18b6a",
            7,
            95
          );

          if (!wall.metal) {
            wall.hp--;

            if (wall.hp <= 0) {
              walls.splice(j, 1);
              burst(x, y, "#c18b6a", 12, 120);

              if (bullet.friendly) {
                addScore(5);
              }
            }
          }

          break;
        }

        if (consumed) {
          break;
        }

        if (bullet.friendly) {
          for (const enemy of enemies) {
            if (Math.hypot(x - enemy.x, y - enemy.y) < enemy.r + bullet.r) {
              consumed = true;
              enemy.hp -= bullet.damage;
              enemy.flash = 0.12;

              burst(x, y, "#ffd580", 7, 95);

              if (enemy.hp <= 0) {
                destroyEnemy(enemy);
              } else {
                sound("hit");
              }

              break;
            }
          }
        } else {
          if (Math.hypot(x - player.x, y - player.y) < player.r + bullet.r) {
            consumed = true;
            burst(x, y, "#97f6b1", 8, 100);
            hurtPlayer(bullet.damage * difficulty().damage);
          } else if (circleRect(x, y, bullet.r, baseRect())) {
            consumed = true;

            base.hp -= bullet.damage * difficulty().damage;
            base.flash = 0.18;

            burst(x, y, "#67e8f9", 12, 130);
            sound("hit");

            if (settings.shake) {
              shake = Math.max(shake, 5);
            }

            if (base.hp <= 0) {
              base.hp = 0;

              burst(base.x, base.y, "#67e8f9", 65, 260);
              sound("explosion");
              gameOver("БАЗА УНИЧТОЖЕНА");
            }
          }
        }
      }

      if (consumed) {
        // Список мог измениться после возрождения игрока.
        const index = bullets.indexOf(bullet);

        if (index !== -1) {
          bullets.splice(index, 1);
        }
      }
    }
  }

  // ---------------- Частицы и бонусы ----------------

  function burst(x, y, color, count, speed) {
    if (!settings.particles) {
      return;
    }

    for (let i = 0; i < count; i++) {
      const angle = random(0, TAU);
      const velocity = random(speed * 0.15, speed);
      const life = random(0.18, 0.65);

      particles.push({
        x,
        y,
        vx: Math.cos(angle) * velocity,
        vy: Math.sin(angle) * velocity,
        life,
        maxLife: life,
        size: random(1.5, 4.5),
        color
      });
    }

    if (particles.length > 600) {
      particles.splice(0, particles.length - 600);
    }
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const particle = particles[i];

      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;

      particle.vx *= Math.exp(-3 * dt);
      particle.vy *= Math.exp(-3 * dt);
      particle.life -= dt;

      if (particle.life <= 0) {
        particles.splice(i, 1);
      }
    }
  }

  function updatePickups(dt) {
    for (let i = pickups.length - 1; i >= 0; i--) {
      const pickup = pickups[i];
      pickup.life -= dt;

      if (pickup.life <= 0) {
        pickups.splice(i, 1);
        continue;
      }

      if (distance(pickup, player) < 36) {
        if (pickup.type === "repair") {
          player.hp = Math.min(100, player.hp + 40);
          base.hp = Math.min(base.maxHp, base.hp + 12);
          notify("РЕМОНТ · БРОНЯ +40", 1.5);
        }

        if (pickup.type === "shield") {
          player.shield = Math.max(player.shield, 8);
          notify("ЭНЕРГОЩИТ · 8 СЕКУНД", 1.5);
        }

        if (pickup.type === "rapid") {
          player.rapid = Math.max(player.rapid, 10);
          notify("СКОРОСТРЕЛЬНОСТЬ · 10 СЕКУНД", 1.5);
        }

        addScore(50);
        sound("pickup");
        burst(pickup.x, pickup.y, "#97f6b1", 20, 120);

        pickups.splice(i, 1);
      }
    }
  }

  // ---------------- Игровой цикл ----------------

  function update(dt) {
    clock += dt;

    if (mode !== "playing") {
      return;
    }

    player.cooldown -= dt;
    player.shield = Math.max(0, player.shield - dt);
    player.rapid = Math.max(0, player.rapid - dt);
    player.flash = Math.max(0, player.flash - dt);

    base.flash = Math.max(0, base.flash - dt);
    shake = Math.max(0, shake - dt * 18);

    if (noticeTimer > 0) {
      noticeTimer -= dt;

      if (noticeTimer <= 0) {
        $("notice").classList.remove("visible");
      }
    }

    let dx = 0;
    let dy = 0;

    if (keys.has("KeyW") || keys.has("ArrowUp")) dy--;
    if (keys.has("KeyS") || keys.has("ArrowDown")) dy++;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) dx--;
    if (keys.has("KeyD") || keys.has("ArrowRight")) dx++;

    if (dx || dy) {
      const length = Math.hypot(dx, dy);

      dx /= length;
      dy /= length;

      const desiredAngle = Math.atan2(dy, dx);

      player.angle = turnAngle(player.angle, desiredAngle, dt * 13);

      moveTank(
        player,
        dx * player.speed * dt,
        dy * player.speed * dt
      );
    }

    if (mouseActive) {
      player.turret = angleTo(player, mouse);
    } else {
      // Автоприцел для телефона и управления без мыши.
      let nearest = null;
      let nearestDistance = Infinity;

      for (const enemy of enemies) {
        const d = distance(player, enemy);

        if (d < nearestDistance) {
          nearest = enemy;
          nearestDistance = d;
        }
      }

      const aim = nearest
        ? angleTo(player, nearest)
        : player.angle;

      player.turret = turnAngle(player.turret, aim, dt * 9);
    }

    if (
      (mouseDown || touchFiring || keys.has("Space")) &&
      player.cooldown <= 0
    ) {
      fire(player, true);
      player.cooldown = player.rapid > 0 ? 0.105 : 0.27;
    }

    spawnTimer -= dt;

    const maxActive = Math.min(10, 3 + Math.ceil(wave / 2));

    if (
      pendingEnemies > 0 &&
      spawnTimer <= 0 &&
      enemies.length < maxActive
    ) {
      if (spawnEnemy()) {
        pendingEnemies--;
        spawnTimer = Math.max(0.65, 1.8 - wave * 0.055);
      } else {
        spawnTimer = 0.4;
      }
    }

    updateEnemies(dt);
    updateBullets(dt);

    if (mode !== "playing") {
      updateHUD();
      return;
    }

    updatePickups(dt);
    updateParticles(dt);

    if (pendingEnemies === 0 && enemies.length === 0) {
      if (nextWaveTimer < 0) {
        nextWaveTimer = 3.2;

        notify("СЕКТОР ЧИСТ · БРОНЯ +10", 2.5);
        sound("pickup");
      } else {
        nextWaveTimer -= dt;

        if (nextWaveTimer <= 0) {
          beginWave();
        }
      }
    }

    updateHUD();
  }

  // ---------------- Отрисовка ----------------

  function roundedRect(x, y, w, h, radius, fill, stroke) {
    const r = Math.min(radius, w / 2, h / 2);

    ctx.beginPath();
    ctx.moveTo(x + r, y);

    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);

    ctx.closePath();

    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }

    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  }

  function drawFloor() {
    ctx.fillStyle = "#101b25";
    ctx.fillRect(0, 0, W, H);

    const gradient = ctx.createRadialGradient(
      W / 2, H / 2, 60,
      W / 2, H / 2, 700
    );

    gradient.addColorStop(0, "#1c2d354d");
    gradient.addColorStop(1, "#050c1333");

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "#82b0c208";
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let x = 0; x <= W; x += TILE) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }

    for (let y = 0; y <= H; y += TILE) {
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }

    ctx.stroke();

    // Детерминированные отметки на земле, без мерцания.
    for (let i = 0; i < 100; i++) {
      const x = (i * 137 + 73) % W;
      const y = (i * 191 + 41) % H;

      ctx.fillStyle = i % 3 ? "#72939b10" : "#00000019";
      ctx.fillRect(x, y, 2 + i % 4, 2);
    }

    ctx.strokeStyle = "#76a3b52b";
    ctx.lineWidth = 2;
    ctx.strokeRect(8, 8, W - 16, H - 16);

    ctx.fillStyle = "#8cb1c22b";
    ctx.font = "bold 10px monospace";

    ctx.fillText("SECTOR 07 / NEON ARMOR", 27, H - 22);
    ctx.textAlign = "right";
    ctx.fillText("DEFEND THE CORE", W - 27, H - 22);
    ctx.textAlign = "left";
  }

  function drawWalls() {
    for (const wall of walls) {
      const { x, y, w, h } = wall;

      ctx.fillStyle = "#0004";
      ctx.fillRect(x + 3, y + 5, w - 2, h - 2);

      if (wall.metal) {
        roundedRect(
          x + 1, y + 1, w - 2, h - 2,
          4, "#3a4a58", "#617381"
        );

        ctx.fillStyle = "#78909d25";
        ctx.fillRect(x + 5, y + 5, w - 10, 5);

        ctx.strokeStyle = "#172630";
        ctx.beginPath();
        ctx.moveTo(x + 8, y + 8);
        ctx.lineTo(x + w - 8, y + h - 8);
        ctx.moveTo(x + w - 8, y + 8);
        ctx.lineTo(x + 8, y + h - 8);
        ctx.stroke();

        ctx.fillStyle = "#9bb2bc";

        for (const ox of [7, 33]) {
          for (const oy of [7, 33]) {
            ctx.fillRect(x + ox - 1, y + oy - 1, 2, 2);
          }
        }
      } else {
        ctx.fillStyle = wall.hp === 1 ? "#604b41" : "#785c49";
        ctx.fillRect(x + 1, y + 1, w - 2, h - 2);

        ctx.fillStyle = "#b88d6726";
        ctx.fillRect(x + 2, y + 2, w - 4, 4);

        ctx.strokeStyle = "#302d2b";
        ctx.lineWidth = 2;

        ctx.beginPath();
        ctx.moveTo(x, y + 20);
        ctx.lineTo(x + w, y + 20);
        ctx.moveTo(x + 20, y);
        ctx.lineTo(x + 20, y + 20);
        ctx.moveTo(x + 10, y + 20);
        ctx.lineTo(x + 10, y + h);
        ctx.moveTo(x + 30, y + 20);
        ctx.lineTo(x + 30, y + h);
        ctx.stroke();

        if (wall.hp === 1) {
          ctx.strokeStyle = "#211e1b";
          ctx.lineWidth = 2;

          ctx.beginPath();
          ctx.moveTo(x + 26, y + 3);
          ctx.lineTo(x + 18, y + 14);
          ctx.lineTo(x + 24, y + 23);
          ctx.lineTo(x + 12, y + 37);
          ctx.stroke();
        }
      }
    }
  }

  function drawBase() {
    const pulse = 0.55 + Math.sin(clock * 3) * 0.15;

    ctx.save();
    ctx.translate(base.x, base.y);

    ctx.shadowBlur = 25;
    ctx.shadowColor = base.hp > 0 ? "#67e8f94d" : "transparent";

    roundedRect(
      -36, -31, 72, 62, 10,
      "#162a37",
      base.flash > 0 ? "#ffffff" : "#5baabc"
    );

    ctx.shadowBlur = 0;

    roundedRect(-27, -22, 54, 44, 6, "#10202d", "#376576");

    ctx.fillStyle =
      base.hp <= 0 ? "#36444d" :
      base.flash > 0 ? "#ffffff" : `rgba(103,232,249,${pulse})`;

    ctx.beginPath();
    ctx.moveTo(0, -17);
    ctx.lineTo(16, -7);
    ctx.lineTo(12, 12);
    ctx.lineTo(0, 19);
    ctx.lineTo(-12, 12);
    ctx.lineTo(-16, -7);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#102631";
    ctx.fillRect(-3, -7, 6, 15);
    ctx.fillRect(-8, -2, 16, 5);

    ctx.restore();

    ctx.fillStyle = "#163844";
    ctx.fillRect(base.x - 32, base.y + 36, 64, 4);

    ctx.fillStyle = base.hp < 50 ? "#ff8595" : "#67e8f9";
    ctx.fillRect(
      base.x - 32,
      base.y + 36,
      64 * Math.max(0, base.hp / base.maxHp),
      4
    );
  }

  function drawTank(tank, isPlayer = false) {
    ctx.save();
    ctx.translate(tank.x, tank.y);

    const scale = tank.type === "heavy" ? 1.13 : 1;
    ctx.scale(scale, scale);

    // Тень.
    ctx.fillStyle = "#0005";
    ctx.beginPath();
    ctx.ellipse(3, 5, 25, 20, 0, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.rotate(tank.angle);

    // Гусеницы.
    for (const y of [-19, 11]) {
      roundedRect(-23, y, 46, 9, 3, "#11191e", "#4c6269");

      ctx.strokeStyle = "#78908d55";
      ctx.lineWidth = 2;

      for (let x = -18; x <= 18; x += 7) {
        ctx.beginPath();
        ctx.moveTo(x, y + 1);
        ctx.lineTo(x, y + 8);
        ctx.stroke();
      }
    }

    roundedRect(
      -21, -13, 42, 26, 6,
      tank.flash > 0 ? "#eefaff" : tank.dark,
      tank.color
    );

    ctx.fillStyle = tank.color + "55";
    ctx.fillRect(-17, -10, 8, 20);

    ctx.fillStyle = "#e7ffe04d";
    ctx.fillRect(14, -8, 4, 5);
    ctx.fillRect(14, 3, 4, 5);

    ctx.restore();

    // Башня поворачивается независимо от корпуса.
    ctx.save();
    ctx.rotate(tank.turret);

    roundedRect(
      2, -4, 31, 8, 2,
      tank.flash > 0 ? "#ffffff" : tank.color,
      "#172622"
    );

    ctx.fillStyle = "#17282a";
    ctx.fillRect(29, -5, 6, 10);

    roundedRect(
      -11, -10, 24, 20, 6,
      tank.flash > 0 ? "#ffffff" : tank.dark,
      tank.color
    );

    ctx.fillStyle = tank.color;
    ctx.beginPath();
    ctx.arc(-2, 0, 4, 0, TAU);
    ctx.fill();

    ctx.restore();

    if (isPlayer && tank.shield > 0) {
      ctx.strokeStyle = `rgba(103,232,249,${0.5 + Math.sin(clock * 10) * 0.2})`;
      ctx.lineWidth = 2;
      ctx.shadowColor = "#67e8f9";
      ctx.shadowBlur = 15;

      ctx.beginPath();
      ctx.arc(0, 0, 31, 0, TAU);
      ctx.stroke();

      ctx.shadowBlur = 0;
    }

    ctx.restore();

    if (!isPlayer && tank.hp < tank.maxHp) {
      ctx.fillStyle = "#101820";
      ctx.fillRect(tank.x - 20, tank.y - 33, 40, 4);

      ctx.fillStyle = tank.color;
      ctx.fillRect(
        tank.x - 20,
        tank.y - 33,
        40 * Math.max(0, tank.hp / tank.maxHp),
        4
      );
    }

    if (isPlayer && tank.rapid > 0) {
      ctx.fillStyle = "#ffd580";
      ctx.font = "bold 11px monospace";
      ctx.textAlign = "center";
      ctx.fillText(`F ${Math.ceil(tank.rapid)}`, tank.x, tank.y - 39);
      ctx.textAlign = "left";
    }
  }

  function drawPickups() {
    const styles = {
      repair: ["#97f6b1", "+"],
      shield: ["#67e8f9", "S"],
      rapid: ["#ffd580", "F"]
    };

    for (const pickup of pickups) {
      if (pickup.life < 3 && Math.sin(clock * 15) < 0) {
        continue;
      }

      const [color, symbol] = styles[pickup.type];
      const offset = Math.sin(clock * 4 + pickup.phase) * 3;

      ctx.save();
      ctx.translate(pickup.x, pickup.y + offset);

      ctx.shadowColor = color;
      ctx.shadowBlur = 14;

      roundedRect(-14, -14, 28, 28, 7, "#14242b", color);

      ctx.shadowBlur = 0;
      ctx.fillStyle = color;
      ctx.font = "bold 19px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(symbol, 0, 1);

      ctx.restore();
    }
  }

  function drawBullets() {
    ctx.lineCap = "round";

    for (const bullet of bullets) {
      const color = bullet.friendly ? "#d4ff9c" : "#ffb096";

      ctx.strokeStyle = bullet.friendly ? "#d4ff9c55" : "#ffb09655";
      ctx.lineWidth = 3;

      ctx.beginPath();
      ctx.moveTo(
        bullet.x - bullet.vx * 0.025,
        bullet.y - bullet.vy * 0.025
      );
      ctx.lineTo(bullet.x, bullet.y);
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;

      ctx.beginPath();
      ctx.arc(bullet.x, bullet.y, bullet.r, 0, TAU);
      ctx.fill();
    }

    ctx.shadowBlur = 0;
    ctx.lineCap = "butt";
  }

  function drawParticles() {
    for (const particle of particles) {
      ctx.globalAlpha = Math.max(0, particle.life / particle.maxLife);
      ctx.fillStyle = particle.color;

      ctx.fillRect(
        particle.x - particle.size / 2,
        particle.y - particle.size / 2,
        particle.size,
        particle.size
      );
    }

    ctx.globalAlpha = 1;
  }

  function drawCrosshair() {
    if (!mouseActive || mode !== "playing") {
      return;
    }

    ctx.strokeStyle = "#c4ffe28c";
    ctx.lineWidth = 1.5;

    ctx.beginPath();
    ctx.arc(mouse.x, mouse.y, 10, 0, TAU);

    ctx.moveTo(mouse.x - 16, mouse.y);
    ctx.lineTo(mouse.x - 6, mouse.y);

    ctx.moveTo(mouse.x + 6, mouse.y);
    ctx.lineTo(mouse.x + 16, mouse.y);

    ctx.moveTo(mouse.x, mouse.y - 16);
    ctx.lineTo(mouse.x, mouse.y - 6);

    ctx.moveTo(mouse.x, mouse.y + 6);
    ctx.lineTo(mouse.x, mouse.y + 16);

    ctx.stroke();
  }

  function render() {
    ctx.save();

    if (settings.shake && shake > 0 && mode === "playing") {
      ctx.translate(random(-shake, shake), random(-shake, shake));
    }

    drawFloor();
    drawBase();
    drawWalls();
    drawPickups();

    for (const enemy of enemies) {
      drawTank(enemy);
    }

    if (player.hp > 0) {
      drawTank(player, true);
    }

    drawBullets();
    drawParticles();
    drawCrosshair();

    ctx.restore();
  }

  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min((now - lastTime) / 1000, 1 / 30);
    lastTime = now;

    update(dt);
    render();

    requestAnimationFrame(frame);
  }

  // ---------------- Клавиатура и мышь ----------------

  function togglePause() {
    if (mode === "playing") {
      showScreen("paused");
    } else if (mode === "paused") {
      showScreen("playing");
    }
  }

  const gameKeys = new Set([
    "KeyW", "KeyA", "KeyS", "KeyD",
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "Space"
  ]);

  window.addEventListener("keydown", (event) => {
    const tag = document.activeElement?.tagName;

    if (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(tag)) {
      if (event.code !== "Escape") {
        return;
      }
    }

    if (event.code === "Escape") {
      event.preventDefault();

      if (mode === "settings") {
        showScreen(settingsReturn);
      } else if (mode === "help") {
        showScreen("menu");
      } else {
        togglePause();
      }

      return;
    }

    if (event.code === "KeyP" && !event.repeat) {
      event.preventDefault();
      togglePause();
      return;
    }

    if (gameKeys.has(event.code) && mode === "playing") {
      event.preventDefault();
      keys.add(event.code);
    }
  });

  window.addEventListener("keyup", (event) => {
    keys.delete(event.code);
  });

  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse") {
      return;
    }

    const rect = canvas.getBoundingClientRect();

    mouse.x = (event.clientX - rect.left) / rect.width * W;
    mouse.y = (event.clientY - rect.top) / rect.height * H;

    mouseActive = true;
  });

  canvas.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0) {
      return;
    }

    if (mode === "playing") {
      unlockAudio();
      mouseDown = true;
      mouseActive = true;
      event.preventDefault();
    }
  });

  canvas.addEventListener("pointerleave", () => {
    mouseActive = false;
  });

  window.addEventListener("pointerup", (event) => {
    if (event.pointerType === "mouse") {
      mouseDown = false;
    }
  });

  window.addEventListener("pointercancel", () => {
    clearInput();
  });

  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });

  window.addEventListener("blur", () => {
    clearInput();

    if (mode === "playing") {
      showScreen("paused");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && mode === "playing") {
      showScreen("paused");
    }
  });

  // ---------------- Сенсорное управление ----------------

  document.querySelectorAll("[data-key]").forEach((button) => {
    const key = button.dataset.key;

    button.addEventListener("pointerdown", (event) => {
      event.preventDefault();

      if (mode !== "playing") {
        return;
      }

      button.setPointerCapture(event.pointerId);

      mouseActive = false;
      keys.add(key);
      button.classList.add("pressed");
    });

    function release(event) {
      event.preventDefault();
      keys.delete(key);
      button.classList.remove("pressed");
    }

    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("lostpointercapture", release);
  });

  $("touchFire").addEventListener("pointerdown", (event) => {
    event.preventDefault();

    if (mode !== "playing") {
      return;
    }

    unlockAudio();
    mouseActive = false;
    touchFiring = true;

    $("touchFire").setPointerCapture(event.pointerId);
    $("touchFire").classList.add("pressed");
  });

  function releaseFire(event) {
    event.preventDefault();
    touchFiring = false;
    $("touchFire").classList.remove("pressed");
  }

  $("touchFire").addEventListener("pointerup", releaseFire);
  $("touchFire").addEventListener("pointercancel", releaseFire);
  $("touchFire").addEventListener("lostpointercapture", releaseFire);

  // ---------------- Кнопки интерфейса ----------------

  function onClick(id, callback) {
    $(id).addEventListener("click", () => {
      unlockAudio();
      sound("click");

      // Убираем фокус с кнопки, чтобы пробел сразу стрелял.
      $(id).blur();
      callback();
    });
  }

  function openSettings(from) {
    settingsReturn = from;
    syncSettings();
    showScreen("settings");
  }

  onClick("startButton", startGame);
  onClick("restartButton", startGame);

  onClick("settingsButton", () => openSettings("menu"));
  onClick("pauseSettingsButton", () => openSettings("paused"));

  onClick("closeSettingsButton", () => {
    saveSettings();
    showScreen(settingsReturn);
  });

  onClick("helpButton", () => showScreen("help"));
  onClick("closeHelpButton", () => showScreen("menu"));

  onClick("resumeButton", () => showScreen("playing"));
  onClick("pauseButton", togglePause);

  onClick("exitButton", goToMenu);
  onClick("resultMenuButton", goToMenu);

  onClick("soundButton", () => {
    settings.sound = !settings.sound;
    saveSettings();
  });

  $("difficulty").addEventListener("change", (event) => {
    settings.difficulty = event.target.value;
    saveSettings();
  });

  $("soundEnabled").addEventListener("change", (event) => {
    settings.sound = event.target.checked;
    unlockAudio();
    saveSettings();
    sound("pickup");
  });

  $("volume").addEventListener("input", (event) => {
    settings.volume = Number(event.target.value);
    saveSettings();
  });

  $("volume").addEventListener("change", () => {
    unlockAudio();
    sound("pickup");
  });

  $("particlesEnabled").addEventListener("change", (event) => {
    settings.particles = event.target.checked;

    if (!settings.particles) {
      particles = [];
    }

    saveSettings();
  });

  $("shakeEnabled").addEventListener("change", (event) => {
    settings.shake = event.target.checked;
    saveSettings();
  });

  // ---------------- Запуск ----------------

  createArena();
  syncSettings();
  saveRecord();
  updateHUD();
  showScreen("menu");

  requestAnimationFrame(frame);
})();
