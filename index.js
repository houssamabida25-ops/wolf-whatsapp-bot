const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");

const pino = require("pino");
const fs = require("fs");

const PHONE_NUMBER = process.env.PHONE_NUMBER;
const AUTH_FOLDER = process.env.AUTH_FOLDER || "./auth";

if (!fs.existsSync(AUTH_FOLDER)) {
  fs.mkdirSync(AUTH_FOLDER, { recursive: true });
}

let sock;
const games = new Map();

function cleanJid(jid) {
  if (!jid) return null;
  return jid.split(":")[0] + "@s.whatsapp.net";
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
  return ["wolf_killer", "wolf_silencer", "wolf_drunk"].includes(player.role);
}

function roleName(role) {
  return {
    wolf_killer: "🐺 الذيب القاتل",
    wolf_silencer: "🤐 الذيب المسكّت",
    wolf_drunk: "🍺 الذيب السكران",
    seer: "🔮 عرّافة",
    guard: "🛡️ حارس",
    witch: "🧪 ساحرة",
    hunter: "🏹 صياد",
    cupid: "💘 كيوبيد",
    villager: "👨‍🌾 قروي"
  }[role];
}

function playerList(game, onlyAlive = false) {
  const list = onlyAlive ? alivePlayers(game) : game.players;
  return list
    .map((p, i) => `${i + 1}. ${mention(p.jid)}${p.alive ? "" : " 💀"}`)
    .join("\n");
}

function privateList(game, excludeJid = null) {
  return alivePlayers(game)
    .filter(p => p.jid !== excludeJid)
    .map((p, i) => `${i + 1}. ${number(p.jid)}`)
    .join("\n");
}

function getByChoice(game, choice, excludeJid = null) {
  const list = alivePlayers(game).filter(p => p.jid !== excludeJid);
  return list[parseInt(choice) - 1] || null;
}

async function send(jid, text, mentions = []) {
  await sock.sendMessage(jid, { text, mentions });
}

function checkWin(game) {
  const alive = alivePlayers(game);
  const wolves = alive.filter(p => isWolf(p)).length;
  const villagers = alive.length - wolves;

  if (wolves === 0) return "villagers";
  if (wolves >= villagers) return "wolves";
  return null;
}

async function endGame(game, winner) {
  clearTimeout(game.timer);

  const roles = game.players
    .map(p => `${mention(p.jid)} : ${roleName(p.role)}${p.alive ? "" : " 💀"}`)
    .join("\n");

  await send(
    game.groupJid,
    `${winner === "villagers" ? "🎉 *ربحو القرويين!*" : "🐺 *ربحو الذياب!*"}\n\n📋 *الأدوار كانت:*\n${roles}`,
    game.players.map(p => p.jid)
  );

  games.delete(game.groupJid);
}

async function promoteDrunk(game) {
  const drunk = game.players.find(p => p.role === "wolf_drunk" && p.alive);
  if (!drunk) return;

  const killerDead = game.players.some(p => p.role === "wolf_killer" && !p.alive);
  const silencerDead = game.players.some(p => p.role === "wolf_silencer" && !p.alive);

  if (!killerDead && !silencerDead) return;

  if (killerDead) {
    drunk.role = "wolf_killer";
    await send(
      drunk.jid,
      "🍺 فقت من السكر! الذيب القاتل مات، ونتا وليتي الذيب القاتل.\nفالليل استعمل:\n.kill 1"
    );
  } else {
    drunk.role = "wolf_silencer";
    await send(
      drunk.jid,
      "🍺 فقت من السكر! الذيب المسكّت مات، ونتا وليتي الذيب المسكّت.\nفالليل استعمل:\n.silence 1"
    );
  }

  await send(game.groupJid, "🍺 *الذيب السكران فاق وخدا بلاصة واحد من الذياب!*");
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

  dead.forEach(p => p.alive = false);

  await send(
    game.groupJid,
    dead
      .map(p => `💀 مات ${mention(p.jid)}\nالدور ديالو: ${roleName(p.role)}`)
      .join("\n\n"),
    dead.map(p => p.jid)
  );

  await promoteDrunk(game);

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

    await send(
      hunter.jid,
      `🏹 نتا الصياد ومتّي!\nختار لاعب تضربو معاك:\n\n${privateList(game)}\n\n.shoot 1`
    );

    clearTimeout(game.timer);
    game.timer = setTimeout(async () => {
      if (game.phase !== "hunter") return;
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
  game.phase = "night";
  game.nightStage = "main";
  game.nightNumber++;
  game.silencedJid = null;

  game.nightActions = {
    kill: null,
    silence: null,
    check: null,
    protect: null,
    cupidDone: game.nightNumber > 1,
    witchHeal: false,
    witchPoison: null
  };

  await send(
    game.groupJid,
    `🌙 *الليلة ${game.nightNumber}*\nطاح الليل على القرية...\nالأدوار الخاصة تشوف الخاص ديالها.`
  );

  for (const player of alivePlayers(game)) {
    if (player.role === "wolf_killer") {
      await send(
        player.jid,
        `🐺 نتا الذيب القاتل!\nختار شكون تقتل:\n\n${privateList(game, player.jid)}\n\n.kill 1`
      );
    }

    if (player.role === "wolf_silencer") {
      await send(
        player.jid,
        `🤐 نتا الذيب المسكّت!\nختار شكون تسكّت غداً:\n\n${privateList(game, player.jid)}\n\n.silence 1`
      );
    }

    if (player.role === "wolf_drunk") {
      await send(
        player.jid,
        "🍺 نتا الذيب السكران... نعس دابا، إلا مات القاتل ولا المسكّت غادي تفيق وتاخد بلاصتو."
      );
    }

    if (player.role === "seer") {
      await send(
        player.jid,
        `🔮 ختاري شكون تعرفي الدور ديالو:\n\n${privateList(game, player.jid)}\n\n.check 1`
      );
    }

    if (player.role === "guard") {
      await send(
        player.jid,
        `🛡️ ختار شكون تحمي:\n\n${alivePlayers(game).map((p, i) => `${i + 1}. ${number(p.jid)}`).join("\n")}\n\n.protect 1`
      );
    }

    if (player.role === "cupid" && game.nightNumber === 1) {
      await send(
        player.jid,
        `💘 نتا كيوبيد!\nختار جوج لاعبين يكونو عشاق:\n\n${alivePlayers(game).map((p, i) => `${i + 1}. ${number(p.jid)}`).join("\n")}\n\n.love 1 2`
      );
    }
  }

  clearTimeout(game.timer);
  game.timer = setTimeout(() => startWitchStage(game), 60000);
}

async function checkMainNightDone(game) {
  if (game.phase !== "night" || game.nightStage !== "main") return;

  const alive = alivePlayers(game);

  const killerDone =
    !alive.some(p => p.role === "wolf_killer") || game.nightActions.kill;

  const silencerDone =
    !alive.some(p => p.role === "wolf_silencer") || game.nightActions.silence;

  const seerDone =
    !alive.some(p => p.role === "seer") || game.nightActions.check;

  const guardDone =
    !alive.some(p => p.role === "guard") || game.nightActions.protect;

  if (killerDone && silencerDone && seerDone && guardDone && game.nightActions.cupidDone) {
    clearTimeout(game.timer);
    await startWitchStage(game);
  }
}

async function startWitchStage(game) {
  if (game.phase !== "night" || game.nightStage !== "main") return;

  const witch = alivePlayers(game).find(p => p.role === "witch");

  if (!witch || (!game.witchHealPotion && !game.witchPoisonPotion)) {
    return resolveNight(game);
  }

  game.nightStage = "witch";

  const victim = game.nightActions.kill;
  const protectedPlayer = game.nightActions.protect;

  let text = "🧪 نتي الساحرة!\n\n";

  if (victim && victim.jid !== protectedPlayer?.jid) {
    text += `🐺 الذيب هجم على: ${number(victim.jid)}\n`;
  } else {
    text += "🐺 حتى واحد ما غادي يموت بهجوم الذيب الليلة.\n";
  }

  text += "\nالاختيارات:\n";

  if (game.witchHealPotion && victim) {
    text += ".heal = تحيي الضحية\n";
  }

  if (game.witchPoisonPotion) {
    text += ".poison 1 = تقتلي لاعب بالسم\n";
    text += `\nاللاعبين:\n${privateList(game, witch.jid)}\n`;
  }

  text += ".skip = ما تديري والو";

  await send(witch.jid, text);

  clearTimeout(game.timer);
  game.timer = setTimeout(() => resolveNight(game), 45000);
}

async function resolveNight(game) {
  if (game.phase !== "night") return;

  game.phase = "resolving";
  clearTimeout(game.timer);

  const dead = [];
  const killed = game.nightActions.kill;
  const protectedPlayer = game.nightActions.protect;

  if (killed && killed.jid !== protectedPlayer?.jid && !game.nightActions.witchHeal) {
    dead.push(killed);
  }

  if (game.nightActions.witchPoison) {
    dead.push(game.nightActions.witchPoison);
  }

  game.silencedJid = game.nightActions.silence?.jid || null;

  await send(game.groupJid, "☀️ *طلع النهار!*");

  if (dead.length === 0) {
    await send(game.groupJid, "😴 دازت الليلة بلا حتى ضحية.");
    return finishAfterDeaths(game, "day");
  }

  await processDeaths(game, dead, "day");
}

async function startDay(game) {
  game.phase = "day";
  game.votes = new Map();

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
    `🗳️ *وقت التصويت!*\nناقشو وصوّتو على اللي شاكّين فيه.\n\n${playerList(game, true)}\n\nباش تصوّت:\n.vote @user\n\nعندكم 90 ثانية.`,
    alivePlayers(game).map(p => p.jid)
  );

  clearTimeout(game.timer);
  game.timer = setTimeout(() => resolveDay(game), 90000);
}

async function resolveDay(game) {
  if (game.phase !== "day") return;

  game.phase = "resolving";
  clearTimeout(game.timer);

  if (game.votes.size === 0) {
    await send(game.groupJid, "🤷 حتى واحد ما صوّت، حتى واحد ما خرج.");
    return startNight(game);
  }

  const counts = new Map();

  for (const targetJid of game.votes.values()) {
    counts.set(targetJid, (counts.get(targetJid) || 0) + 1);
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

async function handleGroupCommand(msg, text, sender, groupJid) {
  const args = text.trim().split(/\s+/);
  const command = args[0].toLowerCase();
  const sub = args[1]?.toLowerCase();

  if (command === ".wolf" && sub === "create") {
    if (games.has(groupJid)) {
      return send(groupJid, "❌ ديجا كاينة طابلة محلولة فهاد الگروب.");
    }

    games.set(groupJid, {
      groupJid,
      host: sender,
      phase: "lobby",
      players: [{ jid: sender, role: null, alive: true, lover: null }],
      votes: new Map(),
      nightActions: {},
      nightStage: null,
      nightNumber: 0,
      silencedJid: null,
      witchHealPotion: true,
      witchPoisonPotion: true,
      hunterUsed: false,
      afterHunter: null,
      timer: null
    });

    return send(
      groupJid,
      `🐺 *تحلّات طابلة شفتي الذيب!*\n\nمول الطابلة: ${mention(sender)}\nباش تدخل كتب:\n.wolf join\n\nخاص على الأقل 9 لاعبين، والحد هو 15.\nملي تكملو، مول الطابلة يكتب:\n.wolf start`,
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

    if (game.players.length >= 15) {
      return send(groupJid, "❌ الطابلة عامرة، الحد هو 15 لاعب.");
    }

    game.players.push({ jid: sender, role: null, alive: true, lover: null });

    return send(
      groupJid,
      `✅ دخل ${mention(sender)} للطابلة.\n👥 اللاعبين: ${game.players.length}/15\n\n${playerList(game)}`,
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

    if (game.players.length < 9) {
      return send(
        groupJid,
        `❌ خاص على الأقل 9 لاعبين. دابا كاينين ${game.players.length}.`
      );
    }

    const roles = [
      "wolf_killer",
      "wolf_silencer",
      "wolf_drunk",
      "seer",
      "guard",
      "witch",
      "hunter",
      "cupid"
    ];

    while (roles.length < game.players.length) {
      roles.push("villager");
    }

    shuffle(roles);

    game.players.forEach((player, i) => {
      player.role = roles[i];
      player.alive = true;
      player.lover = null;
    });

    await send(
      groupJid,
      `🎮 *بدات اللعبة!*\nصيفطت لكل لاعب الدور ديالو فالخاص.\n\n${playerList(game)}`,
      game.players.map(p => p.jid)
    );

    for (const player of game.players) {
      let extra = "";

      if (player.role === "wolf_killer") {
        extra = "\nفالليل ختار الضحية بـ .kill 1";
      }

      if (player.role === "wolf_silencer") {
        extra = "\nفالليل سكّت لاعب بـ .silence 1، وما غاديش يقدر يصوّت فالنهار.";
      }

      if (player.role === "wolf_drunk") {
        extra = "\nنتا سكران دابا. إلا مات الذيب القاتل ولا المسكّت، غادي تفيق وتاخد بلاصتو.";
      }

      if (player.role === "witch") {
        extra = "\nعندك جرعة حياة وحدة وجرعة سم وحدة.";
      }

      if (player.role === "hunter") {
        extra = "\nملي تموت، تقدر تضرب لاعب معاك.";
      }

      if (player.role === "cupid") {
        extra = "\nفأول ليلة غادي تختار جوج عشاق.";
      }

      await send(
        player.jid,
        `🎭 الدور ديالك هو: *${roleName(player.role)}*${extra}\nما تقولها لحتى واحد!`
      );
    }

    return startNight(game);
  }

  if (command === ".wolf" && sub === "cancel") {
    if (!game) return send(groupJid, "❌ ما كاينة حتى لعبة.");
    if (game.host !== sender) return send(groupJid, "❌ غير مول الطابلة يقدر يلغي اللعبة.");

    clearTimeout(game.timer);
    games.delete(groupJid);
    return send(groupJid, "🛑 تلغات اللعبة.");
  }

  if (command === ".vote") {
    if (!game || game.phase !== "day") {
      return send(groupJid, "❌ التصويت ما محلولش دابا.");
    }

    const voter = game.players.find(p => p.jid === sender);

    if (!voter || !voter.alive) {
      return send(groupJid, "❌ غير اللاعبين اللي باقين حيين يقدرو يصوّتو.");
    }

    if (sender === game.silencedJid) {
      return send(groupJid, "🤐 نتا مسكّت اليوم، ما تقدرش تصوّت!");
    }

    const mentioned =
      msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];

    const targetJid = cleanJid(mentioned[0]);

    if (!targetJid) {
      return send(groupJid, "❌ صوّت بهاد الطريقة:\n.vote @user");
    }

    const target = game.players.find(p => p.jid === targetJid);

    if (!target || !target.alive) {
      return send(groupJid, "❌ هاد اللاعب ما داخلش ولا ديجا مات.");
    }

    if (targetJid === sender) {
      return send(groupJid, "❌ ما تقدرش تصوّت على راسك.");
    }

    game.votes.set(sender, targetJid);

    const votersCount = alivePlayers(game).filter(
      p => p.jid !== game.silencedJid
    ).length;

    await send(
      groupJid,
      `🗳️ ${mention(sender)} صوّت على ${mention(targetJid)}\nالتصويت: ${game.votes.size}/${votersCount}`,
      [sender, targetJid]
    );

    if (game.votes.size >= votersCount) {
      await resolveDay(game);
    }
  }
}

async function handlePrivateCommand(text, sender) {
  const args = text.trim().split(/\s+/);
  const command = args[0].toLowerCase();

  for (const game of games.values()) {
    const player = game.players.find(p => p.jid === sender);
    if (!player) continue;

    if (command === ".shoot" && game.phase === "hunter" && player.role === "hunter") {
      const target = getByChoice(game, args[1]);
      if (!target) return send(sender, "❌ ختار رقم صحيح من اللائحة.");

      clearTimeout(game.timer);
      game.phase = "resolving";

      await send(
        game.groupJid,
        `🏹 الصياد ضرب ${mention(target.jid)} قبل ما يموت!`,
        [target.jid]
      );

      await processDeaths(game, [target], game.afterHunter);
      return;
    }

    if (!player.alive) continue;
    if (game.phase !== "night") continue;

    if (command === ".love" && player.role === "cupid" && game.nightNumber === 1) {
      const list = alivePlayers(game);
      const first = list[parseInt(args[1]) - 1];
      const second = list[parseInt(args[2]) - 1];

      if (!first || !second || first.jid === second.jid) {
        return send(sender, "❌ ختار جوج أرقام مختلفين، مثال:\n.love 1 2");
      }

      first.lover = second.jid;
      second.lover = first.jid;
      game.nightActions.cupidDone = true;

      await send(
        sender,
        `💘 اخترتي ${number(first.jid)} و ${number(second.jid)} يكونو عشاق.`
      );

      await send(
        first.jid,
        `💘 نتا وليتي عاشق مع ${number(second.jid)}. إلا مات واحد فيكم، الثاني غادي يموت معاه.`
      );

      await send(
        second.jid,
        `💘 نتا وليتي عاشق مع ${number(first.jid)}. إلا مات واحد فيكم، الثاني غادي يموت معاه.`
      );

      return checkMainNightDone(game);
    }

    if (game.nightStage === "main") {
      if (command === ".kill" && player.role === "wolf_killer") {
        const target = getByChoice(game, args[1], sender);
        if (!target) return send(sender, "❌ ختار رقم صحيح من اللائحة.");

        game.nightActions.kill = target;
        await send(sender, `🐺 غادي تقتل ${number(target.jid)} الليلة.`);
        return checkMainNightDone(game);
      }

      if (command === ".silence" && player.role === "wolf_silencer") {
        const target = getByChoice(game, args[1], sender);
        if (!target) return send(sender, "❌ ختار رقم صحيح من اللائحة.");

        game.nightActions.silence = target;
        await send(
          sender,
          `🤐 غادي تسكّت ${number(target.jid)} غداً، ما غاديش يقدر يصوّت.`
        );
        return checkMainNightDone(game);
      }

      if (command === ".check" && player.role === "seer") {
        const target = getByChoice(game, args[1], sender);
        if (!target) return send(sender, "❌ ختار رقم صحيح من اللائحة.");

        game.nightActions.check = target;
        await send(
          sender,
          `🔮 ${number(target.jid)} الدور ديالو هو: ${roleName(target.role)}`
        );
        return checkMainNightDone(game);
      }

      if (command === ".protect" && player.role === "guard") {
        const target = getByChoice(game, args[1]);
        if (!target) return send(sender, "❌ ختار رقم صحيح من اللائحة.");

        game.nightActions.protect = target;
        await send(sender, `🛡️ غادي تحمي ${number(target.jid)} الليلة.`);
        return checkMainNightDone(game);
      }
    }

    if (game.nightStage === "witch" && player.role === "witch") {
      if (command === ".heal") {
        if (!game.witchHealPotion) {
          return send(sender, "❌ ما بقاتش عندك جرعة الحياة.");
        }

        if (!game.nightActions.kill) {
          return send(sender, "❌ ما كاينة حتى ضحية تحييها.");
        }

        game.witchHealPotion = false;
        game.nightActions.witchHeal = true;

        await send(sender, "🧪 استعملتي جرعة الحياة.");
        return resolveNight(game);
      }

      if (command === ".poison") {
        if (!game.witchPoisonPotion) {
          return send(sender, "❌ ما بقاتش عندك جرعة السم.");
        }

        const target = getByChoice(game, args[1], sender);
        if (!target) return send(sender, "❌ ختار رقم صحيح من اللائحة.");

        game.witchPoisonPotion = false;
        game.nightActions.witchPoison = target;

        await send(sender, `🧪 سممتي ${number(target.jid)}.`);
        return resolveNight(game);
      }

      if (command === ".skip") {
        await send(sender, "🧪 ما استعملتي حتى جرعة الليلة.");
        return resolveNight(game);
      }
    }

    break;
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

  sock.ev.on("messages.upsert", async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const remoteJid = msg.key.remoteJid;
    const isGroup = remoteJid.endsWith("@g.us");
    const sender = cleanJid(isGroup ? msg.key.participant : remoteJid);

    const text =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      "";

    if (!text.startsWith(".")) return;

    try {
      if (isGroup) {
        await handleGroupCommand(msg, text, sender, remoteJid);
      } else {
        await handlePrivateCommand(text, sender);
      }
    } catch (error) {
      console.error(error);
    }
  });
}

startBot();
