global.crypto = require("crypto").webcrypto;

const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const {
  Client, GatewayIntentBits, Partials, EmbedBuilder, AttachmentBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ChannelType, PermissionFlagsBits
} = require("discord.js");

const {
  joinVoiceChannel, createAudioPlayer, createAudioResource,
  AudioPlayerStatus, StreamType, entersState, VoiceConnectionStatus
} = require("@discordjs/voice");

const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates
  ],
  partials: [Partials.Channel]
});

const PREFIX = ".";
const BOT_NAME = "بنت بطاطا";
const games = new Map();
const WOLF_ROLES = ["WOLF", "SILENCER", "DRUNK"];

const ROLES = {
  WOLF: ["الذئب القاتل", "🐺", "wolf.jpg", "أنت ذئب! اختر ضحية مع باقي الذئاب."],
  SILENCER: ["الذئب المسكّت", "🤐", "silencer.jpg", "أنت ذئب! كل ليلة اختر لاعباً لإسكاته."],
  DRUNK: ["الذئب السكران", "🍺", "drunk.jpg", "أنت ذئب! كل ليلة اختر لاعباً لتعطيل قدرته."],
  SEER: ["العرافة", "🔮", "seer.jpg", "كل ليلة اكشف دور لاعب."],
  GUARD: ["الحارس", "🛡️", "guard.jpg", "كل ليلة احمِ لاعباً."],
  WITCH: ["الساحرة", "🧙‍♀️", "witch.jpg", "عندك جرعة إنقاذ وجرعة قتل."],
  HUNTER: ["الصياد", "🏹", "hunter.jpg", "عند موتك اختر من يأخذك معه."],
  CUPID: ["كيوبيد", "💘", "cupid.jpg", "اختر عاشقين في أول ليلة."],
  MAYOR: ["العمدة", "👑", "mayor.jpg", "صوتك يساوي صوتين."],
  ELDER: ["الشيخ", "👴", "elder.jpg", "تنجو من أول هجوم للذئاب."],
  KNIGHT: ["الفارس", "⚔️", "knight.jpg", "إذا قتلك الذئاب يموت ذئب معك."],
  VILLAGER: ["القروي", "🧑‍🌾", "villager.jpg", "اكتشف الذئاب وصوّت ضدهم."]
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const shuffle = a => [...a].sort(() => Math.random() - 0.5);
const alive = g => g.players.filter(p => p.alive);
const wolves = g => alive(g).filter(p => WOLF_ROLES.includes(p.role));
const findPlayer = (g, id) => g.players.find(p => p.id === id);
const nameOf = (g, id) => findPlayer(g, id)?.name || "لاعب مجهول";
const send = (ch, content) => ch?.send(content).catch(() => null);

async function dm(id, content) {
  const user = await client.users.fetch(id).catch(() => null);
  return user ? user.send(content).catch(() => null) : null;
}

function cleanSpeech(text) {
  return text
    .replace(/[*_~`>#]/g, "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSpeech(text) {
  const clean = cleanSpeech(text);
  const parts = [];
  let current = "";

  for (const word of clean.split(" ")) {
    if ((current + " " + word).length > 300) {
      parts.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }

  if (current) parts.push(current);
  return parts;
}

async function makeAudio(text) {
  const tts = new MsEdgeTTS();

  await tts.setMetadata(
    "ar-MA-MounaNeural",
    OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
  );

  const { audioStream } = await tts.toStream(text);
  const chunks = [];

  for await (const chunk of audioStream) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

async function speakNow(game, text) {
  if (!game.voiceConnection || !game.audioPlayer) {
    console.log("No voice connection or audio player");
    return;
  }

  try {
    const buffers = await Promise.all(splitSpeech(text).map(makeAudio));
    const audioBuffer = Buffer.concat(buffers);

    console.log("TTS audio bytes:", audioBuffer.length);

    if (!audioBuffer.length) {
      console.error("TTS returned empty audio");
      return;
    }

    const resource = createAudioResource(
      Readable.from(audioBuffer),
      {
        inputType: StreamType.Arbitrary,
        inlineVolume: true
      }
    );

    resource.volume?.setVolume(1);
    game.audioPlayer.play(resource);

    await entersState(
      game.audioPlayer,
      AudioPlayerStatus.Playing,
      10000
    );

    console.log("Audio started");

    await entersState(
      game.audioPlayer,
      AudioPlayerStatus.Idle,
      120000
    );

    console.log("Audio finished");
  } catch (error) {
    console.error("Voice error:", error);
  }
}

function speak(game, text) {
  game.speechQueue = (game.speechQueue || Promise.resolve())
    .then(() => speakNow(game, text))
    .catch(error => console.error("Speech queue error:", error));

  return game.speechQueue;
}

function explainRules(game) {
  return speak(game,
    "مرحباً بكم في لعبة الذئب. " +
    "هدف سكان القرية هو معرفة الذئاب وإخراجهم بالتصويت. " +
    "وهدف الذئاب هو القضاء على سكان القرية دون أن يتم اكتشافهم. " +
    "في الليل، سيتم إغلاق الميكروفون على جميع اللاعبين. " +
    "ستختار الذئاب ضحية واحدة. " +
    "العرافة ستكشف دور لاعب واحد. " +
    "الحارس سيحمي لاعباً واحداً. " +
    "والساحرة تستطيع الإنقاذ أو القتل. " +
    "في النهار، سيتم فتح الميكروفون للاعبين الأحياء. " +
    "ستتناقشون بوقت غير محدود، ثم يبدأ المنظم التصويت. " +
    "سكان القرية يفوزون إذا أخرجوا جميع الذئاب. " +
    "والذئاب تفوز إذا سيطرت على القرية. " +
    "ممنوع إرسال صورة للدور. " +
    "وممنوع على اللاعبين الموتى إعطاء المعلومات. " +
    "بالتوفيق للجميع."
  );
}

async function joinVoice(game, voiceChannel) {
  if (!voiceChannel) return false;

  try {
    if (game.voiceConnection) game.voiceConnection.destroy();

    game.audioPlayer = createAudioPlayer();

    game.voiceConnection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guild.id,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false
    });

    game.audioPlayer.on("error", error => {
      console.error("Audio player error:", error);
    });

    game.voiceConnection.on("error", error => {
      console.error("Voice connection error:", error);
    });

    game.voiceConnection.subscribe(game.audioPlayer);

    await entersState(
      game.voiceConnection,
      VoiceConnectionStatus.Ready,
      15000
    );

    console.log("Voice connection ready");
    return true;
  } catch (error) {
    console.error("Join voice error:", error);
    return false;
  }
}

function leaveVoice(game) {
  try { game.audioPlayer?.stop(true); } catch {}
  try { game.voiceConnection?.destroy(); } catch {}
  game.audioPlayer = null;
  game.voiceConnection = null;
}

async function setPlayersMute(game, muted) {
  const guild = game.channel.guild;

  await Promise.all(game.players.map(async player => {
    const member = await guild.members.fetch(player.id).catch(() => null);
    if (!member?.voice?.channel) return;

    const shouldMute = muted || !player.alive || player.silenced;
    await member.voice.setMute(shouldMute).catch(() => {});
  }));
}

async function unmuteAllPlayers(game) {
  const guild = game.channel.guild;

  await Promise.all(game.players.map(async player => {
    const member = await guild.members.fetch(player.id).catch(() => null);

    if (member?.voice?.channel) {
      await member.voice.setMute(false).catch(() => {});
    }
  }));
}

async function setChatLocked(game, locked) {
  await Promise.all(game.players.map(async player => {
    const canTalk = !locked && player.alive && !player.silenced;

    await game.channel.permissionOverwrites
      .edit(player.id, { SendMessages: canTalk })
      .catch(() => {});
  }));
}

function menuRow(targets, allowSkip = false) {
  const options = targets.slice(0, 24).map(p => ({
    label: p.name.slice(0, 100),
    value: p.id
  }));

  if (allowSkip) options.push({ label: "❌ تخطي", value: "skip" });

  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`menu_${Date.now()}_${Math.random()}`)
      .setPlaceholder("برك هنا واختر الاسم")
      .addOptions(options)
  );
}

async function askDM(userId, title, targets, allowSkip = false, time = 60000) {
  const user = await client.users.fetch(userId).catch(() => null);
  if (!user || !targets.length) return null;

  const msg = await user.send({
    content: title,
    components: [menuRow(targets, allowSkip)]
  }).catch(() => null);

  if (!msg) return null;

  try {
    const i = await msg.awaitMessageComponent({
      filter: x => x.user.id === userId,
      time
    });

    const value = i.values[0];

    await i.update({
      content: value === "skip" ? "✅ تم التخطي." : "✅ تم تسجيل اختيارك.",
      components: []
    }).catch(() => {});

    return value === "skip" ? null : value;
  } catch {
    await msg.edit({ content: "⏰ سالا الوقت.", components: [] }).catch(() => {});
    return null;
  }
}

async function collectVotes(game, channel, title, voters, targets, time = 60000) {
  const votes = new Map();
  const voterIds = new Set(voters.map(p => p.id));

  const msg = await send(channel, {
    content: title,
    components: [menuRow(targets, true)]
  });

  if (!msg) return votes;

  return new Promise(resolve => {
    const collector = msg.createMessageComponentCollector({ time });

    collector.on("collect", async i => {
      if (!voterIds.has(i.user.id)) {
        return i.reply({
          content: "❌ ما عندكش الحق تصوّت هنا.",
          ephemeral: true
        }).catch(() => {});
      }

      const value = i.values[0];
      votes.set(i.user.id, value);

      await i.reply({
        content: value === "skip"
          ? "✅ تم التخطي."
          : `✅ اخترت ${nameOf(game, value)}. تقدر تبدل اختيارك.`,
        ephemeral: true
      }).catch(() => {});

      if (votes.size >= voters.length) collector.stop("done");
    });

    collector.on("end", async () => {
      await msg.edit({
        content: "⏰ سالا وقت الاختيار.",
        components: []
      }).catch(() => {});

      resolve(votes);
    });
  });
}

async function askWolf(game, player, title, targets) {
  const votes = await collectVotes(
    game,
    game.wolfChannel,
    title,
    [player],
    targets
  );

  const value = votes.get(player.id);
  return !value || value === "skip" ? null : value;
}

function makeRoles(count) {
  let roles;

  if (count <= 6) {
    roles = ["WOLF", "SEER", "GUARD", "WITCH"];
  } else if (count <= 8) {
    roles = ["WOLF", "SILENCER", "SEER", "GUARD", "WITCH", "HUNTER"];
  } else if (count <= 11) {
    roles = ["WOLF", "SILENCER", "DRUNK", "SEER", "GUARD", "WITCH", "HUNTER", "CUPID", "MAYOR"];
  } else {
    roles = ["WOLF", "WOLF", "SILENCER", "DRUNK", "SEER", "GUARD", "WITCH", "HUNTER", "CUPID", "MAYOR", "ELDER", "KNIGHT"];
  }

  while (roles.length < count) roles.push("VILLAGER");
  return shuffle(roles.slice(0, count));
}

function checkWin(game) {
  const a = alive(game);
  const w = wolves(game).length;

  if (
    a.length === 2 &&
    game.lovers.length === 2 &&
    a.every(p => game.lovers.includes(p.id))
  ) {
    return "💘 **فاز العاشقان!**";
  }

  if (w === 0) return "🎉 **فاز القرويون!** تم القضاء على جميع الذئاب.";
  if (w >= a.length - w) return "🐺 **فازت الذئاب!** سيطرت على القرية.";

  return null;
}

async function cleanupWolfChannel(game) {
  if (game.wolfChannel) {
    await game.wolfChannel.delete().catch(() => {});
    game.wolfChannel = null;
  }
}

async function finishGame(game, text) {
  game.phase = "ended";

  const list = game.players.map(p =>
    `${p.alive ? "✅" : "💀"} **${p.name}** — ${ROLES[p.role][1]} ${ROLES[p.role][0]}`
  ).join("\n");

  await send(game.channel, `${text}\n\n📜 **الأدوار:**\n${list}`);
  await speak(game, text);
  await sleep(2000);
  await unmuteAllPlayers(game);
  await setChatLocked(game, false);
  leaveVoice(game);
  await cleanupWolfChannel(game);
  games.delete(game.channel.id);
}

async function processDeaths(game, deaths) {
  const queue = [...deaths];

  while (queue.length) {
    const death = queue.shift();
    const player = findPlayer(game, death.id);

    if (!player?.alive) continue;

    player.alive = false;

    if (WOLF_ROLES.includes(player.role) && game.wolfChannel) {
      await game.wolfChannel.permissionOverwrites
        .delete(player.id)
        .catch(() => {});
    }

    await send(
      game.channel,
      `💀 **${player.name}** مات! ${death.reason}\n` +
      `دوره كان: ${ROLES[player.role][1]} **${ROLES[player.role][0]}**`
    );

    if (player.role === "VILLAGER") {
      await speak(game, `مَاتْ ${player.name}. كَانْ كْرُومِيتْ حْطَبْ.`);
    } else {
      await speak(game, `مات ${player.name}. وكان دوره ${ROLES[player.role][0]}.`);
    }

    if (game.lovers.includes(player.id)) {
      const lover = findPlayer(
        game,
        game.lovers.find(id => id !== player.id)
      );

      if (lover?.alive) {
        queue.push({
          id: lover.id,
          reason: "مات حزناً على حبيبه 💔"
        });
      }
    }

    if (player.role === "KNIGHT" && death.byWolves) {
      const wolf = wolves(game)[0];

      if (wolf) {
        queue.push({
          id: wolf.id,
          reason: "قتله الفارس ⚔️"
        });
      }
    }

    if (player.role === "HUNTER" && alive(game).length) {
      await send(
        game.channel,
        `🏹 **${player.name}** الصياد يختار من سيأخذ معه...`
      );

      await speak(game, "الصياد يختار الآن من سيأخذ معه.");

      const targetId = await askDM(
        player.id,
        "🏹 اختر من اللائحة من سيأخذك معه:",
        alive(game),
        true
      );

      if (targetId) {
        queue.push({
          id: targetId,
          reason: "أخذه الصياد معه 🏹"
        });
      }
    }
  }
}

async function nightPhase(game) {
  game.phase = "night";
  game.day++;
  await setPlayersMute(game, true);
  await setChatLocked(game, true);

  game.players.forEach(p => {
    p.silenced = false;
    p.drunk = false;
  });

  await send(game.channel, `🌙 **الليلة ${game.day}**\nالقرية نائمة... الشات تسد.`);
  await speak(game, `حل الليل. الليلة رقم ${game.day}. الجميع ينام.`);

  if (game.day === 1) {
    const cupid = alive(game).find(p => p.role === "CUPID");

    if (cupid) {
      await speak(game, "كيوبيد يستيقظ. اختر عاشقين.");

      const first = await askDM(
        cupid.id,
        "💘 اختر العاشق الأول من اللائحة:",
        alive(game)
      );

      const second = first
        ? await askDM(
            cupid.id,
            "💘 اختر العاشق الثاني من اللائحة:",
            alive(game).filter(p => p.id !== first)
          )
        : null;

      if (first && second) {
        game.lovers = [first, second];

        await dm(first, `💘 حبيبك هو **${nameOf(game, second)}**.`);
        await dm(second, `💘 حبيبك هو **${nameOf(game, first)}**.`);
      }

      await speak(game, "كيوبيد اختار العاشقين. الآن ينام.");
    }
  }

  await speak(game, "الذئاب تستيقظ. الذئب القاتل يختار ضحية واحدة.");

  const killerWolf = alive(game).find(p => p.role === "WOLF");
  let victimId = null;

  if (killerWolf) {
    victimId = await askWolf(
      game,
      killerWolf,
      `🩸 **${killerWolf.name}**، نتا الذئب القاتل. اختر من اللائحة واحد نقتلوه:`,
      alive(game).filter(p => !WOLF_ROLES.includes(p.role))
    );

    await send(
      game.wolfChannel,
      victimId
        ? `🩸 **الضحية اللي اختارها الذئب القاتل هي: ${nameOf(game, victimId)}**`
        : "🩸 الذئب القاتل ما اختار حتى ضحية."
    );
  }

  await speak(game, "الذئاب اختارت ضحية.");

  const silencer = alive(game).find(p => p.role === "SILENCER");

  if (silencer) {
    await speak(game, "الذئب المسكت يختار الآن شخصاً لإسكاته غداً.");

    const silencedId = await askWolf(
      game,
      silencer,
      `🤐 **${silencer.name}**، نتا الذئب المسكّت. اختر من اللائحة واحد نسكتوه غدا:`,
      alive(game).filter(p => !WOLF_ROLES.includes(p.role))
    );

    if (silencedId) findPlayer(game, silencedId).silenced = true;

    await send(
      game.wolfChannel,
      silencedId
        ? `🤐 **اللي غادي يتسكّت غدا هو: ${nameOf(game, silencedId)}**`
        : "🤐 الذئب المسكّت ما اختار حتى واحد."
    );

    await speak(game, "تم اختيار الشخص الذي سيتم إسكاته.");
  }

  const drunkWolf = alive(game).find(p => p.role === "DRUNK");

  if (drunkWolf) {
    await speak(game, "الذئب السكران يختار الآن شخصاً لتعطيل قدرته.");

    const drunkId = await askWolf(
      game,
      drunkWolf,
      `🍺 **${drunkWolf.name}**، نتا الذئب السكران. اختر من اللائحة واحد نعطلو ليه القدرة:`,
      alive(game).filter(p => !WOLF_ROLES.includes(p.role))
    );

    if (drunkId) findPlayer(game, drunkId).drunk = true;

    await send(
      game.wolfChannel,
      drunkId
        ? `🍺 **اللي غادي تتعطل القدرة ديالو هو: ${nameOf(game, drunkId)}**`
        : "🍺 الذئب السكران ما اختار حتى واحد."
    );

    await speak(game, "تم اختيار الشخص الذي ستتعطل قدرته.");
  }

  await speak(game, "الذئاب تنام.");

  const seer = alive(game).find(p => p.role === "SEER");

  if (seer) {
    await speak(game, "العرافة تستيقظ. اختاري شخصاً لكشف دوره.");

    if (!seer.drunk) {
      const id = await askDM(
        seer.id,
        "🔮 اختر من اللائحة واحد نكشف ليك الدور ديالو:",
        alive(game).filter(p => p.id !== seer.id),
        true
      );

      if (id) {
        const target = findPlayer(game, id);

        await dm(
          seer.id,
          `🔮 دور **${target.name}** هو ${ROLES[target.role][1]} **${ROLES[target.role][0]}**`
        );
      }
    } else {
      await dm(seer.id, "🍺 القدرة ديالك معطلة هاد الليلة.");
      await sleep(5000);
    }

    await speak(game, "العرافة اختارت. الآن تنام.");
  }

  const guard = alive(game).find(p => p.role === "GUARD");
  let protectedId = null;

  if (guard) {
    await speak(game, "الحارس يستيقظ. اختر شخصاً لحمايته من الذئاب.");

    if (!guard.drunk) {
      protectedId = await askDM(
        guard.id,
        "🛡️ اختر من اللائحة واحد نعتقوه هاد الليلة:",
        alive(game).filter(p => p.id !== game.lastProtected),
        true
      );

      game.lastProtected = protectedId;
    } else {
      await dm(guard.id, "🍺 القدرة ديالك معطلة هاد الليلة.");
      await sleep(5000);
    }

    await speak(game, "الحارس اختار. الآن ينام.");
  }

  const witch = alive(game).find(p => p.role === "WITCH");
  let witchKillId = null;

  if (witch) {
    await speak(game, "الساحرة تستيقظ.");

    if (!witch.drunk) {
      if (victimId && !game.witchSaveUsed) {
        await speak(game, "الساحرة، هل تريدين إنقاذ ضحية الذئاب؟");

        const save = await askDM(
          witch.id,
          `🧙‍♀️ الذئاب هاجمت **${nameOf(game, victimId)}**. واش تعتقيه؟`,
          [
            { id: "yes", name: "✅ نعم، عتقيه" },
            { id: "no", name: "❌ لا" }
          ]
        );

        if (save === "yes") {
          game.witchSaveUsed = true;
          victimId = null;
        }
      }

      if (!game.witchKillUsed) {
        await speak(game, "الساحرة، هل تريدين قتل شخص بجرعة الموت؟");

        witchKillId = await askDM(
          witch.id,
          "🧙‍♀️ اختري من اللائحة واحد نقتلوه، أو تخطي:",
          alive(game).filter(p => p.id !== witch.id),
          true
        );

        if (witchKillId) game.witchKillUsed = true;
      }
    } else {
      await dm(witch.id, "🍺 القدرة ديالك معطلة هاد الليلة.");
      await sleep(5000);
    }

    await speak(game, "الساحرة انتهت. الآن تنام.");
  }

  const deaths = [];

  if (victimId && victimId !== protectedId) {
    const victim = findPlayer(game, victimId);

    if (victim.role === "ELDER" && !victim.elderUsed) {
      victim.elderUsed = true;
      await dm(victim.id, "👴 نجوت من هجوم الذئاب!");
    } else {
      deaths.push({
        id: victimId,
        reason: "قتلته الذئاب 🐺",
        byWolves: true
      });
    }
  }

  if (witchKillId && witchKillId !== victimId) {
    deaths.push({
      id: witchKillId,
      reason: "قتلته الساحرة 🧙‍♀️"
    });
  }

  await send(game.channel, "☀️ **طلع النهار!**");
  await speak(game, "طلع النهار. الجميع يستيقظ.");

  if (!deaths.length) {
    await send(game.channel, "🎉 لم يمت أحد هذه الليلة!");
    await speak(game, "لم يمت أحد هذه الليلة.");
  } else {
    await processDeaths(game, deaths);
  }

  const winner = checkWin(game);
  if (winner) return finishGame(game, winner);

  return dayPhase(game);
}

async function dayPhase(game) {
  game.phase = "day";
  await setPlayersMute(game, false);
  await setChatLocked(game, false);

  const silenced = alive(game).find(p => p.silenced);

  if (silenced) {
    await send(game.channel, `🤐 **${silenced.name}** مسكّت اليوم.`);
    await speak(game, `${silenced.name} تم إسكاته اليوم ولا يستطيع الكلام.`);
  }

  await send(
    game.channel,
    "🗣️ **النقاش بدأ، والوقت غير محدود.**\n" +
    "المنظم يكتب `.taswit` باش يبدا التصويت.\n" +
    alive(game).map(p => `• **${p.name}**`).join("\n")
  );

  await speak(game, "وقت النقاش. الوقت غير محدود. المنظم يكتب أمر التصويت عندما تنتهون.");

  await new Promise(resolve => {
    game.endDiscussion = resolve;
  });

  if (!games.has(game.channel.id)) return;

  await speak(game, "انتهى النقاش. بدأ التصويت.");

  const voters = alive(game);

  const votes = await collectVotes(
    game,
    game.channel,
    "🗳️ **التصويت بدأ! اختر الاسم من اللائحة. عندكم دقيقة.**",
    voters,
    voters
  );

  const count = {};

  for (const [voterId, targetId] of votes) {
    if (targetId === "skip" || voterId === targetId) continue;

    const voter = findPlayer(game, voterId);
    count[targetId] =
      (count[targetId] || 0) + (voter.role === "MAYOR" ? 2 : 1);
  }

  const sorted = Object.entries(count).sort((a, b) => b[1] - a[1]);

  if (!sorted.length || sorted[1]?.[1] === sorted[0][1]) {
    await send(game.channel, "⚖️ تعادل! لن يُعدم أحد.");
    await speak(game, "تعادل في التصويت. لن يتم إعدام أحد اليوم.");
  } else {
    const [targetId, total] = sorted[0];

    await send(
      game.channel,
      `🗳️ القرية اختارت **${nameOf(game, targetId)}** بـ **${total}** صوت.`
    );

    await speak(game, `القرية اختارت ${nameOf(game, targetId)}.`);

    await processDeaths(game, [{
      id: targetId,
      reason: "أعدمته القرية ⚖️"
    }]);
  }

  const winner = checkWin(game);
  if (winner) return finishGame(game, winner);

  return nightPhase(game);
}

async function createWolfChannel(game) {
  const guild = game.channel.guild;

  game.wolfChannel = await guild.channels.create({
    name: "🐺-الذئاب",
    type: ChannelType.GuildText,
    parent: game.channel.parentId || undefined,
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel]
      },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageChannels
        ]
      },
      ...wolves(game).map(p => ({
        id: p.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory
        ]
      }))
    ]
  });

  await send(
    game.wolfChannel,
    `🐺 **الذئاب هم:** ${wolves(game).map(p => `**${p.name}**`).join("، ")}\n` +
    "هنا تهضرو، وكل ذئب يختار غير القدرة ديالو من اللائحة."
  );
}

async function startGame(game) {
  if (game.phase !== "lobby") return;

  if (game.players.length < 5) {
    return send(game.channel, "❌ خاص على الأقل **5 لاعبين**.");
  }

  game.phase = "starting";
  const roles = makeRoles(game.players.length);

  game.players.forEach((p, i) => {
    Object.assign(p, {
      role: roles[i],
      alive: true,
      silenced: false,
      drunk: false,
      elderUsed: false
    });
  });

  const host = await game.channel.guild.members
    .fetch(game.hostId)
    .catch(() => null);

  if (host?.voice?.channel) {
    await joinVoice(game, host.voice.channel);
  }

  try {
    await createWolfChannel(game);
  } catch {
    game.phase = "lobby";
    leaveVoice(game);

    return send(
      game.channel,
      "❌ خاص البوت تكون عندو صلاحية **Manage Channels**."
    );
  }

  const wolfNames = wolves(game).map(p => p.name).join("، ");

  for (const player of game.players) {
    const [roleName, emoji, image, desc] = ROLES[player.role];
    const filePath = path.join(__dirname, "assets", image);

    const file = fs.existsSync(filePath)
      ? new AttachmentBuilder(filePath, { name: image })
      : null;

    const embed = new EmbedBuilder()
      .setTitle(`${emoji} دورك: ${roleName}`)
      .setDescription(desc + (
        WOLF_ROLES.includes(player.role)
          ? `\n\n🐺 الذئاب معك: **${wolfNames}**`
          : ""
      ))
      .setColor(WOLF_ROLES.includes(player.role) ? 0xff0000 : 0x00aa55);

    if (file) embed.setImage(`attachment://${image}`);

    const sent = await dm(player.id, {
      embeds: [embed],
      files: file ? [file] : []
    });

    if (!sent) {
      game.phase = "lobby";
      leaveVoice(game);
      await cleanupWolfChannel(game);

      return send(
        game.channel,
        `❌ ما قدرتش نصيفط الدور لـ **${player.name}**. خاصو يفتح الرسائل الخاصة.`
      );
    }
  }

  await send(
    game.channel,
    `🎮 **بدأت لعبة الذئب!**\nاللاعبون: **${game.players.length}**`
  );

  await speak(game, "بدأت لعبة الذئب. بالتوفيق للجميع.");
  await sleep(2000);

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
      .setStyle(ButtonStyle.Primary),

    new ButtonBuilder()
      .setCustomId("wolf_voice")
      .setLabel("دخول الفويس")
      .setEmoji("🔊")
      .setStyle(ButtonStyle.Secondary)
  );
}

client.on("messageCreate", async message => {
  if (message.author.bot || !message.guild) return;

  const game = games.get(message.channel.id);
  const player = game && findPlayer(game, message.author.id);

  if (game?.phase === "day" && player?.alive && player.silenced) {
    await message.delete().catch(() => {});
    await dm(message.author.id, "🤐 أنت مسكّت اليوم.");
    return;
  }

  if (!message.content.startsWith(PREFIX)) return;

  const command = message.content
    .slice(1)
    .trim()
    .split(/\s+/)[0]
    .toLowerCase();

  if (["help", "مساعدة"].includes(command)) {
    return message.reply(
      "🐺 `.wolf` إنشاء لعبة\n" +
      "`.join` دخول\n" +
      "`.start` بدء\n" +
      "`.taswit` بدء التصويت بعد النقاش\n" +
      "`.voice` دخول البوت للفويس\n" +
      "`.leavevoice` خروج البوت\n" +
      "`.players` اللاعبون\n" +
      "`.charh` شرح قوانين اللعبة\n" +
      "`.end` إنهاء"
    );
  }

  if (["charh", "شرح", "قوانين"].includes(command)) {
    const embed = new EmbedBuilder()
      .setTitle("🐺 شرح لعبة الذئب")
      .setDescription(
        "مرحباً بيكم في لعبة الذئب!\n" +
        "الهدف ديال سكان القرية هو يعرفو شكون الذئاب ويخرجوهم، " +
        "والذئاب خاصهم يقضيو على سكان القرية بلا ما يتكشفو."
      )
      .setColor(0x8b0000)
      .addFields(
        {
          name: "🎮 كيفاش كنبداو؟",
          value:
            "1. المنظم كيكتب `.wolf` باش يصاوب اللعبة.\n" +
            "2. اللاعبين كيدخلو بـ `.join` أو بالزر.\n" +
            "3. خاص يكونو على الأقل **5 لاعبين**.\n" +
            "4. المنظم كيبدا اللعبة بـ `.start`.\n" +
            "5. كل لاعب غادي توصلو رسالة خاصة فيها الدور ديالو."
        },
        {
          name: "🌙 مرحلة الليل",
          value:
            "الذئاب كيختارو لاعب باش يقتلوه.\n" +
            "العرافة كتكشف دور لاعب واحد.\n" +
            "الحارس كيحمي لاعب من هجوم الذئاب.\n" +
            "الساحرة تقدر تنقذ لاعب أو تقتل لاعب بجرعاتها.\n" +
            "باقي الأدوار كيستعملو القدرات ديالهم حسب الدور."
        },
        {
          name: "☀️ مرحلة النهار",
          value:
            "البوت كيعلن شكون مات في الليل.\n" +
            "اللاعبين كيتناقشو بوقت غير محدود.\n" +
            "المنظم كيكتب `.taswit` باش يبدا التصويت.\n" +
            "اللاعب اللي خدا أكبر عدد ديال الأصوات كيخرج من اللعبة.\n" +
            "إلا كان تعادل، ما كيخرج حتى واحد."
        },
        {
          name: "🏆 شكون كيربح؟",
          value:
            "🏡 **سكان القرية** كيربحو إلا خرجو جميع الذئاب.\n" +
            "🐺 **الذئاب** كتربح إلا ولّى عددها قد عدد سكان القرية أو كثر.\n" +
            "💘 **العاشقان** كيربحو إلا بقاو غير هما بجوج في اللعبة."
        },
        {
          name: "⚠️ قوانين مهمة",
          value:
            "• ممنوع تصيفط سكرين شوت ديال الدور ديالك.\n" +
            "• ممنوع اللاعبين الميتين يعطيو معلومات.\n" +
            "• ممنوع الاتفاق أو الهضرة على اللعبة خارج القنوات المخصصة.\n" +
            "• اللاعب المسكّت ما يقدرش يهضر في النهار.\n" +
            "• خاص كل لاعب يحترم وقت التصويت."
        }
      )
      .setFooter({ text: "بالتوفيق للجميع! 🐺" });

    const voiceGame =
      game ||
      [...games.values()].find(
        g => g.channel.guild.id === message.guild.id
      );

    if (voiceGame && message.member?.voice?.channel) {
      if (!voiceGame.voiceConnection) {
        await joinVoice(
          voiceGame,
          message.member.voice.channel
        );
      }

      explainRules(voiceGame);
    }

    return message.reply({ embeds: [embed] });
  }

  if (["wolf", "ذئب", "لعبة"].includes(command)) {
    if (games.has(message.channel.id)) {
      return message.reply("❌ كاينة لعبة في هاد القناة.");
    }

    const newGame = {
      channel: message.channel,
      wolfChannel: null,
      voiceConnection: null,
      audioPlayer: null,
      speechQueue: Promise.resolve(),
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
      witchKillUsed: false,
      endDiscussion: null
    };

    games.set(message.channel.id, newGame);

    if (message.member?.voice?.channel) {
      await joinVoice(newGame, message.member.voice.channel);
      speak(newGame,
        "السَّلَامُ عَلَيْكُمْ يَا أَهْلَ الْقَرْيَةِ. " +
        "أَنَا بِنْتُ بَطَاطَا، حَارِسَةُ أَسْرَارِكُمْ. " +
        "فِي اللَّيْلِ، الذِّئَابُ كَتْخْرُجْ تْصِيدْ، " +
        "وَفِي النَّهَارِ، خَاصْكُمْ تَعْرْفُو شْكُونْ فِيكُمْ الذِّئْبْ قْبَلْ مَا يْفُوتْ الْفُوتْ. " +
        "اِسْتَعِدُّوا، اللُّعْبَةُ غَادِي تَبْدَا."
      );
    }

    return message.reply({
      content:
        "🐺 **تم إنشاء لعبة الذئب!**\n" +
        "دخل للفويس وبرك على **دخول الفويس** باش البوت يطلع معاكم.",
      components: [lobbyButtons()]
    });
  }

  if (["taswit", "تصويت", "vote"].includes(command)) {
    if (!game || game.phase !== "day") {
      return message.reply("❌ ما كاينش نقاش دابا.");
    }

    if (message.author.id !== game.hostId) {
      return message.reply("❌ غير المنظم يقدر يبدا التصويت.");
    }

    if (!game.endDiscussion) {
      return message.reply("❌ التصويت بدا بالفعل.");
    }

    const endDiscussion = game.endDiscussion;
    game.endDiscussion = null;
    endDiscussion();

    return message.reply("🗳️ بدا التصويت.");
  }

  if (!game) return;

  if (["voice", "فويس"].includes(command)) {
    if (!message.member?.voice?.channel) {
      return message.reply("❌ دخل أولاً لشي Voice Channel.");
    }

    const ok = await joinVoice(game, message.member.voice.channel);

    if (ok) {
      speak(game, `مرحبا بكم. أنا ${BOT_NAME}. أنا معكم في الفويس.`);
    }

    return message.reply(ok
      ? "🔊 دخلت للفويس."
      : "❌ ما قدرتش ندخل للفويس. تأكد من صلاحيات Connect و Speak."
    );
  }

  if (["leavevoice", "خروج"].includes(command)) {
    leaveVoice(game);
    return message.reply("🔇 خرجت من الفويس.");
  }

  if (["join", "دخول"].includes(command)) {
    if (game.phase !== "lobby") {
      return message.reply("❌ اللعبة بدأت.");
    }

    if (findPlayer(game, message.author.id)) {
      return message.reply("⚠️ أنت داخل بالفعل.");
    }

    const name = message.member?.displayName || message.author.username;
    game.players.push({ id: message.author.id, name });

    return message.reply(
      `✅ **${name}** دخل اللعبة. العدد: **${game.players.length}**`
    );
  }

  if (["players", "لاعبين"].includes(command)) {
    return message.reply(
      `👥 **اللاعبون (${game.players.length}):**\n` +
      game.players.map((p, i) =>
        `${i + 1}. ${p.name}${p.alive === false ? " 💀" : ""}`
      ).join("\n")
    );
  }

  if (["start", "بدء"].includes(command)) {
    if (message.author.id !== game.hostId) {
      return message.reply("❌ غير المنظم يقدر يبدا.");
    }

    return startGame(game);
  }

  if (["end", "إنهاء"].includes(command)) {
    if (message.author.id !== game.hostId) {
      return message.reply("❌ غير المنظم يقدر ينهي.");
    }

    if (game.endDiscussion) {
      const endDiscussion = game.endDiscussion;
      game.endDiscussion = null;
      endDiscussion();
    }

    await unmuteAllPlayers(game);
    await setChatLocked(game, false);
    leaveVoice(game);
    await cleanupWolfChannel(game);
    games.delete(message.channel.id);

    return message.reply("🛑 تم إنهاء اللعبة.");
  }
});

client.on("interactionCreate", async interaction => {
  if (!interaction.isButton()) return;

  const game = games.get(interaction.channelId);

  if (!game) {
    return interaction.reply({
      content: "❌ ما كاينة حتى لعبة.",
      ephemeral: true
    });
  }

  if (interaction.customId === "wolf_join") {
    if (game.phase !== "lobby") {
      return interaction.reply({
        content: "❌ اللعبة بدأت.",
        ephemeral: true
      });
    }

    if (findPlayer(game, interaction.user.id)) {
      return interaction.reply({
        content: "⚠️ أنت داخل بالفعل.",
        ephemeral: true
      });
    }

    const name = interaction.member?.displayName || interaction.user.username;
    game.players.push({ id: interaction.user.id, name });

    return interaction.reply(
      `✅ **${name}** دخل اللعبة. العدد: **${game.players.length}**`
    );
  }

  if (interaction.customId === "wolf_voice") {
    const voiceChannel = interaction.member?.voice?.channel;

    if (!voiceChannel) {
      return interaction.reply({
        content: "❌ دخل أولاً لشي Voice Channel.",
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    const ok = await joinVoice(game, voiceChannel);

    if (ok) {
      speak(game, `مرحبا بكم. أنا ${BOT_NAME}. أنا معكم في الفويس.`);
    }

    return interaction.editReply(
      ok ? "🔊 دخلت للفويس." : "❌ ما قدرتش ندخل للفويس."
    );
  }

  if (interaction.customId === "wolf_start") {
    if (interaction.user.id !== game.hostId) {
      return interaction.reply({
        content: "❌ غير المنظم يقدر يبدا.",
        ephemeral: true
      });
    }

    await interaction.reply("▶️ جاري بدء اللعبة...");
    return startGame(game);
  }
});

client.once("ready", () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  client.user.setActivity(`.wolf | ${BOT_NAME}`);
});

if (!process.env.DISCORD_TOKEN) {
  console.error("❌ DISCORD_TOKEN missing");
  process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);
