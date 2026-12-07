const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  getAggregateVotesInPollMessage
} = require("@whiskeysockets/baileys");

const pino = require("pino");
const fs = require("fs");
const path = require("path");

const PHONE_NUMBER = process.env.PHONE_NUMBER;
const AUTH_FOLDER = process.env.AUTH_FOLDER || "./auth";

if (!fs.existsSync(AUTH_FOLDER)) {
  fs.mkdirSync(AUTH_FOLDER, { recursive: true });
}

let sock;
const games = new Map();
const pendingSelections = new Map();
const testSelections = new Map();

function cleanJid(jid) {
  if (!jid) return null;
  const [user, server] = jid.split("@");
  if (!user || !server) return null;
  return `${user.split(":")[0]}@${server}`;
}

function getRealJid(msg) {
  const candidates = [
    msg.key.participantAlt,
    msg.key.participantPn,
    msg.key.remoteJidAlt,
    msg.key.participant,
    msg.key.remoteJid
  ];
  const realJid = candidates.find(jid => jid && jid.endsWith("@s.whatsapp.net"));
  return cleanJid(realJid);
}

function number(jid) {
  return jid.split("@")[0];
}

function mention(jid) {
  return "@" + number(jid);
}

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function alivePlayers(game) {
  return game.players.filter(p => p.alive);
}

function isWolf(player) {
  return ["wolf_killer", "wolf_silencer", "wolf_drunk", "wolf_normal"].includes(player.role);
}

function roleName(role) {
  return {
    wolf_killer: "🐺 الذيب القاتل",
    wolf_silencer: "🤐 الذيب المسكّت",
    wolf_drunk: "🍺 الذيب السكران",
    wolf_normal: "🐺 ذيب عادي",
    seer: "🔮 عرّافة",
    guard: "🛡️ حارس",
    witch: "🧪 ساحرة",
    hunter: "🏹 صياد",
    cupid: "💘 كيوبيد",
    mayor: "👑 العمدة",
    elder: "👴 الشيخ",
    knight: "⚔️ الفارس",
    villager: "👨‍🌾 قروي"
  }[role];
}

function roleImage(role) {
  if (role === "wolf_normal") return "wolf_normal_1.jpg";
  return `${role}.jpg`;
}

const roleDescriptions = {
  wolf_killer: "🐺 *الذيب القاتل*\n\nأنت مع فريق الذياب. كل ليلة غادي تختار لاعب باش تقتلو.",
  wolf_silencer: "🤐 *الذيب المسكّت*\n\nأنت مع فريق الذياب. كل ليلة غادي تختار لاعب باش تسكّتو، وما يقدرش يصوّت فالنهار اللي بعدو.",
  wolf_drunk: "🍺 *الذيب السكران*\n\nأنت مع فريق الذياب، ولكنك سكران دابا. إلا مات الذيب القاتل ولا الذيب المسكّت، غادي تفيق وتاخد بلاصتو.",
  wolf_normal: "🐺 *ذيب عادي*\n\nأنت مع فريق الذياب. ما عندك حتى قدرة خاصة فالليل، ولكن غادي تعاون الذياب فگروب الذياب وفالهضرة مع القرية.",
  seer: "🔮 *العرافة*\n\nكل ليلة تقدر تعرف الدور الحقيقي ديال لاعب واحد.",
  guard: "🛡️ *الحارس*\n\nكل ليلة غادي تختار لاعب باش تحميه من هجوم الذياب. تقدر تحمي حتى راسك، ولكن ما تقدرش تحمي نفس اللاعب جوج ليالي متابعين.",
  witch: "🧪 *الساحرة*\n\nعندك جرعة حياة وجرعة موت، وكل وحدة تقدر تستعملها غير مرة وحدة فاللعبة كاملة.",
  hunter: "🏹 *الصياد*\n\nإلا متّي ولا خرجوك بالتصويت، تقدر تضرب لاعب واحد وتقتّلو معاك.",
  cupid: "💘 *كيوبيد*\n\nفأول ليلة غادي تختار جوج لاعبين باش يوليو عشاق. إلا مات واحد فيهم، الآخر حتى هو غادي يموت معاه.",
  mayor: "👑 *العمدة*\n\nالتصويت ديالك كيتحسب بجوج أصوات بلاصة صوت واحد.",
  elder: "👴 *الشيخ*\n\nعندك جوج أرواح ضد هجوم الذياب، ولكن إلا خرجوك بالتصويت غادي تموت مباشرة.",
  knight: "⚔️ *الفارس*\n\nإلا قتلوك الذياب فالليل، الذيب القاتل غادي يموت معاك.",
  villager: "👨‍🌾 *قروي*\n\nما عندك حتى قدرة خاصة. حاول تعرف الذياب وتصوّت عليهم قبل ما يقضيو على القرية."
};

function buildRoles(playerCount) {
  let wolfCount = 3;
  if (playerCount >= 15) wolfCount = 4;
  if (playerCount >= 18) wolfCount = 5;

  const roles = ["wolf_killer", "wolf_silencer", "wolf_drunk"];
  while (roles.length < wolfCount) roles.push("wolf_normal");

  roles.push("seer", "guard", "witch", "hunter", "cupid", "mayor", "elder", "knight");
  while (roles.length < playerCount) roles.push("villager");

  return shuffle(roles);
}

function playerList(game, onlyAlive = false) {
  const list = onlyAlive ? alivePlayers(game) : game.players;
  return list.map((p, i) => `${i + 1}. ${mention(p.jid)}${p.alive ? "" : " 💀"}`).join("\n");
}

async function send(jid, text, mentions = []) {
  await sock.sendMessage(jid, { text, mentions });
}

async function sendImage(jid, fileName, caption = "", mentions = []) {
  const aliases = {
    "night.jpg": "village_night.jpg.jpg",
    "day.jpg": "village_morning.jpg.jpg",
    "vote.jpg": "voting.jpg.jpg",
    "death.jpg": "bedroom_night.jpg.jpg",
    "wolves_win.jpg": "werewolves_wwin.jpg.jpg",
    "cupid.jpg": "cupid.jbg.jpg"
  };

  let realFileName = aliases[fileName] || fileName;
  let filePath = path.join(__dirname, "assets", realFileName);

  if (!fs.existsSync(filePath) && realFileName.endsWith(".jpg")) {
    realFileName = `${realFileName}.jpg`;
    filePath = path.join(__dirname, "assets", realFileName);
  }

  if (!fs.existsSync(filePath)) {
    console.log("Image not found:", realFileName);
    return send(jid, caption, mentions);
  }

  await sock.sendMessage(jid, {
    image: fs.readFileSync(filePath),
    caption,
    mentions
  });
}

function playerChoices(game, excludeJid = null) {
  return alivePlayers(game)
    .filter(player => player.jid !== excludeJid)
    .map(player => ({
      id: player.jid,
      title: player.name || number(player.jid),
      description: number(player.jid)
    }));
}

function clearPendingForPlayer(game, playerJid) {
  for (const [messageId, selection] of pendingSelections.entries()) {
    if (selection.gameGroupJid === game.groupJid && selection.playerJid === playerJid) {
      pendingSelections.delete(messageId);
    }
  }
}

function clearPendingForGame(game) {
  for (const [messageId, selection] of pendingSelections.entries()) {
    if (selection.gameGroupJid === game.groupJid) {
      pendingSelections.delete(messageId);
    }
  }
}

async function sendChoice(player, game, action, title, description, choices, page = 0) {
  clearPendingForPlayer(game, player.jid);

  const pageSize = 9;
  const start = page * pageSize;
  const pageChoices = choices.slice(start, start + pageSize);
  const hasNextPage = start + pageSize < choices.length;

  const rows = pageChoices.map(choice => ({
    title: choice.title,
    description: choice.description || "",
    rowId: choice.id
  }));

  if (hasNextPage) {
    rows.push({
      title: "➡️ شوف اللاعبين الآخرين",
      description: "باقي الاختيارات",
      rowId: "__next_page__"
    });
  }

  const sent = await sock.sendMessage(player.jid, {
    listMessage: {
      title,
      description,
      buttonText: "اختار",
      listType: 1,
      sections: [{ title: "الاختيارات", rows }]
    }
  });

  pendingSelections.set(sent.key.id, {
    gameGroupJid: game.groupJid,
    playerJid: player.jid,
    action,
    title,
    description,
    choices,
    page,
    nightNumber: game.nightNumber
  });
}

async function getMissingWolves(game) {
  if (!game.wolfGroupJid) return game.players.filter(p => isWolf(p));

  const meta = await sock.groupMetadata(game.wolfGroupJid);
  const participantJids = meta.participants
    .flatMap(p => [cleanJid(p.phoneNumber), cleanJid(p.id)])
    .filter(Boolean);

  return game.players.filter(
    p => isWolf(p) && !participantJids.includes(p.jid) && !participantJids.includes(p.lidJid)
  );
}

async function setWolfGroupPhoto(groupJid) {
  try {
    const wolfPhoto = path.join(__dirname, "assets", "wolf_normal_1.jpg.jpg");
    if (fs.existsSync(wolfPhoto)) {
      await sock.updateProfilePicture(groupJid, fs.readFileSync(wolfPhoto));
    }
  } catch (error) {
    console.log("Wolf group photo error:", error.message);
  }
}

async function ensureWolfGroup(game) {
  const wolves = game.players.filter(p => isWolf(p));

  if (!game.wolfGroupJid) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const group = await sock.groupCreate("🐺 شات الذياب", wolves.map(p => p.jid));
        game.wolfGroupJid = group.id;
        await setWolfGroupPhoto(group.id);
        break;
      } catch (error) {
        console.log(`Wolf group create attempt ${attempt} error:`, error.message);
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  }

  if (!game.wolfGroupJid) {
    game.phase = "waiting_wolves";
    await send(
      game.groupJid,
      "❌ ما قدرتش نصاوب گروب الذياب.\nاللعبة ما غاديش تبدا حتى يتصاوب.\n\nمول الطابلة يعاود يجرب بـ:\n.wolf retrywolves"
    );
    return false;
  }

  let missingWolves = [];
  try {
    missingWolves = await getMissingWolves(game);
  } catch (error) {
    console.log("Wolf group metadata error:", error.message);
  }

  if (missingWolves.length > 0) {
    try {
      await sock.groupParticipantsUpdate(
        game.wolfGroupJid,
        missingWolves.map(p => p.jid),
        "add"
      );
      await new Promise(resolve => setTimeout(resolve, 2000));
      missingWolves = await getMissingWolves(game);
    } catch (error) {
      console.log("Add missing wolves error:", error.message);
    }
  }

  if (missingWolves.length > 0) {
    game.phase = "waiting_wolves";

    try {
      const inviteCode = await sock.groupInviteCode(game.wolfGroupJid);
      const inviteLink = `https://chat.whatsapp.com/${inviteCode}`;

      for (const wolf of missingWolves) {
        await send(
          wolf.jid,
          `🐺 نتا من الذياب، ولكن ما قدرتش نزيدك مباشرة لگروب الذياب.\n\nدخل من هاد الرابط:\n${inviteLink}\n\nاللعبة ما غاديش تبدا حتى تدخل.`
        );
      }
    } catch (error) {
      console.log("Wolf invite error:", error.message);
    }

    await send(
      game.groupJid,
      "⏳ تصاوب گروب الذياب، ولكن باقي شي ذياب ما دخلوش ليه.\nصيفطت ليهم رابط الدخول فالخاص.\n\nملي يدخلو كاملين، مول الطابلة يكتب:\n.wolf checkwolves"
    );
    return false;
  }

  if (!game.wolfGroupAnnounced) {
    game.wolfGroupAnnounced = true;
    const wolfList = wolves.map(p => `${mention(p.jid)} : ${roleName(p.role)}`).join("\n");

    await send(
      game.wolfGroupJid,
      `🐺 *مرحبا بكم أيها الذياب!*\n\n${wolfList}\n\nهضرو هنا واتفقو شكون غادي تقتلو وتسكّتو كل ليلة.`,
      wolves.map(p => p.jid)
    );
  }

  return true;
}

async function removeDeadWolves(game, dead) {
  if (!game.wolfGroupJid) return;
  const deadWolves = dead.filter(p => isWolf(p)).map(p => p.jid);
  if (!deadWolves.length) return;

  try {
    await sock.groupParticipantsUpdate(game.wolfGroupJid, deadWolves, "remove");
  } catch (error) {
    console.log("Remove dead wolf error:", error.message);
  }
}

async function deleteWolfGroup(game) {
  if (!game.wolfGroupJid) return;

  try {
    const meta = await sock.groupMetadata(game.wolfGroupJid);
    const botNumber = sock.user.id.split(":")[0].split("@")[0];
    const participants = meta.participants
      .filter(p => !p.id.startsWith(botNumber))
      .map(p => p.id);

    await send(game.wolfGroupJid, "🏁 سالات اللعبة، غادي يتمحى هاد الگروب.");

    if (participants.length) {
      await sock.groupParticipantsUpdate(game.wolfGroupJid, participants, "remove");
    }

    await sock.groupLeave(game.wolfGroupJid);
  } catch (error) {
    console.log("Wolf group delete error:", error.message);
  }

  game.wolfGroupJid = null;
}

function checkWin(game) {
  const alive = alivePlayers(game);

  if (
    alive.length === 2 &&
    alive[0].lover === alive[1].jid &&
    alive[1].lover === alive[0].jid
  ) {
    return "lovers";
  }

  const wolves = alive.filter(p => isWolf(p)).length;
  const villagers = alive.length - wolves;

  if (wolves === 0) return "villagers";
  if (wolves >= villagers) return "wolves";
  return null;
}

async function endGame(game, winner) {
  clearTimeout(game.timer);
  clearPendingForGame(game);

  const roles = game.players
    .map(p => `${mention(p.jid)} : ${roleName(p.role)}${p.alive ? "" : " 💀"}`)
    .join("\n");

  let title = "🐺 *ربحو الذياب!*";
  let image = "wolves_win.jpg";

  if (winner === "villagers") {
    title = "🎉 *ربحو القرويين!*";
    image = "villagers_win.jpg";
  }

  if (winner === "lovers") {
    title = "💘 *ربحو العشاق!*";
    image = "villagers_win.jpg";
  }

  await sendImage(
    game.groupJid,
    image,
    `${title}\n\n📋 *الأدوار كانت:*\n${roles}`,
    game.players.map(p => p.jid)
  );

  await deleteWolfGroup(game);
  games.delete(game.groupJid);
}

async function promoteWolves(game) {
  for (const role of ["wolf_killer", "wolf_silencer"]) {
    const roleAlive = game.players.some(p => p.role === role && p.alive);
    const roleExisted = game.players.some(p => p.role === role);
    if (roleAlive || !roleExisted) continue;

    const candidate =
      game.players.find(p => p.role === "wolf_drunk" && p.alive) ||
      game.players.find(p => p.role === "wolf_normal" && p.alive);

    if (!candidate) continue;

    const oldRole = candidate.role;
    candidate.role = role;

    await sendImage(
      candidate.jid,
      roleImage(role),
      oldRole === "wolf_drunk"
        ? `🍺 *فقت من السكر!*\n\nوليتي ${roleName(role)}.\nفالليل غادي توصلك لائحة باش تختار.`
        : `🐺 *تبدل الدور ديالك!*\n\nوليتي ${roleName(role)}.\nفالليل غادي توصلك لائحة باش تختار.`
    );

    await send(
      game.groupJid,
      oldRole === "wolf_drunk"
        ? "🍺 *الذيب السكران فاق وخدا بلاصة واحد من الذياب!*"
        : "🐺 *واحد من الذياب خدا بلاصة ذيب آخر مات!*"
    );
  }
}

async function processDeaths(game, initialDead, after) {
  const deadMap = new Map();

  for (const player of initialDead) {
    if (player && player.alive) deadMap.set(player.jid, player);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const player of [...deadMap.values()]) {
      if (player.lover && !deadMap.has(player.lover)) {
        const lover = game.players.find(p => p.jid === player.lover);
        if (lover && lover.alive) {
          deadMap.set(lover.jid, lover);
          changed = true;
        }
      }
    }
  }

  const dead = [...deadMap.values()];

  if (dead.length === 0) {
    if (after === "day") return startDay(game);
    return startNight(game);
  }

  dead.forEach(p => {
    p.alive = false;
  });

  await removeDeadWolves(game, dead);

  await sendImage(
    game.groupJid,
    "death.jpg",
    dead.map(p => `💀 مات ${mention(p.jid)}\nالدور ديالو: ${roleName(p.role)}`).join("\n\n"),
    dead.map(p => p.jid)
  );

  await promoteWolves(game);

  const hunter = dead.find(p => p.role === "hunter" && !game.hunterUsed);

  if (hunter) {
    game.hunterUsed = true;
    game.phase = "hunter";
    game.afterHunter = after;

    await send(
      game.groupJid,
      `🏹 ${mention(hunter.jid)} كان هو الصياد! غادي يختار فالخاص شكون يضرب معاه.`,
      [hunter.jid]
    );

    await sendChoice(
      hunter,
      game,
      "shoot",
      "🏹 الصياد",
      "اختار اللاعب اللي بغيتي تضرب معاك",
      playerChoices(game)
    );

    clearTimeout(game.timer);
    game.timer = setTimeout(async () => {
      if (game.phase !== "hunter") return;
      clearPendingForPlayer(game, hunter.jid);
      await send(game.groupJid, "⏰ الصياد ما اختار حتى واحد.");
      await finishAfterDeaths(game, after);
    }, 30000);

    return;
  }

  await finishAfterDeaths(game, after);
}

async function finishAfterDeaths(game, after) {
  const winner = checkWin(game);
  if (winner) return endGame(game, winner);
  if (after === "day") return startDay(game);
  return startNight(game);
}

async function startNight(game) {
  clearPendingForGame(game);

  game.phase = "night";
  game.nightStage = "main";
  game.nightNumber++;
  game.silencedJid = null;
  game.cupidFirstJid = null;

  game.nightActions = {
    kill: null,
    silence: null,
    check: null,
    protect: null,
    cupidDone: game.nightNumber > 1,
    witchHeal: false,
    witchPoison: null
  };

  await sendImage(
    game.groupJid,
    "night.jpg",
    `🌙 *الليلة ${game.nightNumber}*\nطاح الليل على القرية...\nالأدوار الخاصة تشوف الخاص ديالها.`
  );

  if (game.wolfGroupJid) {
    await send(
      game.wolfGroupJid,
      `🌙 *الليلة ${game.nightNumber}*\nاتفقو هنا، ومن بعد كل واحد يختار من اللائحة اللي غادي توصلو فالخاص.`
    );
  }

  for (const player of alivePlayers(game)) {
    if (player.role === "wolf_killer") {
      await sendChoice(
        player,
        game,
        "kill",
        "🐺 الذيب القاتل",
        "اختار اللاعب اللي بغيتي تقتل هاد الليلة",
        playerChoices(game, player.jid)
      );
    }

    if (player.role === "wolf_silencer") {
      await sendChoice(
        player,
        game,
        "silence",
        "🤐 الذيب المسكّت",
        "اختار اللاعب اللي بغيتي تسكّت غداً",
        playerChoices(game, player.jid)
      );
    }

    if (player.role === "wolf_drunk") {
      await send(
        player.jid,
        "🍺 نتا الذيب السكران... نعس دابا، إلا مات القاتل ولا المسكّت غادي تفيق وتاخد بلاصتو."
      );
    }

    if (player.role === "wolf_normal") {
      await send(
        player.jid,
        "🐺 نتا ذيب عادي. هضر مع الذياب فالگروب ديالهم واتفقو على الضحية."
      );
    }

    if (player.role === "seer") {
      await sendChoice(
        player,
        game,
        "check",
        "🔮 العرافة",
        "اختار اللاعب اللي بغيتي تعرف الدور ديالو",
        playerChoices(game, player.jid)
      );
    }

    if (player.role === "guard") {
      const choices = playerChoices(game).filter(choice => choice.id !== game.lastProtectedJid);

      await sendChoice(
        player,
        game,
        "protect",
        "🛡️ الحارس",
        "اختار اللاعب اللي بغيتي تحمي هاد الليلة",
        choices
      );
    }

    if (player.role === "cupid" && game.nightNumber === 1) {
      await sendChoice(
        player,
        game,
        "cupid_first",
        "💘 كيوبيد",
        "اختار العاشق الأول",
        playerChoices(game)
      );
    }
  }

  clearTimeout(game.timer);
  game.timer = setTimeout(() => startWitchStage(game), 60000);
}

async function checkMainNightDone(game) {
  if (game.phase !== "night" || game.nightStage !== "main") return;

  const alive = alivePlayers(game);
  const killerDone = !alive.some(p => p.role === "wolf_killer") || game.nightActions.kill;
  const silencerDone = !alive.some(p => p.role === "wolf_silencer") || game.nightActions.silence;
  const seerDone = !alive.some(p => p.role === "seer") || game.nightActions.check;
  const guardDone = !alive.some(p => p.role === "guard") || game.nightActions.protect;

  if (killerDone && silencerDone && seerDone && guardDone && game.nightActions.cupidDone) {
    clearTimeout(game.timer);
    await startWitchStage(game);
  }
}

async function startWitchStage(game) {
  if (game.phase !== "night" || game.nightStage !== "main") return;

  clearPendingForGame(game);
  game.nightStage = "witch";

  const witch = alivePlayers(game).find(p => p.role === "witch");

  if (!witch || (!game.witchHealPotion && !game.witchPoisonPotion)) {
    return resolveNight(game);
  }

  const victim = game.nightActions.kill;
  const choices = [];

  if (game.witchHealPotion && victim) {
    choices.push({
      id: "heal",
      title: "💚 ننقذ الضحية",
      description: victim.name || number(victim.jid)
    });
  }

  if (game.witchPoisonPotion) {
    choices.push({
      id: "poison",
      title: "☠️ نقتل لاعب آخر",
      description: "استعمال جرعة الموت"
    });
  }

  choices.push({
    id: "skip",
    title: "⏭️ ما ندير والو",
    description: "نحتافظ بالجرعات"
  });

  await sendChoice(
    witch,
    game,
    "witch_action",
    "🧪 الساحرة",
    victim
      ? `الذياب هجمو على ${victim.name || number(victim.jid)}. شنو بغيتي تديري؟`
      : "حتى واحد ما غادي يموت بهجوم الذياب. شنو بغيتي تديري؟",
    choices
  );

  clearTimeout(game.timer);
  game.timer = setTimeout(() => resolveNight(game), 45000);
}

async function resolveNight(game) {
  if (game.phase !== "night") return;

  game.phase = "resolving";
  game.nightStage = null;
  clearTimeout(game.timer);
  clearPendingForGame(game);

  const dead = [];
  const killed = game.nightActions.kill;
  const protectedPlayer = game.nightActions.protect;

  const wolfAttackSucceeded =
    killed &&
    killed.jid !== protectedPlayer?.jid &&
    !game.nightActions.witchHeal;

  if (wolfAttackSucceeded) {
    if (killed.role === "elder" && killed.elderLives > 1) {
      killed.elderLives--;
      await send(
        game.groupJid,
        "👴 الذياب هجمو على الشيخ، ولكن باقي عندو روح وحدة ونجا!"
      );
    } else {
      dead.push(killed);

      if (killed.role === "knight") {
        const wolfKiller = alivePlayers(game).find(p => p.role === "wolf_killer");

        if (wolfKiller) {
          dead.push(wolfKiller);
          await send(
            game.groupJid,
            "⚔️ الذياب قتلو الفارس، ولكن الفارس ضرب الذيب القاتل معاه!"
          );
        }
      }
    }
  }

  if (game.nightActions.witchPoison) {
    dead.push(game.nightActions.witchPoison);
  }

  game.silencedJid = game.nightActions.silence?.jid || null;

  await sendImage(game.groupJid, "day.jpg", "☀️ *طلع النهار!*");

  if (dead.length === 0) {
    await send(game.groupJid, "😴 دازت الليلة بلا حتى ضحية.");
    return finishAfterDeaths(game, "day");
  }

  await processDeaths(game, dead, "day");
}

async function startDay(game) {
  clearPendingForGame(game);

  game.phase = "discussion";
  game.votes = new Map();
  game.polls = [];
  game.votesByPoll = new Map();
  game.latestVotePoll = new Map();

  clearTimeout(game.timer);
  game.timer = null;

  if (game.silencedJid) {
    const silenced = game.players.find(p => p.jid === game.silencedJid);

    if (silenced && silenced.alive) {
      await send(
        game.groupJid,
        `🤐 ${mention(game.silencedJid)} تسكّت الليلة! ما يقدرش يصوّت اليوم.`,
        [game.silencedJid]
      );
    } else {
      game.silencedJid = null;
    }
  }

  await send(
    game.groupJid,
    `💬 *وقت الهضرة!*\nناقشو على خاطركم، ما كاين حتى وقت محدد.\n\n${playerList(game, true)}\n\nملي تساليو الهضرة، مول الطابلة يكتب:\n.wolf vote`,
    alivePlayers(game).map(p => p.jid)
  );
}

async function startVoting(game) {
  clearPendingForGame(game);

  game.phase = "day";
  game.votes = new Map();
  game.polls = [];
  game.votesByPoll = new Map();
  game.latestVotePoll = new Map();

  const alive = alivePlayers(game);
  const chunks = [];

  for (let i = 0; i < alive.length; i += 10) {
    chunks.push(alive.slice(i, i + 10));
  }

  await sendImage(
    game.groupJid,
    "vote.jpg",
    `🗳️ *بدا وقت التصويت!*\nبرك على سمية اللاعب اللي بغيتي تصوّت عليه.\nعندكم 90 ثانية.${
      chunks.length > 1 ? "\nالتصويت مقسم على جوج Polls، صوّت غير فـ واحد فيهم." : ""
    }`
  );

  for (let index = 0; index < chunks.length; index++) {
    const pollOptions = new Map();

    const options = chunks[index].map(player => {
      const label = `${player.name || number(player.jid)} (${number(player.jid)})`;
      pollOptions.set(label, player.jid);
      return label;
    });

    const pollMsg = await sock.sendMessage(game.groupJid, {
      poll: {
        name:
          chunks.length > 1
            ? `🗳️ شكون غادي يخرج اليوم؟ ${index + 1}/${chunks.length}`
            : "🗳️ شكون غادي يخرج اليوم؟",
        values: options,
        selectableCount: 1
      }
    });

    game.polls.push({
      id: pollMsg.key.id,
      message: pollMsg.message,
      options: pollOptions
    });

    game.votesByPoll.set(pollMsg.key.id, new Map());
  }

  clearTimeout(game.timer);
  game.timer = setTimeout(() => resolveDay(game), 90000);
}

async function resolveDay(game) {
  if (game.phase !== "day") return;

  game.phase = "resolving";
  clearTimeout(game.timer);
  clearPendingForGame(game);

  if (game.votes.size === 0) {
    await send(game.groupJid, "🤷 حتى واحد ما صوّت، حتى واحد ما خرج.");
    return startNight(game);
  }

  const counts = new Map();

  for (const [voterJid, targetJid] of game.votes.entries()) {
    const voter = game.players.find(p => p.jid === voterJid);
    const weight = voter?.role === "mayor" ? 2 : 1;
    counts.set(targetJid, (counts.get(targetJid) || 0) + weight);
  }

  let highest = 0;
  let candidates = [];

  for (const [jid, count] of counts.entries()) {
    if (count > highest) {
      highest = count;
      candidates = [jid];
    } else if (count === highest) {
      candidates.push(jid);
    }
  }

  if (candidates.length > 1) {
    await send(game.groupJid, "⚖️ تعادل فالتصويت! حتى واحد ما خرج.");
    return startNight(game);
  }

  const eliminated = game.players.find(p => p.jid === candidates[0]);

  await send(
    game.groupJid,
    `🚪 القرية خرّجات ${mention(eliminated.jid)} بـ ${highest} صوت.`,
    [eliminated.jid]
  );

  await processDeaths(game, [eliminated], "night");
}

async function handleChoice(selection, selectedId, sender) {
  const game = games.get(selection.gameGroupJid);
  if (!game) return;

  const player = game.players.find(p => p.jid === sender);
  if (!player) return;

  if (selectedId === "__next_page__") {
    return sendChoice(
      player,
      game,
      selection.action,
      selection.title,
      selection.description,
      selection.choices,
      selection.page + 1
    );
  }

  const nightActions = [
    "kill",
    "silence",
    "check",
    "protect",
    "cupid_first",
    "cupid_second",
    "witch_action",
    "witch_poison"
  ];

  if (
    nightActions.includes(selection.action) &&
    selection.nightNumber !== game.nightNumber
  ) {
    return;
  }

  const target = game.players.find(p => p.jid === selectedId);

  if (selection.action === "kill" && game.phase === "night" && game.nightStage === "main") {
    if (!target || !target.alive) return;
    game.nightActions.kill = target;
    await send(sender, `🐺 اخترتي تقتل ${target.name || number(target.jid)}.`);
    return checkMainNightDone(game);
  }

  if (selection.action === "silence" && game.phase === "night" && game.nightStage === "main") {
    if (!target || !target.alive) return;
    game.nightActions.silence = target;
    await send(sender, `🤐 اخترتي تسكّت ${target.name || number(target.jid)}.`);
    return checkMainNightDone(game);
  }

  if (selection.action === "check" && game.phase === "night" && game.nightStage === "main") {
    if (!target || !target.alive) return;
    game.nightActions.check = target;
    await send(
      sender,
      `🔮 ${target.name || number(target.jid)} الدور ديالو هو: ${roleName(target.role)}`
    );
    return checkMainNightDone(game);
  }

  if (selection.action === "protect" && game.phase === "night" && game.nightStage === "main") {
    if (!target || !target.alive) return;
    if (target.jid === game.lastProtectedJid) return;

    game.nightActions.protect = target;
    game.lastProtectedJid = target.jid;

    await send(sender, `🛡️ اخترتي تحمي ${target.name || number(target.jid)}.`);
    return checkMainNightDone(game);
  }

  if (selection.action === "cupid_first" && game.phase === "night" && game.nightStage === "main") {
    if (!target || !target.alive) return;
    game.cupidFirstJid = target.jid;

    return sendChoice(
      player,
      game,
      "cupid_second",
      "💘 كيوبيد",
      "دابا اختار العاشق الثاني",
      playerChoices(game, target.jid)
    );
  }

  if (selection.action === "cupid_second" && game.phase === "night" && game.nightStage === "main") {
    if (!target || !target.alive) return;

    const first = game.players.find(p => p.jid === game.cupidFirstJid);
    if (!first) return;

    first.lover = target.jid;
    target.lover = first.jid;
    game.nightActions.cupidDone = true;

    await send(
      sender,
      `💘 اخترتي ${first.name || number(first.jid)} و${target.name || number(target.jid)} يكونو عشاق.`
    );

    await send(
      first.jid,
      `💘 وليتي عاشق مع ${target.name || number(target.jid)}. إلا مات واحد فيكم، الثاني غادي يموت معاه.`
    );

    await send(
      target.jid,
      `💘 وليتي عاشق مع ${first.name || number(first.jid)}. إلا مات واحد فيكم، الثاني غادي يموت معاه.`
    );

    return checkMainNightDone(game);
  }

  if (selection.action === "witch_action" && game.phase === "night" && game.nightStage === "witch") {
    if (selectedId === "heal") {
      if (!game.witchHealPotion || !game.nightActions.kill) return;

      game.witchHealPotion = false;
      game.nightActions.witchHeal = true;

      await send(sender, "💚 استعملتي جرعة الحياة.");
      return resolveNight(game);
    }

    if (selectedId === "poison") {
      if (!game.witchPoisonPotion) return;

      return sendChoice(
        player,
        game,
        "witch_poison",
        "☠️ جرعة الموت",
        "اختار اللاعب اللي بغيتي تقتل",
        playerChoices(game, sender)
      );
    }

    await send(sender, "⏭️ ما استعملتي حتى جرعة هاد الليلة.");
    return resolveNight(game);
  }

  if (selection.action === "witch_poison" && game.phase === "night" && game.nightStage === "witch") {
    if (!target || !target.alive) return;

    game.witchPoisonPotion = false;
    game.nightActions.witchPoison = target;

    await send(sender, `☠️ اخترتي تقتل ${target.name || number(target.jid)}.`);
    return resolveNight(game);
  }

  if (selection.action === "shoot" && game.phase === "hunter") {
    if (!target || !target.alive) return;

    clearTimeout(game.timer);
    game.phase = "resolving";

    await send(
      game.groupJid,
      `🏹 الصياد ضرب ${mention(target.jid)} قبل ما يموت!`,
      [target.jid]
    );

    return processDeaths(game, [target], game.afterHunter);
  }
}

async function sendTestChoice(sender, page = 0) {
  const fakePlayers = Array.from({ length: 20 }, (_, i) => ({
    id: `test_player_${i + 1}`,
    title: `لاعب تجريبي ${i + 1}`,
    description: `رقم اللاعب: ${i + 1}`
  }));

  const pageSize = 9;
  const start = page * pageSize;
  const choices = fakePlayers.slice(start, start + pageSize);
  const hasNextPage = start + pageSize < fakePlayers.length;

  const rows = choices.map(choice => ({
    title: choice.title,
    description: choice.description,
    rowId: choice.id
  }));

  if (hasNextPage) {
    rows.push({
      title: "➡️ شوف اللاعبين الآخرين",
      description: "باقي الاختيارات",
      rowId: "__next_page__"
    });
  }

  const sent = await sock.sendMessage(sender, {
    listMessage: {
      title: "🧪 اختبار الاختيارات",
      description: "برك على سمية أي لاعب باش تجرب الاختيار",
      buttonText: "اختار",
      listType: 1,
      sections: [{ title: "اللاعبين", rows }]
    }
  });

  testSelections.set(sent.key.id, {
    playerJid: sender,
    page
  });
}

async function testBot(sender, groupJid) {
  await send(
    groupJid,
    "🧪 *بدا اختبار البوت...*\nغادي نجرب صورة الدور، الاختيارات فالخاص، التصويت، وإنشاء گروب الذياب."
  );

  let wolfGroupCreated = false;

  try {
    const testGroup = await sock.groupCreate("🐺 اختبار گروب الذياب", [sender]);
    wolfGroupCreated = true;
    await setWolfGroupPhoto(testGroup.id);

    await send(
      testGroup.id,
      "✅ نجح إنشاء گروب الذياب.\nهادا غير گروب تجريبي، تقدر تمحيه من بعد."
    );
  } catch (error) {
    console.log("Test wolf group error:", error.message);
  }

  await sendImage(
    sender,
    "wolf_killer.jpg",
    `🧪 *اختبار صورة وشرح الدور*\n\n${roleDescriptions.wolf_killer}`
  );

  await sendTestChoice(sender, 0);

  for (let part = 0; part < 2; part++) {
    const options = Array.from(
      { length: 10 },
      (_, i) => `لاعب تجريبي ${part * 10 + i + 1}`
    );

    await sock.sendMessage(groupJid, {
      poll: {
        name: `🧪 اختبار التصويت ${part + 1}/2`,
        values: options,
        selectableCount: 1
      }
    });
  }

  await send(
    groupJid,
    wolfGroupCreated
      ? "✅ *سالا الاختبار الأساسي*\n\n- تصاوب گروب الذياب التجريبي\n- تصيفطات صورة وشرح الدور فالخاص\n- تصيفطات لائحة الاختيارات فالخاص\n- تصيفط التصويت مقسم على جوج Polls\n\nدابا شوف الخاص ديالك وبرك على سمية لاعب باش تجرب الاختيار."
      : "⚠️ *سالا الاختبار، ولكن إنشاء گروب الذياب فشل*\n\nشوف الخاص ديالك باش تجرب صورة الدور ولائحة الاختيارات، وشوف واش بانو جوج Polls ديال التصويت."
  );
}

async function handleGroupCommand(msg, text, sender, groupJid) {
  const args = text.trim().split(/\s+/);
  const command = args[0].toLowerCase();
  const sub = args[1]?.toLowerCase();

  if (command === ".wolf" && sub === "test") {
    return testBot(sender, groupJid);
  }

  if (command === ".wolf" && sub === "create") {
    if (games.has(groupJid)) {
      return send(groupJid, "❌ ديجا كاينة طابلة محلولة فهاد الگروب.");
    }

    games.set(groupJid, {
      groupJid,
      wolfGroupJid: null,
      wolfGroupAnnounced: false,
      host: sender,
      phase: "lobby",
      players: [
        {
          jid: sender,
          lidJid: cleanJid(msg.key.participant),
          name: msg.pushName || number(sender),
          role: null,
          alive: true,
          lover: null,
          elderLives: 2
        }
      ],
      votes: new Map(),
      polls: [],
      votesByPoll: new Map(),
      latestVotePoll: new Map(),
      nightActions: {},
      nightStage: null,
      nightNumber: 0,
      silencedJid: null,
      lastProtectedJid: null,
      cupidFirstJid: null,
      witchHealPotion: true,
      witchPoisonPotion: true,
      hunterUsed: false,
      afterHunter: null,
      timer: null
    });

    return send(
      groupJid,
      `🐺 *تحلّات طابلة شفتي الذيب!*\n\nمول الطابلة: ${mention(sender)}\nباش تدخل كتب:\n.wolf join\n\nخاص على الأقل 12 لاعب، والحد هو 20.\nملي تكملو، مول الطابلة يكتب:\n.wolf start`,
      [sender]
    );
  }

  const game = games.get(groupJid);

  if (command === ".wolf" && sub === "join") {
    if (!game || game.phase !== "lobby") {
      return send(groupJid, "❌ ما كاينة حتى طابلة محلولة دابا.");
    }

    if (game.players.some(p => p.jid === sender)) {
      return send(groupJid, "❌ نتا ديجا داخل فالطابلة.");
    }

    if (game.players.length >= 20) {
      return send(groupJid, "❌ الطابلة عامرة، الحد هو 20 لاعب.");
    }

    game.players.push({
      jid: sender,
      lidJid: cleanJid(msg.key.participant),
      name: msg.pushName || number(sender),
      role: null,
      alive: true,
      lover: null,
      elderLives: 2
    });

    return send(
      groupJid,
      `✅ دخل ${mention(sender)} للطابلة.\n👥 اللاعبين: ${game.players.length}/20\n\n${playerList(game)}`,
      game.players.map(p => p.jid)
    );
  }

  if (command === ".wolf" && sub === "start") {
    if (!game || game.phase !== "lobby") {
      return send(groupJid, "❌ ما كاينة حتى طابلة محلولة.");
    }

    if (game.host !== sender) {
      return send(groupJid, "❌ غير مول الطابلة اللي يقدر يبدا اللعبة.");
    }

    if (game.players.length < 12) {
      return send(
        groupJid,
        `❌ خاص على الأقل 12 لاعب. دابا كاينين ${game.players.length}.`
      );
    }

    const roles = buildRoles(game.players.length);

    game.players.forEach((player, i) => {
      player.role = roles[i];
      player.alive = true;
      player.lover = null;
      player.elderLives = 2;
    });

    await send(
      groupJid,
      `🎮 *بدات اللعبة!*\nصيفطت لكل لاعب صورة وشرح الدور ديالو فالخاص.\n\n${playerList(game)}`,
      game.players.map(p => p.jid)
    );

    for (const player of game.players) {
      await sendImage(
        player.jid,
        roleImage(player.role),
        `🎭 *الدور ديالك*\n\n${roleDescriptions[player.role]}\n\n🤫 ما تقول الدور ديالك لحتى واحد!`
      );
    }

    const wolfGroupReady = await ensureWolfGroup(game);
    if (!wolfGroupReady) return;

    return startNight(game);
  }

  if (command === ".wolf" && (sub === "checkwolves" || sub === "retrywolves")) {
    if (!game || game.phase !== "waiting_wolves") {
      return send(groupJid, "❌ اللعبة ما كتسناش دخول الذياب دابا.");
    }

    if (game.host !== sender) {
      return send(groupJid, "❌ غير مول الطابلة يقدر يتحقق من گروب الذياب.");
    }

    const wolfGroupReady = await ensureWolfGroup(game);
    if (!wolfGroupReady) return;

    await send(
      groupJid,
      "✅ الذياب كاملين دخلو لگروب الذياب. غادي تبدا اللعبة دابا."
    );

    return startNight(game);
  }

  if (command === ".wolf" && sub === "vote") {
    if (!game || game.phase !== "discussion") {
      return send(groupJid, "❌ ما كايناش هضرة محلولة دابا.");
    }

    if (game.host !== sender) {
      return send(groupJid, "❌ غير مول الطابلة يقدر يبدا التصويت.");
    }

    return startVoting(game);
  }

  if (command === ".wolf" && sub === "cancel") {
    if (!game) return send(groupJid, "❌ ما كاينة حتى لعبة.");

    if (game.host !== sender) {
      return send(groupJid, "❌ غير مول الطابلة يقدر يلغي اللعبة.");
    }

    clearTimeout(game.timer);
    clearPendingForGame(game);
    await deleteWolfGroup(game);
    games.delete(groupJid);

    return send(groupJid, "🛑 تلغات اللعبة.");
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false
  });

  if (!sock.authState.creds.registered) {
    if (!PHONE_NUMBER) {
      console.log("خاصك تحط PHONE_NUMBER فـ Railway Variables");
    } else {
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(PHONE_NUMBER);
          console.log("PAIRING CODE:", code);
        } catch (error) {
          console.log("Pairing error:", error.message);
        }
      }, 3000);
    }
  }

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ connection, lastDisconnect }) => {
    if (connection === "open") {
      console.log("WhatsApp Bot connected!");
    }

    if (connection === "close") {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      console.log("Connection closed:", statusCode);

      if (shouldReconnect) {
        setTimeout(startBot, 3000);
      }
    }
  });

  sock.ev.on("messages.update", async updates => {
    for (const update of updates) {
      if (!update.update?.pollUpdates) continue;

      const game = games.get(update.key.remoteJid);
      if (!game || game.phase !== "day") continue;

      const poll = game.polls.find(p => p.id === update.key.id);
      if (!poll) continue;

      try {
        const results = getAggregateVotesInPollMessage({
          message: poll.message,
          pollUpdates: update.update.pollUpdates
        });

        const pollVotes = new Map();

        for (const result of results) {
          const targetJid = poll.options.get(result.name);
          if (!targetJid) continue;

          for (const voterJidRaw of result.voters) {
            const cleanedVoterJid = cleanJid(voterJidRaw);

            const voter = game.players.find(
              p => p.jid === cleanedVoterJid || p.lidJid === cleanedVoterJid
            );

            if (!voter || !voter.alive) continue;

            const voterJid = voter.jid;

            if (voterJid === game.silencedJid) continue;
            if (voterJid === targetJid) continue;

            pollVotes.set(voterJid, targetJid);
            game.latestVotePoll.set(voterJid, poll.id);
          }
        }

        game.votesByPoll.set(poll.id, pollVotes);
        game.votes = new Map();

        for (const [pollId, votes] of game.votesByPoll.entries()) {
          for (const [voterJid, targetJid] of votes.entries()) {
            if (game.latestVotePoll.get(voterJid) === pollId) {
              game.votes.set(voterJid, targetJid);
            }
          }
        }

        const votersCount = alivePlayers(game).filter(
          p => p.jid !== game.silencedJid
        ).length;

        if (game.votes.size >= votersCount) {
          await resolveDay(game);
        }
      } catch (error) {
        console.log("Poll vote error:", error.message);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const remoteJid = msg.key.remoteJid;
    const isGroup = remoteJid.endsWith("@g.us");
    const sender = getRealJid(msg);

    if (!sender) return;

    try {
      const selectedRowId =
        msg.message.listResponseMessage?.singleSelectReply?.selectedRowId;

      const repliedMessageId =
        msg.message.listResponseMessage?.contextInfo?.stanzaId;

      if (selectedRowId && repliedMessageId) {
        const testSelection = testSelections.get(repliedMessageId);

        if (testSelection && testSelection.playerJid === sender) {
          testSelections.delete(repliedMessageId);

          if (selectedRowId === "__next_page__") {
            await sendTestChoice(sender, testSelection.page + 1);
          } else {
            const playerNumber = selectedRowId.replace("test_player_", "");

            await send(
              sender,
              `✅ *نجح اختبار الاختيار!*\nاخترتي: لاعب تجريبي ${playerNumber}`
            );
          }

          return;
        }

        const selection = pendingSelections.get(repliedMessageId);

        if (selection && selection.playerJid === sender) {
          pendingSelections.delete(repliedMessageId);
          await handleChoice(selection, selectedRowId, sender);
        }

        return;
      }

      const text =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        "";

      if (!text.startsWith(".")) return;
      if (!isGroup) return;

      await handleGroupCommand(msg, text, sender, remoteJid);
    } catch (error) {
      console.error(error);
    }
  });
}

startBot();
