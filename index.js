const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, getAggregateVotesInPollMessage } = require("@whiskeysockets/baileys");
const pino = require("pino");
const fs = require("fs");
const path = require("path");

const PHONE_NUMBER = process.env.PHONE_NUMBER;
const AUTH_FOLDER = process.env.AUTH_FOLDER || "./auth";
if (!fs.existsSync(AUTH_FOLDER)) fs.mkdirSync(AUTH_FOLDER, { recursive: true });

let sock;
const games = new Map();
const pendingSelections = new Map();
const testSelections = new Map();

function cleanJid(jid) {
  if (!jid) return null;
  const [user, server] = jid.split("@");
  return `${user.split(":")[0]}@${server || "s.whatsapp.net"}`;
}
function number(jid) { return jid.split("@")[0]; }
function mention(jid) { return "@" + number(jid); }
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function alivePlayers(game) { return game.players.filter(p => p.alive); }
function isWolf(p) {
  return ["wolf_killer", "wolf_silencer", "wolf_drunk", "wolf_normal"].includes(p.role);
}
function roleName(role) {
  return {
    wolf_killer: "🐺 الذيب القاتل", wolf_silencer: "🤐 الذيب المسكّت",
    wolf_drunk: "🍺 الذيب السكران", wolf_normal: "🐺 ذيب عادي",
    seer: "🔮 عرّافة", guard: "🛡️ حارس", witch: "🧪 ساحرة",
    hunter: "🏹 صياد", cupid: "💘 كيوبيد", mayor: "👑 العمدة",
    elder: "👴 الشيخ", knight: "⚔️ الفارس", villager: "👨‍🌾 قروي"
  }[role];
}
function roleImage(role) {
  return role === "wolf_normal" ? "wolf_killer.jpg" : `${role}.jpg`;
}

const roleDescriptions = {
  wolf_killer: "🐺 *الذيب القاتل*\nأنت مع فريق الذياب. كل ليلة غادي تختار لاعب باش تقتلو.",
  wolf_silencer: "🤐 *الذيب المسكّت*\nأنت مع فريق الذياب. كل ليلة غادي تختار لاعب باش تسكّتو وما يقدرش يصوّت فالنهار اللي بعدو.",
  wolf_drunk: "🍺 *الذيب السكران*\nأنت مع فريق الذياب، ولكنك سكران. إلا مات القاتل ولا المسكّت، غادي تفيق وتاخد بلاصتو.",
  wolf_normal: "🐺 *ذيب عادي*\nأنت مع فريق الذياب. عاونهم فگروب الذياب وفالهضرة مع القرية.",
  seer: "🔮 *العرافة*\nكل ليلة تقدر تعرف الدور الحقيقي ديال لاعب واحد.",
  guard: "🛡️ *الحارس*\nكل ليلة اختار لاعب تحميه. تقدر تحمي راسك، ولكن ماشي نفس اللاعب جوج ليالي متابعين.",
  witch: "🧪 *الساحرة*\nعندك جرعة الحياة وجرعة الموت، وكل وحدة تستعمل غير مرة وحدة.",
  hunter: "🏹 *الصياد*\nإلا متّي ولا خرجوك بالتصويت، تقدر تضرب لاعب واحد معاك.",
  cupid: "💘 *كيوبيد*\nفأول ليلة اختار جوج عشاق. إلا مات واحد، الآخر يموت معاه.",
  mayor: "👑 *العمدة*\nالتصويت ديالك كيتحسب بجوج أصوات.",
  elder: "👴 *الشيخ*\nعندك جوج أرواح ضد الذياب، ولكن التصويت يقتلك مباشرة.",
  knight: "⚔️ *الفارس*\nإلا قتلوك الذياب، الذيب القاتل يموت معاك.",
  villager: "👨‍🌾 *قروي*\nما عندك حتى قدرة. حاول تعرف الذياب وتصوّت عليهم."
};

function buildRoles(count) {
  const wolfCount = count >= 18 ? 5 : count >= 15 ? 4 : 3;
  const roles = ["wolf_killer", "wolf_silencer", "wolf_drunk"];
  while (roles.length < wolfCount) roles.push("wolf_normal");
  roles.push("seer", "guard", "witch", "hunter", "cupid", "mayor", "elder", "knight");
  while (roles.length < count) roles.push("villager");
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
  const filePath = path.join(__dirname, "assets", fileName);
  if (!fs.existsSync(filePath)) return send(jid, caption, mentions);
  await sock.sendMessage(jid, { image: fs.readFileSync(filePath), caption, mentions });
}
function playerChoices(game, excludeJid = null) {
  return alivePlayers(game).filter(p => p.jid !== excludeJid).map(p => ({
    id: p.jid, title: p.name || number(p.jid), description: number(p.jid)
  }));
}
function clearPendingForPlayer(game, playerJid) {
  for (const [id, s] of pendingSelections) {
    if (s.gameGroupJid === game.groupJid && s.playerJid === playerJid) pendingSelections.delete(id);
  }
}
function clearPendingForGame(game) {
  for (const [id, s] of pendingSelections) {
    if (s.gameGroupJid === game.groupJid) pendingSelections.delete(id);
  }
}
async function sendChoice(player, game, action, title, description, choices, page = 0) {
  clearPendingForPlayer(game, player.jid);
  const start = page * 9;
  const rows = choices.slice(start, start + 9).map(c => ({
    title: c.title, description: c.description || "", rowId: c.id
  }));
  if (start + 9 < choices.length) rows.push({
    title: "➡️ شوف اللاعبين الآخرين", description: "باقي الاختيارات", rowId: "__next_page__"
  });
  const sent = await sock.sendMessage(player.jid, {
    listMessage: { title, description, buttonText: "اختار", listType: 1,
      sections: [{ title: "الاختيارات", rows }] }
  });
  pendingSelections.set(sent.key.id, {
    gameGroupJid: game.groupJid, playerJid: player.jid, action, title,
    description, choices, page, nightNumber: game.nightNumber
  });
    }
async function getMissingWolves(game) {
  if (!game.wolfGroupJid) return game.players.filter(isWolf);
  const meta = await sock.groupMetadata(game.wolfGroupJid);
  const inside = meta.participants.map(p => cleanJid(p.phoneNumber || p.id));
  return game.players.filter(p => isWolf(p) && !inside.includes(p.jid));
}

async function ensureWolfGroup(game) {
  const wolves = game.players.filter(isWolf);
  if (!game.wolfGroupJid) {
    for (let i = 1; i <= 3 && !game.wolfGroupJid; i++) {
      try {
        const group = await sock.groupCreate("🐺 شات الذياب", wolves.map(p => p.jid));
        game.wolfGroupJid = group.id;
      } catch (e) {
        console.log("Wolf group error:", e.message);
        if (i < 3) await new Promise(r => setTimeout(r, 2000));
      }
    }
  }
  if (!game.wolfGroupJid) {
    game.phase = "waiting_wolves";
    await send(game.groupJid, "❌ ما قدرتش نصاوب گروب الذياب.\nمول الطابلة يعاود بـ:\n.wolf retrywolves");
    return false;
  }

  let missing = [];
  try { missing = await getMissingWolves(game); } catch {}
  if (missing.length) {
    game.phase = "waiting_wolves";
    try {
      const code = await sock.groupInviteCode(game.wolfGroupJid);
      for (const wolf of missing) {
        await send(wolf.jid, `🐺 دخل لگروب الذياب من هنا:\nhttps://chat.whatsapp.com/${code}`);
      }
    } catch {}
    await send(game.groupJid, "⏳ باقي شي ذياب ما دخلوش.\nملي يدخلو كاملين، مول الطابلة يكتب:\n.wolf checkwolves");
    return false;
  }

  if (!game.wolfGroupAnnounced) {
    game.wolfGroupAnnounced = true;
    const list = wolves.map(p => `${mention(p.jid)} : ${roleName(p.role)}`).join("\n");
    await send(game.wolfGroupJid, `🐺 *مرحبا بكم أيها الذياب!*\n\n${list}`, wolves.map(p => p.jid));
  }
  return true;
}

async function deleteWolfGroup(game) {
  if (!game.wolfGroupJid) return;
  try {
    const meta = await sock.groupMetadata(game.wolfGroupJid);
    const bot = sock.user.id.split(":")[0].split("@")[0];
    const others = meta.participants.filter(p => !p.id.startsWith(bot)).map(p => p.id);
    await send(game.wolfGroupJid, "🏁 سالات اللعبة، غادي يتمحى هاد الگروب.");
    if (others.length) await sock.groupParticipantsUpdate(game.wolfGroupJid, others, "remove");
    await sock.groupLeave(game.wolfGroupJid);
  } catch (e) { console.log("Delete wolf group:", e.message); }
  game.wolfGroupJid = null;
}

function checkWin(game) {
  const alive = alivePlayers(game);
  if (alive.length === 2 && alive[0].lover === alive[1].jid) return "lovers";
  const wolves = alive.filter(isWolf).length;
  if (!wolves) return "villagers";
  if (wolves >= alive.length - wolves) return "wolves";
  return null;
}

async function endGame(game, winner) {
  clearTimeout(game.timer);
  clearPendingForGame(game);
  const title = winner === "wolves" ? "🐺 *ربحو الذياب!*" :
    winner === "lovers" ? "💘 *ربحو العشاق!*" : "🎉 *ربحو القرويين!*";
  const roles = game.players.map(p => `${mention(p.jid)} : ${roleName(p.role)}${p.alive ? "" : " 💀"}`).join("\n");
  await sendImage(game.groupJid, winner === "wolves" ? "wolves_win.jpg" : "villagers_win.jpg",
    `${title}\n\n📋 *الأدوار كانت:*\n${roles}`, game.players.map(p => p.jid));
  await deleteWolfGroup(game);
  games.delete(game.groupJid);
}

async function promoteWolves(game) {
  for (const role of ["wolf_killer", "wolf_silencer"]) {
    if (game.players.some(p => p.role === role && p.alive)) continue;
    const candidate = game.players.find(p => p.role === "wolf_drunk" && p.alive) ||
      game.players.find(p => p.role === "wolf_normal" && p.alive);
    if (!candidate) continue;
    const wasDrunk = candidate.role === "wolf_drunk";
    candidate.role = role;
    await sendImage(candidate.jid, roleImage(role),
      `${wasDrunk ? "🍺 *فقت من السكر!*" : "🐺 *تبدل الدور ديالك!*"}\nوليتي ${roleName(role)}.`);
    await send(game.groupJid, wasDrunk ?
      "🍺 *الذيب السكران فاق وخدا بلاصة واحد من الذياب!*" :
      "🐺 *واحد من الذياب خدا بلاصة ذيب آخر!*");
  }
}

async function finishAfterDeaths(game, after) {
  const winner = checkWin(game);
  if (winner) return endGame(game, winner);
  return after === "day" ? startDay(game) : startNight(game);
}

async function processDeaths(game, initialDead, after) {
  const deadMap = new Map();
  initialDead.filter(p => p && p.alive).forEach(p => deadMap.set(p.jid, p));
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of [...deadMap.values()]) {
      const lover = game.players.find(x => x.jid === p.lover && x.alive);
      if (lover && !deadMap.has(lover.jid)) { deadMap.set(lover.jid, lover); changed = true; }
    }
  }
  const dead = [...deadMap.values()];
  if (!dead.length) return finishAfterDeaths(game, after);

  dead.forEach(p => p.alive = false);
  if (game.wolfGroupJid) {
    const deadWolves = dead.filter(isWolf).map(p => p.jid);
    if (deadWolves.length) {
      try { await sock.groupParticipantsUpdate(game.wolfGroupJid, deadWolves, "remove"); } catch {}
    }
  }
  await sendImage(game.groupJid, "death.jpg",
    dead.map(p => `💀 مات ${mention(p.jid)}\nالدور ديالو: ${roleName(p.role)}`).join("\n\n"),
    dead.map(p => p.jid));
  await promoteWolves(game);

  const hunter = dead.find(p => p.role === "hunter" && !game.hunterUsed);
  if (hunter) {
    game.hunterUsed = true;
    game.phase = "hunter";
    game.afterHunter = after;
    await send(game.groupJid, `🏹 ${mention(hunter.jid)} كان الصياد! غادي يختار فالخاص شكون يضرب.`, [hunter.jid]);
    await sendChoice(hunter, game, "shoot", "🏹 الصياد", "اختار شكون تضرب معاك", playerChoices(game));
    clearTimeout(game.timer);
    game.timer = setTimeout(async () => {
      if (game.phase !== "hunter") return;
      clearPendingForPlayer(game, hunter.jid);
      await send(game.groupJid, "⏰ الصياد ما اختار حتى واحد.");
      finishAfterDeaths(game, after);
    }, 30000);
    return;
  }
  return finishAfterDeaths(game, after);
      }
async function startNight(game) {
  clearPendingForGame(game);
  game.phase = "night";
  game.nightStage = "main";
  game.nightNumber++;
  game.silencedJid = null;
  game.cupidFirstJid = null;
  game.nightActions = { kill: null, silence: null, check: null, protect: null,
    cupidDone: game.nightNumber > 1, witchHeal: false, witchPoison: null };

  await sendImage(game.groupJid, "night.jpg",
    `🌙 *الليلة ${game.nightNumber}*\nطاح الليل على القرية...\nالأدوار الخاصة تشوف الخاص.`);
  if (game.wolfGroupJid) await send(game.wolfGroupJid,
    `🌙 *الليلة ${game.nightNumber}*\nاتفقو هنا، وكل واحد يختار من اللائحة فالخاص.`);

  for (const p of alivePlayers(game)) {
    if (p.role === "wolf_killer") await sendChoice(p, game, "kill", "🐺 الذيب القاتل", "اختار شكون تقتل", playerChoices(game, p.jid));
    if (p.role === "wolf_silencer") await sendChoice(p, game, "silence", "🤐 الذيب المسكّت", "اختار شكون تسكّت غداً", playerChoices(game, p.jid));
    if (p.role === "wolf_drunk") await send(p.jid, "🍺 نتا سكران دابا... إلا مات القاتل ولا المسكّت غادي تفيق.");
    if (p.role === "wolf_normal") await send(p.jid, "🐺 هضر مع الذياب فالگروب ديالهم واتفقو على الضحية.");
    if (p.role === "seer") await sendChoice(p, game, "check", "🔮 العرافة", "اختار شكون تعرف الدور ديالو", playerChoices(game, p.jid));
    if (p.role === "guard") await sendChoice(p, game, "protect", "🛡️ الحارس", "اختار شكون تحمي",
      playerChoices(game).filter(c => c.id !== game.lastProtectedJid));
    if (p.role === "cupid" && game.nightNumber === 1)
      await sendChoice(p, game, "cupid_first", "💘 كيوبيد", "اختار العاشق الأول", playerChoices(game));
  }
  clearTimeout(game.timer);
  game.timer = setTimeout(() => startWitchStage(game), 60000);
}

async function checkMainNightDone(game) {
  if (game.phase !== "night" || game.nightStage !== "main") return;
  const alive = alivePlayers(game), a = game.nightActions;
  const done = (!alive.some(p => p.role === "wolf_killer") || a.kill) &&
    (!alive.some(p => p.role === "wolf_silencer") || a.silence) &&
    (!alive.some(p => p.role === "seer") || a.check) &&
    (!alive.some(p => p.role === "guard") || a.protect) && a.cupidDone;
  if (done) { clearTimeout(game.timer); await startWitchStage(game); }
}

async function startWitchStage(game) {
  if (game.phase !== "night" || game.nightStage !== "main") return;
  clearPendingForGame(game);
  game.nightStage = "witch";
  const witch = alivePlayers(game).find(p => p.role === "witch");
  if (!witch || (!game.witchHealPotion && !game.witchPoisonPotion)) return resolveNight(game);

  const victim = game.nightActions.kill;
  const choices = [];
  if (game.witchHealPotion && victim) choices.push({ id: "heal", title: "💚 ننقذ الضحية", description: victim.name || number(victim.jid) });
  if (game.witchPoisonPotion) choices.push({ id: "poison", title: "☠️ نقتل لاعب آخر", description: "جرعة الموت" });
  choices.push({ id: "skip", title: "⏭️ ما ندير والو", description: "نحتافظ بالجرعات" });

  await sendChoice(witch, game, "witch_action", "🧪 الساحرة",
    victim ? `الذياب هجمو على ${victim.name || number(victim.jid)}. شنو بغيتي تديري؟` : "حتى واحد ما غادي يموت بهجوم الذياب.",
    choices);
  clearTimeout(game.timer);
  game.timer = setTimeout(() => resolveNight(game), 45000);
}

async function resolveNight(game) {
  if (game.phase !== "night") return;
  game.phase = "resolving";
  game.nightStage = null;
  clearTimeout(game.timer);
  clearPendingForGame(game);

  const dead = [], a = game.nightActions;
  const succeeded = a.kill && a.kill.jid !== a.protect?.jid && !a.witchHeal;
  if (succeeded) {
    if (a.kill.role === "elder" && a.kill.elderLives > 1) {
      a.kill.elderLives--;
      await send(game.groupJid, "👴 الذياب هجمو على الشيخ، ولكن باقي عندو روح وحدة ونجا!");
    } else {
      dead.push(a.kill);
      if (a.kill.role === "knight") {
        const killer = alivePlayers(game).find(p => p.role === "wolf_killer");
        if (killer) {
          dead.push(killer);
          await send(game.groupJid, "⚔️ الذياب قتلو الفارس، ولكن الفارس ضرب الذيب القاتل معاه!");
        }
      }
    }
  }
  if (a.witchPoison && !dead.includes(a.witchPoison)) dead.push(a.witchPoison);
  game.silencedJid = a.silence?.jid || null;

  await sendImage(game.groupJid, "day.jpg", "☀️ *طلع النهار!*");
  if (!dead.length) {
    await send(game.groupJid, "😴 دازت الليلة بلا حتى ضحية.");
    return finishAfterDeaths(game, "day");
  }
  return processDeaths(game, dead, "day");
}

async function startDay(game) {
  clearPendingForGame(game);
  game.phase = "discussion";
  game.votes = new Map();
  game.polls = [];
  game.votesByPoll = new Map();
  game.latestVotePoll = new Map();
  clearTimeout(game.timer);

  const silenced = game.players.find(p => p.jid === game.silencedJid && p.alive);
  if (silenced) await send(game.groupJid, `🤐 ${mention(silenced.jid)} تسكّت! ما يقدرش يصوّت اليوم.`, [silenced.jid]);
  else game.silencedJid = null;

  await send(game.groupJid,
    `💬 *وقت الهضرة!*\nناقشو على خاطركم.\n\n${playerList(game, true)}\n\nملي تساليو، مول الطابلة يكتب:\n.wolf vote`,
    alivePlayers(game).map(p => p.jid));
}

async function startVoting(game) {
  clearPendingForGame(game);
  game.phase = "day";
  game.votes = new Map();
  game.polls = [];
  game.votesByPoll = new Map();
  game.latestVotePoll = new Map();

  const alive = alivePlayers(game), chunks = [];
  for (let i = 0; i < alive.length; i += 10) chunks.push(alive.slice(i, i + 10));

  await sendImage(game.groupJid, "vote.jpg",
    `🗳️ *بدا وقت التصويت!*\nعندكم 90 ثانية.${chunks.length > 1 ? "\nالتصويت مقسم على جوج Polls، صوّت غير فواحد." : ""}`);

  for (let i = 0; i < chunks.length; i++) {
    const optionsMap = new Map();
    const values = chunks[i].map(p => {
      const label = `${p.name || number(p.jid)} (${number(p.jid)})`;
      optionsMap.set(label, p.jid);
      return label;
    });
    const pollMsg = await sock.sendMessage(game.groupJid, {
      poll: { name: chunks.length > 1 ? `🗳️ شكون غادي يخرج اليوم؟ ${i + 1}/${chunks.length}` : "🗳️ شكون غادي يخرج اليوم؟",
        values, selectableCount: 1 }
    });
    game.polls.push({ id: pollMsg.key.id, message: pollMsg.message, options: optionsMap });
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
  if (!game.votes.size) {
    await send(game.groupJid, "🤷 حتى واحد ما صوّت، حتى واحد ما خرج.");
    return startNight(game);
  }
  const counts = new Map();
  for (const [voterJid, targetJid] of game.votes) {
    const voter = game.players.find(p => p.jid === voterJid);
    counts.set(targetJid, (counts.get(targetJid) || 0) + (voter?.role === "mayor" ? 2 : 1));
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  if (sorted.filter(x => x[1] === sorted[0][1]).length > 1) {
    await send(game.groupJid, "⚖️ تعادل فالتصويت! حتى واحد ما خرج.");
    return startNight(game);
  }
  const eliminated = game.players.find(p => p.jid === sorted[0][0]);
  await send(game.groupJid, `🚪 القرية خرّجات ${mention(eliminated.jid)} بـ ${sorted[0][1]} صوت.`, [eliminated.jid]);
  return processDeaths(game, [eliminated], "night");
             }
async function handleChoice(selection, selectedId, sender) {
  const game = games.get(selection.gameGroupJid);
  if (!game) return;
  const player = game.players.find(p => p.jid === sender);
  if (!player) return;

  if (selectedId === "__next_page__") {
    return sendChoice(player, game, selection.action, selection.title,
      selection.description, selection.choices, selection.page + 1);
  }
  if (selection.action !== "shoot" && selection.nightNumber !== game.nightNumber) return;
  const target = game.players.find(p => p.jid === selectedId);
  const a = game.nightActions;

  if (game.phase === "night" && game.nightStage === "main") {
    if (selection.action === "kill" && target?.alive) {
      a.kill = target; await send(sender, `🐺 اخترتي تقتل ${target.name || number(target.jid)}.`);
    } else if (selection.action === "silence" && target?.alive) {
      a.silence = target; await send(sender, `🤐 اخترتي تسكّت ${target.name || number(target.jid)}.`);
    } else if (selection.action === "check" && target?.alive) {
      a.check = target; await send(sender, `🔮 ${target.name || number(target.jid)} هو: ${roleName(target.role)}`);
    } else if (selection.action === "protect" && target?.alive && target.jid !== game.lastProtectedJid) {
      a.protect = target; game.lastProtectedJid = target.jid;
      await send(sender, `🛡️ اخترتي تحمي ${target.name || number(target.jid)}.`);
    } else if (selection.action === "cupid_first" && target?.alive) {
      game.cupidFirstJid = target.jid;
      return sendChoice(player, game, "cupid_second", "💘 كيوبيد", "اختار العاشق الثاني", playerChoices(game, target.jid));
    } else if (selection.action === "cupid_second" && target?.alive) {
      const first = game.players.find(p => p.jid === game.cupidFirstJid);
      if (!first) return;
      first.lover = target.jid; target.lover = first.jid; a.cupidDone = true;
      await send(sender, "💘 تسجلو العشاق.");
      await send(first.jid, `💘 وليتي عاشق مع ${target.name || number(target.jid)}.`);
      await send(target.jid, `💘 وليتي عاشق مع ${first.name || number(first.jid)}.`);
    } else return;
    return checkMainNightDone(game);
  }

  if (game.phase === "night" && game.nightStage === "witch") {
    if (selection.action === "witch_action" && selectedId === "heal" && game.witchHealPotion && a.kill) {
      game.witchHealPotion = false; a.witchHeal = true;
      await send(sender, "💚 استعملتي جرعة الحياة.");
      return resolveNight(game);
    }
    if (selection.action === "witch_action" && selectedId === "poison" && game.witchPoisonPotion) {
      return sendChoice(player, game, "witch_poison", "☠️ جرعة الموت", "اختار شكون تقتل", playerChoices(game, sender));
    }
    if (selection.action === "witch_poison" && target?.alive) {
      game.witchPoisonPotion = false; a.witchPoison = target;
      await send(sender, `☠️ اخترتي تقتل ${target.name || number(target.jid)}.`);
      return resolveNight(game);
    }
    if (selection.action === "witch_action") {
      await send(sender, "⏭️ ما استعملتي حتى جرعة.");
      return resolveNight(game);
    }
  }

  if (selection.action === "shoot" && game.phase === "hunter" && target?.alive) {
    clearTimeout(game.timer);
    game.phase = "resolving";
    await send(game.groupJid, `🏹 الصياد ضرب ${mention(target.jid)}!`, [target.jid]);
    return processDeaths(game, [target], game.afterHunter);
  }
}

async function sendTestChoice(sender, page = 0) {
  const all = Array.from({ length: 20 }, (_, i) => ({
    id: `test_player_${i + 1}`, title: `لاعب تجريبي ${i + 1}`, description: `رقم اللاعب: ${i + 1}`
  }));
  const start = page * 9;
  const rows = all.slice(start, start + 9).map(c => ({ title: c.title, description: c.description, rowId: c.id }));
  if (start + 9 < all.length) rows.push({ title: "➡️ شوف اللاعبين الآخرين", description: "باقي الاختيارات", rowId: "__next_page__" });
  const sent = await sock.sendMessage(sender, {
    listMessage: { title: "🧪 اختبار الاختيارات", description: "برك على سمية أي لاعب", buttonText: "اختار",
      listType: 1, sections: [{ title: "اللاعبين", rows }] }
  });
  testSelections.set(sent.key.id, { playerJid: sender, page });
}

async function testBot(sender, groupJid) {
  await send(groupJid, "🧪 *بدا اختبار البوت...*");
  let created = false;
  try {
    const group = await sock.groupCreate("🐺 اختبار گروب الذياب", [sender]);
    created = true;
    await send(group.id, "✅ نجح إنشاء گروب الذياب التجريبي.");
  } catch (e) { console.log("Test wolf group:", e.message); }

  await sendImage(sender, "wolf_killer.jpg", `🧪 *اختبار الدور*\n\n${roleDescriptions.wolf_killer}`);
  await sendTestChoice(sender);
  for (let part = 0; part < 2; part++) {
    await sock.sendMessage(groupJid, { poll: {
      name: `🧪 اختبار التصويت ${part + 1}/2`,
      values: Array.from({ length: 10 }, (_, i) => `لاعب تجريبي ${part * 10 + i + 1}`),
      selectableCount: 1
    }});
  }
  await send(groupJid, created ? "✅ *سالا الاختبار الأساسي*" : "⚠️ *سالا الاختبار، ولكن إنشاء گروب الذياب فشل*");
}

async function handleGroupCommand(msg, text, sender, groupJid) {
  const args = text.trim().split(/\s+/);
  if (args[0].toLowerCase() !== ".wolf") return;
  const sub = args[1]?.toLowerCase();
  const game = games.get(groupJid);

  if (sub === "test") return testBot(sender, groupJid);

  if (sub === "create") {
    if (game) return send(groupJid, "❌ ديجا كاينة طابلة محلولة فهاد الگروب.");
    games.set(groupJid, {
      groupJid, wolfGroupJid: null, wolfGroupAnnounced: false, host: sender, phase: "lobby",
      players: [{ jid: sender, name: msg.pushName || number(sender), role: null, alive: true, lover: null, elderLives: 2 }],
      votes: new Map(), polls: [], votesByPoll: new Map(), latestVotePoll: new Map(),
      nightActions: {}, nightStage: null, nightNumber: 0, silencedJid: null,
      lastProtectedJid: null, cupidFirstJid: null, witchHealPotion: true,
      witchPoisonPotion: true, hunterUsed: false, afterHunter: null, timer: null
    });
    return send(groupJid, `🐺 *تحلّات طابلة شفتي الذيب!*\nمول الطابلة: ${mention(sender)}\nباش تدخل كتب:\n.wolf join\n\nخاص على الأقل 12 لاعب، والحد 20.`, [sender]);
  }

  if (sub === "join") {
    if (!game || game.phase !== "lobby") return send(groupJid, "❌ ما كاينة حتى طابلة محلولة.");
    if (game.players.some(p => p.jid === sender)) return send(groupJid, "❌ نتا ديجا داخل.");
    if (game.players.length >= 20) return send(groupJid, "❌ الطابلة عامرة.");
    game.players.push({ jid: sender, name: msg.pushName || number(sender), role: null, alive: true, lover: null, elderLives: 2 });
    return send(groupJid, `✅ دخل ${mention(sender)}\n👥 ${game.players.length}/20\n\n${playerList(game)}`, game.players.map(p => p.jid));
  }

  if (sub === "start") {
    if (!game || game.phase !== "lobby") return send(groupJid, "❌ ما كاينة حتى طابلة محلولة.");
    if (game.host !== sender) return send(groupJid, "❌ غير مول الطابلة يقدر يبدا.");
    if (game.players.length < 12) return send(groupJid, `❌ خاص على الأقل 12 لاعب. دابا كاينين ${game.players.length}.`);
    const roles = buildRoles(game.players.length);
    game.players.forEach((p, i) => { p.role = roles[i]; p.alive = true; p.lover = null; p.elderLives = 2; });
    await send(groupJid, `🎮 *بدات اللعبة!*\nصيفطت لكل لاعب الدور ديالو فالخاص.\n\n${playerList(game)}`, game.players.map(p => p.jid));
    for (const p of game.players) {
      await sendImage(p.jid, roleImage(p.role), `🎭 *الدور ديالك*\n\n${roleDescriptions[p.role]}\n\n🤫 ما تقولو لحتى واحد!`);
    }
    if (await ensureWolfGroup(game)) await startNight(game);
    return;
  }

  if (sub === "checkwolves" || sub === "retrywolves") {
    if (!game || game.phase !== "waiting_wolves") return send(groupJid, "❌ اللعبة ما كتسناش الذياب دابا.");
    if (game.host !== sender) return send(groupJid, "❌ غير مول الطابلة.");
    if (await ensureWolfGroup(game)) {
      await send(groupJid, "✅ الذياب كاملين دخلو. غادي تبدا اللعبة.");
      await startNight(game);
    }
    return;
  }

  if (sub === "vote") {
    if (!game || game.phase !== "discussion") return send(groupJid, "❌ ما كايناش هضرة محلولة دابا.");
    if (game.host !== sender) return send(groupJid, "❌ غير مول الطابلة يقدر يبدا التصويت.");
    return startVoting(game);
  }

  if (sub === "cancel") {
    if (!game) return send(groupJid, "❌ ما كاينة حتى لعبة.");
    if (game.host !== sender) return send(groupJid, "❌ غير مول الطابلة يقدر يلغي.");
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
  sock = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }), printQRInTerminal: false });

  if (!sock.authState.creds.registered) {
    if (!PHONE_NUMBER) console.log("خاصك تحط PHONE_NUMBER فـ Railway Variables");
    else setTimeout(async () => {
      try { console.log("PAIRING CODE:", await sock.requestPairingCode(PHONE_NUMBER.replace(/\D/g, ""))); }
      catch (e) { console.log("Pairing error:", e.message); }
    }, 3000);
  }

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, lastDisconnect }) => {
    if (connection === "open") console.log("WhatsApp Bot connected!");
    if (connection === "close") {
      const status = lastDisconnect?.error?.output?.statusCode;
      console.log("Connection closed:", status);
      if (status !== DisconnectReason.loggedOut) setTimeout(startBot, 3000);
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
        const results = getAggregateVotesInPollMessage({ message: poll.message, pollUpdates: update.update.pollUpdates });
        const pollVotes = new Map();
        for (const result of results) {
          const targetJid = poll.options.get(result.name);
          if (!targetJid) continue;
          for (const raw of result.voters) {
            const voterJid = cleanJid(raw);
            const voter = game.players.find(p => p.jid === voterJid);
            if (!voter?.alive || voterJid === game.silencedJid || voterJid === targetJid) continue;
            pollVotes.set(voterJid, targetJid);
            game.latestVotePoll.set(voterJid, poll.id);
          }
        }
        game.votesByPoll.set(poll.id, pollVotes);
        game.votes = new Map();
        for (const [pollId, votes] of game.votesByPoll) {
          for (const [voterJid, targetJid] of votes) {
            if (game.latestVotePoll.get(voterJid) === pollId) game.votes.set(voterJid, targetJid);
          }
        }
        const voters = alivePlayers(game).filter(p => p.jid !== game.silencedJid).length;
        if (game.votes.size >= voters) await resolveDay(game);
      } catch (e) { console.log("Poll vote error:", e.message); }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;
    const remoteJid = msg.key.remoteJid;
    const isGroup = remoteJid.endsWith("@g.us");
    const sender = cleanJid(isGroup ? msg.key.participantPn || msg.key.participant : msg.key.remoteJidAlt || remoteJid);
    try {
      const selectedId = msg.message.listResponseMessage?.singleSelectReply?.selectedRowId;
      const repliedId = msg.message.listResponseMessage?.contextInfo?.stanzaId;
      if (selectedId && repliedId) {
        const test = testSelections.get(repliedId);
        if (test?.playerJid === sender) {
          testSelections.delete(repliedId);
          if (selectedId === "__next_page__") await sendTestChoice(sender, test.page + 1);
          else await send(sender, `✅ *نجح اختبار الاختيار!*\nاخترتي: لاعب تجريبي ${selectedId.replace("test_player_", "")}`);
          return;
        }
        const selection = pendingSelections.get(repliedId);
        if (selection?.playerJid === sender) {
          pendingSelections.delete(repliedId);
          await handleChoice(selection, selectedId, sender);
        }
        return;
      }
      const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
      if (isGroup && text.startsWith(".")) await handleGroupCommand(msg, text, sender, remoteJid);
    } catch (e) { console.error(e); }
  });
}

startBot();
