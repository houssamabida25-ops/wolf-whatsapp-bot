const fs = require("fs");
const path = require("path");
const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder
} = require("discord.js");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMembers
  ],
  partials: [Partials.Channel]
});

const PREFIX = ".";
const games = new Map();
const WOLF_ROLES = ["WOLF", "SILENCER", "DRUNK"];

const ROLES = {
  WOLF: ["الذئب القاتل", "🐺", "wolf.png", "أنت ذئب! كل ليلة اختر ضحية مع باقي الذئاب."],
  SILENCER: ["الذئب المسكّت", "🤐", "silencer.png", "أنت ذئب! كل ليلة اختر لاعباً لإسكاته في اليوم الموالي."],
  DRUNK: ["الذئب السكران", "🍺", "drunk.png", "أنت ذئب! كل ليلة اختر لاعباً لتعطيل قدرته."],
  SEER: ["العرافة", "🔮", "seer.png", "كل ليلة اكشف دور لاعب واحد."],
  GUARD: ["الحارس", "🛡️", "guard.png", "كل ليلة احمِ لاعباً من هجوم الذئاب."],
  WITCH: ["الساحرة", "🧙‍♀️", "witch.png", "عندك جرعة إنقاذ وجرعة قتل، كل واحدة مرة واحدة."],
  HUNTER: ["الصياد", "🏹", "hunter.png", "عند موتك اختر لاعباً ليأخذك معه."],
  CUPID: ["كيوبيد", "💘", "cupid.png", "في أول ليلة اختر عاشقين. إذا مات أحدهما يموت الآخر."],
  MAYOR: ["العمدة", "👑", "mayor.png", "صوتك في التصويت يساوي صوتين."],
  ELDER: ["الشيخ", "👴", "elder.png", "تنجو من أول هجوم للذئاب."],
  KNIGHT: ["الفارس", "⚔️", "knight.png", "إذا قتلك الذئاب، يموت أول ذئب حي معك."],
  VILLAGER: ["القروي", "🧑‍🌾", "villager.png", "اكتشف الذئاب وصوّت ضدهم في النهار."]
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const shuffle = a => [...a].sort(() => Math.random() - 0.5);
const alive = g => g.players.filter(p => p.alive);
const wolves = g => alive(g).filter(p => WOLF_ROLES.includes(p.role));
const findPlayer = (g, id) => g.players.find(p => p.id === id);
const nameOf = (g, id) => findPlayer(g, id)?.name || "لاعب مجهول";

function roleFile(role) {
  const file = path.join(__dirname, "assets", ROLES[role][2]);
  return fs.existsSync(file)
    ? new AttachmentBuilder(file, { name: ROLES[role][2] })
    : null;
}

async function send(channel, text) {
  return channel.send(text).catch(() => null);
}

async function dm(userId, content) {
  const user = await client.users.fetch(userId).catch(() => null);
  if (!user) return null;
  return user.send(content).catch(() => null);
}

async function askSelect(userId, title, targets, allowSkip = false, time = 60000) {
  const user = await client.users.fetch(userId).catch(() => null);
  if (!user) return null;

  const options = targets.slice(0, 24).map(p => ({
    label: p.name.slice(0, 100),
    value: p.id
  }));

  if (allowSkip) options.push({ label: "تخطي", value: "skip" });
  if (!options.length) return null;

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`select_${Date.now()}_${Math.random()}`)
    .setPlaceholder("اختر لاعباً")
    .addOptions(options);

  const msg = await user.send({
    content: title,
    components: [new ActionRowBuilder().addComponents(menu)]
  }).catch(() => null);

  if (!msg) return null;

  try {
    const interaction = await msg.awaitMessageComponent({
      filter: i => i.user.id === userId,
      time
    });
    const value = interaction.values[0];
    await interaction.update({
      content: value === "skip" ? "✅ تم التخطي." : "✅ تم تسجيل اختيارك.",
      components: []
    }).catch(() => {});
    return value === "skip" ? null : value;
  } catch {
    await msg.edit({ content: "⏰ سالا الوقت.", components: [] }).catch(() => {});
    return null;
  }
}

function makeRoles(count) {
  let roles;
  if (count <= 6) roles = ["WOLF", "SEER", "GUARD", "WITCH"];
  else if (count <= 8) roles = ["WOLF", "SILENCER", "SEER", "GUARD", "WITCH", "HUNTER"];
  else if (count <= 11) roles = ["WOLF", "SILENCER", "DRUNK", "SEER", "GUARD", "WITCH", "HUNTER", "CUPID", "MAYOR"];
  else roles = ["WOLF", "WOLF", "SILENCER", "DRUNK", "SEER", "GUARD", "WITCH", "HUNTER", "CUPID", "MAYOR", "ELDER", "KNIGHT"];

  while (roles.length < count) roles.push("VILLAGER");
  return shuffle(roles.slice(0, count));
}

function checkWin(game) {
  const a = alive(game);
  const w = wolves(game).length;

  if (a.length === 2 && game.lovers.length === 2 &&
      a.every(p => game.lovers.includes(p.id))) {
    return "💘 **فاز العاشقان!** بقيا وحدهما في القرية.";
  }
  if (w === 0) return "🎉 **فاز القرويون!** تم القضاء على جميع الذئاب.";
  if (w >= a.length - w) return "🐺 **فازت الذئاب!** سيطرت الذئاب على القرية.";
  return null;
}

async function finishGame(game, text) {
  game.phase = "ended";
  const rolesText = game.players
    .map(p => `${p.alive ? "✅" : "💀"} **${p.name}** — ${ROLES[p.role][1]} ${ROLES[p.role][0]}`)
    .join("\n");

  await send(game.channel, `${text}\n\n📜 **الأدوار:**\n${rolesText}`);
  games.delete(game.channel.id);
}

async function processDeaths(game, deaths) {
  const queue = [...deaths];
  const announced = new Set();

  while (queue.length) {
    const death = queue.shift();
    const player = findPlayer(game, death.id);
    if (!player || !player.alive) continue;

    player.alive = false;

    if (!announced.has(player.id)) {
      announced.add(player.id);
      await send(
        game.channel,
        `💀 **${player.name}** مات! ${death.reason}\nدوره كان: ${ROLES[player.role][1]} **${ROLES[player.role][0]}**`
      );
    }

    if (game.lovers.includes(player.id)) {
      const loverId = game.lovers.find(id => id !== player.id);
      const lover = findPlayer(game, loverId);
      if (lover?.alive) {
        queue.push({ id: lover.id, reason: "مات حزناً على حبيبه 💔" });
      }
    }

    if (player.role === "KNIGHT" && death.byWolves) {
      const wolf = wolves(game)[0];
      if (wolf) queue.push({ id: wolf.id, reason: "قتله الفارس بسيفه المسموم ⚔️" });
    }

    if (player.role === "HUNTER") {
      const targets = alive(game);
      if (targets.length) {
        await send(game.channel, `🏹 **${player.name}** هو الصياد! يختار الآن من سيأخذ معه...`);
        const targetId = await askSelect(
          player.id,
          "🏹 أنت الصياد! اختر لاعباً ليأخذك معه:",
          targets,
          true
        );
        if (targetId) queue.push({ id: targetId, reason: "أخذه الصياد معه 🏹" });
      }
    }
  }
}

async function nightPhase(game) {
  game.phase = "night";
  game.day++;

  for (const p of game.players) {
    p.silenced = false;
    p.drunk = false;
  }

  await send(game.channel, `🌙 **الليلة ${game.day}**\nالقرية نائمة... أصحاب القدرات يختارون في الخاص.`);

  if (game.day === 1) {
    const cupid = alive(game).find(p => p.role === "CUPID");
    if (cupid) {
      const first = await askSelect(cupid.id, "💘 اختر العاشق الأول:", alive(game));
      const secondTargets = alive(game).filter(p => p.id !== first);
      const second = first
        ? await askSelect(cupid.id, "💘 اختر العاشق الثاني:", secondTargets)
        : null;

      if (first && second) {
        game.lovers = [first, second];
        await dm(first, `💘 أنت عاشق! حبيبك هو **${nameOf(game, second)}**. إذا مات أحدكما يموت الآخر.`);
        await dm(second, `💘 أنت عاشق! حبيبك هو **${nameOf(game, first)}**. إذا مات أحدكما يموت الآخر.`);
      }
    }
  }

  const wolfList = wolves(game);
  const wolfTargets = alive(game).filter(p => !WOLF_ROLES.includes(p.role));

  const wolfVotes = await Promise.all(
    wolfList.map(w => askSelect(w.id, "🐺 اختر ضحية الليلة:", wolfTargets))
  );

  const voteCount = {};
  for (const id of wolfVotes.filter(Boolean)) {
    voteCount[id] = (voteCount[id] || 0) + 1;
  }

  let victimId = Object.entries(voteCount)
    .sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  const silencer = alive(game).find(p => p.role === "SILENCER");
  if (silencer) {
    const targetId = await askSelect(
      silencer.id,
      "🤐 اختر لاعباً لإسكاته غداً:",
      alive(game).filter(p => p.id !== silencer.id),
      true
    );
    if (targetId) findPlayer(game, targetId).silenced = true;
  }

  const drunkWolf = alive(game).find(p => p.role === "DRUNK");
  if (drunkWolf) {
    const targetId = await askSelect(
      drunkWolf.id,
      "🍺 اختر لاعباً لتعطيل قدرته الليلة:",
      alive(game).filter(p => !WOLF_ROLES.includes(p.role)),
      true
    );
    if (targetId) findPlayer(game, targetId).drunk = true;
  }

  const seer = alive(game).find(p => p.role === "SEER");
  if (seer && !seer.drunk) {
    const targetId = await askSelect(
      seer.id,
      "🔮 اختر لاعباً لكشف دوره:",
      alive(game).filter(p => p.id !== seer.id),
      true
    );
    if (targetId) {
      const target = findPlayer(game, targetId);
      await dm(seer.id, `🔮 دور **${target.name}** هو: ${ROLES[target.role][1]} **${ROLES[target.role][0]}**`);
    }
  } else if (seer?.drunk) {
    await dm(seer.id, "🍺 تم تعطيل قدرتك الليلة!");
  }

  const guard = alive(game).find(p => p.role === "GUARD");
  let protectedId = null;

  if (guard && !guard.drunk) {
    protectedId = await askSelect(
      guard.id,
      "🛡️ اختر لاعباً لحمايته الليلة:",
      alive(game).filter(p => p.id !== game.lastProtected),
      true
    );
    game.lastProtected = protectedId;
  } else if (guard?.drunk) {
    await dm(guard.id, "🍺 تم تعطيل قدرتك الليلة!");
  }

  const witch = alive(game).find(p => p.role === "WITCH");
  let witchKillId = null;

  if (witch && !witch.drunk) {
    if (victimId && !game.witchSaveUsed) {
      const save = await askSelect(
        witch.id,
        `🧙‍♀️ الذئاب هاجمت **${nameOf(game, victimId)}**. هل تريدين إنقاذه؟`,
        [
          { id: "yes", name: "نعم، استعملي جرعة الإنقاذ" },
          { id: "no", name: "لا" }
        ]
      );

      if (save === "yes") {
        game.witchSaveUsed = true;
        victimId = null;
      }
    }

    if (!game.witchKillUsed) {
      witchKillId = await askSelect(
        witch.id,
        "🧙‍♀️ هل تريدين استعمال جرعة القتل؟ اختاري ضحية أو تخطي:",
        alive(game).filter(p => p.id !== witch.id),
        true
      );
      if (witchKillId) game.witchKillUsed = true;
    }
  } else if (witch?.drunk) {
    await dm(witch.id, "🍺 تم تعطيل قدرتك الليلة!");
  }

  const deaths = [];

  if (victimId && victimId !== protectedId) {
    const victim = findPlayer(game, victimId);
    if (victim.role === "ELDER" && !victim.elderUsed) {
      victim.elderUsed = true;
      await dm(victim.id, "👴 نجوت من هجوم الذئاب بفضل خبرتك!");
    } else {
      deaths.push({ id: victimId, reason: "قتلته الذئاب 🐺", byWolves: true });
    }
  }

  if (witchKillId && witchKillId !== victimId) {
    deaths.push({ id: witchKillId, reason: "قتلته الساحرة 🧙‍♀️" });
  }

  await send(game.channel, "☀️ **طلع النهار!**");
  if (!deaths.length) {
    await send(game.channel, "🎉 لم يمت أحد هذه الليلة!");
  } else {
    await processDeaths(game, deaths);
  }

  const winner = checkWin(game);
  if (winner) return finishGame(game, winner);

  return dayPhase(game);
}

async function dayPhase(game) {
  game.phase = "day";

  const silenced = alive(game).find(p => p.silenced);
  if (silenced) {
    await send(game.channel, `🤐 **${silenced.name}** مسكّت اليوم ولا يستطيع الكلام.`);
  }

  await send(
    game.channel,
    `🗣️ **وقت النقاش: دقيقة واحدة.**\nاللاعبون الأحياء:\n${alive(game).map(p => `• ${p.name}`).join("\n")}`
  );

  await sleep(60000);
  if (!games.has(game.channel.id)) return;

  await send(game.channel, "🗳️ **بدأ التصويت!** كل لاعب سيصوّت في الخاص. عندكم دقيقة.");

  const votes = await Promise.all(
    alive(game).map(async voter => {
      const targetId = await askSelect(
        voter.id,
        "🗳️ صوّت ضد اللاعب الذي تظن أنه ذئب:",
        alive(game).filter(p => p.id !== voter.id),
        true
      );
      return { voter, targetId };
    })
  );

  const count = {};
  for (const { voter, targetId } of votes) {
    if (!targetId) continue;
    const weight = voter.role === "MAYOR" ? 2 : 1;
    count[targetId] = (count[targetId] || 0) + weight;
  }

  const sorted = Object.entries(count).sort((a, b) => b[1] - a[1]);

  if (!sorted.length || (sorted[1] && sorted[0][1] === sorted[1][1])) {
    await send(game.channel, "⚖️ تعادل أو لا أصوات! لن يُعدم أحد اليوم.");
  } else {
    const [targetId, total] = sorted[0];
    await send(game.channel, `🗳️ القرية صوّتت ضد **${nameOf(game, targetId)}** بـ **${total}** صوت.`);
    await processDeaths(game, [{ id: targetId, reason: "أعدمته القرية بالتصويت ⚖️" }]);
  }

  const winner = checkWin(game);
  if (winner) return finishGame(game, winner);

  return nightPhase(game);
}

async function startGame(game) {
  if (game.phase !== "lobby") return;
  if (game.players.length < 5) {
    return send(game.channel, "❌ خاص على الأقل **5 لاعبين** لبدء اللعبة.");
  }

  game.phase = "starting";
  const roles = makeRoles(game.players.length);

  game.players.forEach((player, i) => {
    player.role = roles[i];
    player.alive = true;
    player.silenced = false;
    player.drunk = false;
    player.elderUsed = false;
  });

  const wolfNames = wolves(game).map(p => p.name).join("، ");

  for (const player of game.players) {
    const [roleName, emoji, , desc] = ROLES[player.role];
    const file = roleFile(player.role);

    const embed = new EmbedBuilder()
      .setTitle(`${emoji} دورك: ${roleName}`)
      .setDescription(
        desc +
        (WOLF_ROLES.includes(player.role)
          ? `\n\n🐺 الذئاب معك: **${wolfNames}**`
          : "")
      )
      .setColor(WOLF_ROLES.includes(player.role) ? 0xff0000 : 0x00aa55);

    if (file) embed.setImage(`attachment://${ROLES[player.role][2]}`);

    const sent = await dm(player.id, {
      embeds: [embed],
      files: file ? [file] : []
    });

    if (!sent) {
      game.phase = "lobby";
      return send(
        game.channel,
        `❌ ما قدرتش نصيفط الدور لـ **${player.name}**. خاصو يفتح الرسائل الخاصة من أعضاء السيرفر.`
      );
    }
  }

  await send(
    game.channel,
    `🎮 **بدأت لعبة الذئب!**\nعدد اللاعبين: **${game.players.length}**\nتم إرسال الأدوار في الخاص.`
  );

  await sleep(3000);
  return nightPhase(game);
}

function lobbyButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("wolf_join")
      .setLabel("دخول اللعبة")
      .setEmoji("🐺")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("wolf_start")
      .setLabel("بدء اللعبة")
      .setEmoji("▶️")
      .setStyle(ButtonStyle.Primary)
  );
}

client.on("messageCreate", async message => {
  if (message.author.bot || !message.guild) return;

  const game = games.get(message.channel.id);

  if (
    game &&
    game.phase === "day" &&
    findPlayer(game, message.author.id)?.silenced &&
    findPlayer(game, message.author.id)?.alive
  ) {
    await message.delete().catch(() => {});
    await dm(message.author.id, "🤐 أنت مسكّت اليوم ولا تستطيع الكلام في القناة.");
    return;
  }

  if (!message.content.startsWith(PREFIX)) return;

  const command = message.content.slice(PREFIX.length).trim().split(/\s+/)[0].toLowerCase();

  if (["help", "مساعدة"].includes(command)) {
    return message.reply(
      "🐺 **أوامر لعبة الذئب:**\n" +
      "`.wolf` إنشاء لعبة\n" +
      "`.join` دخول اللعبة\n" +
      "`.start` بدء اللعبة\n" +
      "`.players` اللاعبون\n" +
      "`.end` إنهاء اللعبة"
    );
  }

  if (["wolf", "ذئب", "لعبة"].includes(command)) {
    if (games.has(message.channel.id)) {
      return message.reply("❌ كاينة لعبة خدامة أو مفتوحة في هاد القناة.");
    }

    const newGame = {
      channel: message.channel,
      hostId: message.author.id,
      players: [{
        id: message.author.id,
        name: message.member?.displayName || message.author.username
      }],
      phase: "lobby",
      day: 0,
      lovers: [],
      lastProtected: null,
      witchSaveUsed: false,
      witchKillUsed: false
    };

    games.set(message.channel.id, newGame);

    return message.reply({
      content:
        "🐺 **تم إنشاء لعبة الذئب!**\n" +
        `المنظم: **${newGame.players[0].name}**\n` +
        "برك على زر الدخول. خاص على الأقل 5 لاعبين.",
      components: [lobbyButtons()]
    });
  }

  if (!game) return;

  if (["join", "دخول"].includes(command)) {
    if (game.phase !== "lobby") return message.reply("❌ اللعبة بدأت بالفعل.");
    if (findPlayer(game, message.author.id)) return message.reply("⚠️ أنت داخل بالفعل.");

    game.players.push({
      id: message.author.id,
      name: message.member?.displayName || message.author.username
    });

    return message.reply(
      `✅ **${message.member?.displayName || message.author.username}** دخل اللعبة.\nعدد اللاعبين: **${game.players.length}**`
    );
  }

  if (["players", "لاعبين"].includes(command)) {
    return message.reply(
      `👥 **اللاعبون (${game.players.length}):**\n` +
      game.players.map((p, i) => `${i + 1}. ${p.name}${p.alive === false ? " 💀" : ""}`).join("\n")
    );
  }

  if (["start", "بدء"].includes(command)) {
    if (message.author.id !== game.hostId) {
      return message.reply("❌ غير منظم اللعبة يقدر يبداها.");
    }
    return startGame(game);
  }

  if (["end", "إنهاء"].includes(command)) {
    if (message.author.id !== game.hostId) {
      return message.reply("❌ غير منظم اللعبة يقدر ينهيها.");
    }
    games.delete(message.channel.id);
    return message.reply("🛑 تم إنهاء اللعبة.");
  }
});

client.on("interactionCreate", async interaction => {
  if (!interaction.isButton()) return;

  const game = games.get(interaction.channelId);
  if (!game) {
    return interaction.reply({ content: "❌ ما كاينة حتى لعبة هنا.", ephemeral: true });
  }

  if (interaction.customId === "wolf_join") {
    if (game.phase !== "lobby") {
      return interaction.reply({ content: "❌ اللعبة بدأت بالفعل.", ephemeral: true });
    }
    if (findPlayer(game, interaction.user.id)) {
      return interaction.reply({ content: "⚠️ أنت داخل بالفعل.", ephemeral: true });
    }

    const name = interaction.member?.displayName || interaction.user.username;
    game.players.push({ id: interaction.user.id, name });

    await interaction.reply(`✅ **${name}** دخل اللعبة. العدد: **${game.players.length}**`);
  }

  if (interaction.customId === "wolf_start") {
    if (interaction.user.id !== game.hostId) {
      return interaction.reply({ content: "❌ غير المنظم يقدر يبدا اللعبة.", ephemeral: true });
    }
    await interaction.reply("▶️ جاري بدء اللعبة وإرسال الأدوار...");
    return startGame(game);
  }
});

client.once("ready", () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  client.user.setActivity(".wolf | لعبة الذئب");
});

if (!process.env.DISCORD_TOKEN) {
  console.error("❌ DISCORD_TOKEN missing");
  process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);
