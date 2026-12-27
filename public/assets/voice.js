(function () {
  const STATUS = {
    checking: ["Checking voice…", "Proximity voice stays off until the page can confirm it is enabled."],
    disabled: ["Voice not enabled", "Voice is not enabled."],
    "signed-out": ["Sign in required", "Sign in with Steam to use proximity voice. Discord-only accounts cannot join."],
    steam: ["Steam sign-in required", "Voice needs a Steam account. Discord-only sign-in cannot join."],
    offline: ["Voice offline", "Voice is offline until a fresh server snapshot says you are on Hollow Valley."],
    "not-on-server": ["Voice offline", "Join the Hollow Valley Isle server, then leave this tab open. Voice starts when your Steam account is on a fresh snapshot."],
    livekit: ["Voice room unreachable", "The snapshot check passed, but this browser could not join the voice room."],
    mic: ["Microphone unavailable", "The microphone could not be opened. Another app may be using it."],
    blocked: ["Microphone blocked", "The browser blocked the microphone. Allow microphone access for this site, then try again."],
    connecting: ["Connecting", "Allow the microphone if your browser asks. It stays open while this tab is open."],
    on: ["Mic on", "Microphone is open. Quiet sound is not sent until you speak."],
    muted: ["Muted", "You are muted. Nearby players cannot hear you. Close the tab to release the microphone."],
  };

  const label = document.getElementById("voice-status-label");
  const detail = document.getElementById("voice-status-detail");
  const steamLink = document.getElementById("voice-steam-link");
  const enableButton = document.getElementById("voice-enable");
  const muteButton = document.getElementById("voice-mute");
  const nearby = document.getElementById("voice-nearby");
  const slowNotice = document.getElementById("voice-slow-notice");
  const talking = document.getElementById("voice-talking");
  const modeSelect = document.getElementById("voice-mode");
  const talkButton = document.getElementById("voice-talk");
  const heardPanel = document.getElementById("voice-heard");
  const heardList = document.getElementById("voice-heard-list");
  if (!label || !detail || !enableButton || !muteButton || !nearby) return;

  const GATE_RMS = 0.02;
  const GATE_HOLD_MS = 300;
  const GAIN_POLL_MS = 1000;
  // Browsers leave audio unlock promises pending (not rejected) until the
  // user clicks, so an auto-start without a click must give up and ask.
  const UNLOCK_TIMEOUT_MS = 3000;

  let room = null;
  let audioContext = null;
  let rawStream = null;
  let gatedTrack = null;
  let gateTimer = 0;
  let pollTimer = 0;
  let refreshTimer = 0;
  let reconnectTimer = 0;
  let leaving = false;
  let refreshing = false;
  let muted = false;
  let speaking = false;
  let micAttempts = 0;
  let connectFailed = false;
  let latest = new Map();
  let session = null;
  let connectChain = Promise.resolve();
  const remoteAudio = new Set();
  let audioHolder = null;
  // The Windows companion app runs this page in its own window and shows the
  // state, levels and mute on its dashboard. In a normal browser this is null.
  const host = window.hvCompanion && window.hvCompanion.voiceHost === true ? window.hvCompanion : null;
  let micLevel = 0;
  let nearbyCount = 0;
  let nearbyTalking = false;
  let firstOpenReported = false;
  // Device and volume choices from the app (Voice settings). Browsers keep the defaults.
  const prefs = { micId: "", speakerId: "", volume: 1 };
  // Push-to-talk on this page. The Windows app has its own hold-to-talk that
  // works over the game, so there the page always stays on open mic.
  const MODE_KEY = "hv-voice-mode";
  const TALK_KEY = "KeyV";
  let pushToTalk = !host && readMode() === "push";
  let talkHeld = false;
  // Voices heard recently, so one can be turned down. A voice is only listed
  // after it has been heard, under a number instead of a name, and stays for
  // the same time wherever that player goes. The list never shows who is near.
  const HEARD_MS = 60_000;
  const heardVoices = new Map();
  let heardCount = 0;

  function readMode() {
    try { return window.localStorage.getItem(MODE_KEY); } catch { return null; }
  }

  function mayTalk() {
    return !muted && (!pushToTalk || talkHeld);
  }

  function setTalking(held) {
    const next = held === true && pushToTalk && !muted && Boolean(gatedTrack);
    if (next === talkHeld) return;
    talkHeld = next;
    if (gatedTrack) gatedTrack.enabled = mayTalk();
    if (!talkHeld) speaking = false;
    if (talkButton) talkButton.setAttribute("aria-pressed", talkHeld ? "true" : "false");
    if (label.dataset.state === "on") setState("on");
  }

  function setPushToTalk(on) {
    setTalking(false);
    pushToTalk = on && !host;
    try { window.localStorage.setItem(MODE_KEY, pushToTalk ? "push" : "open"); } catch { /* private window */ }
    if (gatedTrack) gatedTrack.enabled = mayTalk();
    speaking = false;
    if (label.dataset.state === "on") setState("on");
  }

  function voiceVolume(identity) {
    const voice = heardVoices.get(identity);
    return voice ? voice.volume : 1;
  }

  function noteHeard(identity, now) {
    let voice = heardVoices.get(identity);
    if (!voice) {
      heardCount += 1;
      voice = { number: heardCount, volume: 1, heardAt: now, talking: false, row: null, note: null };
      heardVoices.set(identity, voice);
    }
    voice.heardAt = now;
    voice.talking = true;
  }

  function voiceRow(voice) {
    const row = document.createElement("li");
    const name = document.createElement("label");
    const slider = document.createElement("input");
    const note = document.createElement("span");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.step = "5";
    slider.value = String(Math.round(voice.volume * 100));
    slider.id = `voice-heard-${voice.number}`;
    name.htmlFor = slider.id;
    name.textContent = `Voice ${voice.number}`;
    slider.addEventListener("input", () => {
      const value = Number(slider.value);
      voice.volume = Number.isFinite(value) ? Math.min(1, Math.max(0, value / 100)) : 1;
      applyVolumes();
    });
    row.append(name, slider, note);
    voice.row = row;
    voice.note = note;
    return row;
  }

  function renderHeard(now) {
    if (!heardPanel || !heardList) return;
    let shown = 0;
    for (const voice of heardVoices.values()) {
      const recent = Boolean(room) && now - voice.heardAt < HEARD_MS;
      if (recent) {
        shown += 1;
        if (!voice.row) heardList.append(voiceRow(voice));
        const text = voice.talking ? "Talking" : (voice.volume === 0 ? "Silenced" : "");
        if (voice.note.textContent !== text) voice.note.textContent = text;
      } else if (voice.row) {
        // The chosen volume is kept for when this voice is heard again.
        voice.row.remove();
        voice.row = null;
        voice.note = null;
      }
    }
    heardPanel.hidden = shown === 0;
  }

  function withTimeout(promise, ms) {
    let timer = 0;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error("Audio needs a click to start");
        error.name = "AudioLockedError";
        reject(error);
      }, ms);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
  }

  function audioContainer() {
    if (audioHolder && audioHolder.isConnected) return audioHolder;
    audioHolder = document.createElement("div");
    audioHolder.id = "voice-remote-audio";
    audioHolder.hidden = true;
    audioHolder.setAttribute("aria-hidden", "true");
    document.body.append(audioHolder);
    return audioHolder;
  }

  function attachRemoteAudio(track, participant) {
    if (!track || track.kind !== "audio" || typeof track.attach !== "function") return;
    // Start silent: only the proximity gain poll may raise the volume.
    try { if (typeof track.setVolume === "function") track.setVolume(0); } catch { /* ignore */ }
    const element = track.attach();
    element.volume = 0;
    element.autoplay = true;
    if (prefs.speakerId && typeof element.setSinkId === "function") element.setSinkId(prefs.speakerId).catch(() => {});
    if (participant && participant.identity) element.dataset.player = participant.identity;
    audioContainer().append(element);
    remoteAudio.add(element);
  }

  function detachRemoteAudio(track) {
    if (!track || typeof track.detach !== "function") return;
    for (const element of track.detach()) {
      remoteAudio.delete(element);
      element.remove();
    }
  }

  function removeAllRemoteAudio() {
    if (room && room.remoteParticipants) {
      for (const participant of room.remoteParticipants.values()) {
        if (!participant.audioTrackPublications) continue;
        for (const publication of participant.audioTrackPublications.values()) {
          try { detachRemoteAudio(publication.track); } catch { /* already detached */ }
        }
      }
    }
    for (const element of remoteAudio) {
      try { element.pause(); element.srcObject = null; } catch { /* ignore */ }
      element.remove();
    }
    remoteAudio.clear();
  }

  function setSlowNotice(on) {
    if (slowNotice) slowNotice.hidden = !on;
  }

  function rememberSession(body) {
    session = body;
    setSlowNotice(body && body.positionsSlow === true);
  }

  function setState(state, customDetail) {
    const copy = STATUS[state] || STATUS.offline;
    label.dataset.state = state === "not-on-server" ? "offline" : state;
    label.textContent = copy[0];
    if (state === "on" && pushToTalk) {
      label.textContent = talkHeld ? "Talking" : "Push to talk";
      detail.textContent = talkHeld ? "Sending your voice. Let go to stop." : "Hold the button to talk. Nothing is sent until you do.";
    } else if (state === "on" && speaking) detail.textContent = "Microphone is open and sending your voice.";
    else detail.textContent = customDetail || copy[1];
    if (steamLink) steamLink.hidden = state !== "signed-out" && state !== "steam";
    const retry = state === "connecting" || state === "blocked" || state === "offline" || state === "not-on-server";
    const needsSound = room && room.canPlaybackAudio === false && (state === "on" || state === "muted");
    enableButton.hidden = !retry && !needsSound;
    enableButton.textContent = needsSound ? "Enable sound" : (state === "blocked" ? "Try microphone again" : "Enable microphone");
    muteButton.hidden = state !== "on" && state !== "muted";
    muteButton.textContent = state === "muted" ? "Unmute" : "Mute";
    muteButton.setAttribute("aria-pressed", state === "muted" ? "true" : "false");
    if (talkButton) talkButton.hidden = !(pushToTalk && state === "on");
    reportToApp(state);
  }

  function reportToApp(state) {
    if (!host) return;
    const firstOpen = (state === "on" || state === "muted") && !firstOpenReported;
    if (firstOpen) firstOpenReported = true;
    try {
      host.reportState({ state, label: label.textContent, detail: detail.textContent, muted, speaking, nearby: nearbyCount, someoneTalking: nearbyTalking, firstOpen: firstOpen && state === "on" });
    } catch { /* the app window may be closing */ }
  }

  // Device names are only readable once the microphone is allowed, so the app's
  // Voice settings list them after the first connect.
  async function reportDevices() {
    if (!host || typeof host.reportDevices !== "function" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      host.reportDevices(list.filter((d) => d.kind === "audioinput" || d.kind === "audiooutput").map((d) => ({ kind: d.kind, id: d.deviceId, label: d.label })));
    } catch { /* leave the list as it was */ }
  }

  function setMuted(next) {
    if (!gatedTrack) return;
    muted = next;
    if (muted) setTalking(false);
    gatedTrack.enabled = mayTalk();
    speaking = false;
    setState(muted ? "muted" : "on");
  }

  function enqueue(task) {
    connectChain = connectChain.then(task, task);
    return connectChain;
  }

  async function readJson(response) {
    try { return await response.json(); } catch { return {}; }
  }

  async function requestToken() {
    const response = await fetch("/api/voice/token", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
    });
    return { ok: response.ok, status: response.status, body: await readJson(response) };
  }

  async function requestGains() {
    const response = await fetch("/api/voice/gains", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    return { ok: response.ok, status: response.status, body: await readJson(response) };
  }

  function failureState(result) {
    const code = result.body && result.body.code;
    if (result.status === 404 || code === "VOICE_DISABLED") return { state: "disabled" };
    if (result.status === 401 || code === "NOT_LOGGED_IN") return { state: "signed-out" };
    if (code === "STEAM_REQUIRED") return { state: "steam" };
    if (code === "NOT_ON_SERVER") return { state: "not-on-server" };
    if (code === "SNAPSHOT_STALE") return { state: "offline", detail: "The server snapshot is too old, so voice is staying off." };
    if (code === "SNAPSHOT_UNAVAILABLE") return { state: "offline", detail: "The server snapshot is not marked online, so voice is staying off." };
    if (code === "VOICE_SCALE") return { state: "offline", detail: "Voice scale is not configured as a positive number." };
    if (code === "LIVEKIT_MINT_FAILED") return { state: "livekit", detail: "The server could not sign a voice token. Check the LiveKit URL, key, secret, and room." };
    if (code === "BAD_ORIGIN") return { state: "offline", detail: "Open this page on hollowvalleyisle.com and try again." };
    return { state: "offline" };
  }

  async function adminNote() {
    try {
      const me = window.HDS && await window.HDS.loadMe();
      if (!me || !me.user || !me.user.is_admin) return "";
      const response = await fetch("/api/voice/diagnosis", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!response.ok) return "";
      const body = await response.json();
      const livekit = body.livekit && body.livekit.status ? body.livekit.status : "unknown";
      const age = Number.isFinite(body.ageMs) ? `${body.ageMs} ms` : "unknown";
      const cutoff = Number.isFinite(body.maxSnapshotAgeMs) ? `${body.maxSnapshotAgeMs} ms` : "unknown";
      return ` Admin check: gate ${body.reason}, age ${age}, cutoff ${cutoff}, positioned ${body.selfPositioned ? "yes" : "no"}, LiveKit ${livekit}.`;
    } catch {
      return "";
    }
  }

  async function showFailure(state, detail) {
    setSlowNotice(false);
    setState(state, detail);
    const note = await adminNote();
    if (note) setState(state, `${detail || (STATUS[state] && STATUS[state][1]) || ""} ${note}`.trim());
  }

  function parseGains(body) {
    const rows = body && Array.isArray(body.gains) ? body.gains : [];
    const next = new Map();
    for (const entry of rows) {
      if (!entry || typeof entry !== "object") continue;
      const identity = String(entry.identity || "");
      if (!/^\d{17}$/.test(identity)) continue;
      const gain = Number(entry.gain);
      if (!Number.isFinite(gain) || gain < 0 || gain > 1) continue;
      const audible = entry.audible === true && gain > 0;
      next.set(identity, { gain: audible ? gain : 0, audible });
    }
    return next;
  }

  // Anonymous indicator: a count of nearby voice players and whether one of
  // them is talking. Names are never shown.
  function showNearby(count, someoneTalking) {
    if (!room) nearby.textContent = "Nobody yet.";
    else if (count === 0) nearby.textContent = "Nobody close enough to hear you.";
    else if (count === 1) nearby.textContent = "1 player nearby can hear you.";
    else nearby.textContent = `${count} players nearby can hear you.`;
    nearby.dataset.count = String(count);
    if (talking) talking.hidden = !(count > 0 && someoneTalking);
    if (host && (count !== nearbyCount || someoneTalking !== nearbyTalking)) {
      nearbyCount = count;
      nearbyTalking = someoneTalking;
      reportToApp(label.dataset.state);
    }
  }

  function applyVolumes() {
    const now = Date.now();
    for (const voice of heardVoices.values()) voice.talking = false;
    let heard = 0;
    let someoneTalking = false;
    if (room && room.remoteParticipants) {
      for (const participant of room.remoteParticipants.values()) {
        const row = latest.get(participant.identity);
        const inRange = Boolean(row && row.audible && row.gain > 0 && prefs.volume > 0);
        if (inRange && participant.isSpeaking) noteHeard(participant.identity, now);
        const volume = inRange ? row.gain * prefs.volume * voiceVolume(participant.identity) : 0;
        try {
          if (typeof participant.setVolume === "function") participant.setVolume(volume);
          if (participant.audioTrackPublications) {
            for (const publication of participant.audioTrackPublications.values()) {
              if (publication.track && typeof publication.track.setVolume === "function") publication.track.setVolume(volume);
            }
          }
        } catch { /* missing audio output must not stop the poll */ }
        if (inRange) {
          heard += 1;
          if (participant.isSpeaking) someoneTalking = true;
        }
      }
    }
    showNearby(heard, someoneTalking);
    renderHeard(now);
  }

  function silenceAll() {
    latest = new Map();
    applyVolumes();
  }

  function releaseMic() {
    setTalking(false);
    clearInterval(gateTimer);
    gateTimer = 0;
    speaking = false;
    if (gatedTrack) {
      try { gatedTrack.stop(); } catch { /* already stopped */ }
    }
    gatedTrack = null;
    if (rawStream) rawStream.getTracks().forEach((track) => { try { track.stop(); } catch { /* already stopped */ } });
    rawStream = null;
    if (audioContext) audioContext.close().catch(() => {});
    audioContext = null;
  }

  function clearTimers() {
    clearTimeout(refreshTimer);
    clearTimeout(reconnectTimer);
    clearInterval(pollTimer);
    pollTimer = 0;
  }

  async function disconnectRoom() {
    clearTimers();
    releaseMic();
    silenceAll();
    removeAllRemoteAudio();
    if (!room) return;
    refreshing = true;
    try { await room.disconnect(); } catch { /* already closed */ }
    refreshing = false;
  }

  function sampleLevel(analyser, samples) {
    if (typeof analyser.getFloatTimeDomainData === "function") {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
      return Math.sqrt(sum / samples.length);
    }
    const bytes = new Uint8Array(samples.length);
    analyser.getByteTimeDomainData(bytes);
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      const centered = (bytes[i] - 128) / 128;
      sum += centered * centered;
    }
    return Math.sqrt(sum / bytes.length);
  }

  function ensureGate() {
    if (gatedTrack && gatedTrack.readyState === "live" && audioContext && audioContext.state !== "closed") return;
    clearInterval(gateTimer);
    gateTimer = 0;
    if (audioContext && audioContext.state !== "closed") audioContext.close().catch(() => {});
    audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(rawStream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    const gain = audioContext.createGain();
    gain.gain.value = 0;
    const destination = audioContext.createMediaStreamDestination();
    source.connect(analyser);
    source.connect(gain);
    gain.connect(destination);
    const samples = new Float32Array(analyser.fftSize);
    let holdUntil = 0;
    gateTimer = setInterval(() => {
      if (!audioContext) return;
      if (!mayTalk() || audioContext.state !== "running") {
        micLevel = 0;
        gain.gain.setTargetAtTime(0, audioContext.currentTime, 0.01);
        speaking = false;
        return;
      }
      const rms = sampleLevel(analyser, samples);
      micLevel = rms;
      const now = performance.now();
      if (rms >= GATE_RMS) holdUntil = now + GATE_HOLD_MS;
      // Holding the talk button is the switch, so quiet speech is sent too.
      const open = pushToTalk || now < holdUntil;
      gain.gain.setTargetAtTime(open ? 1 : 0, audioContext.currentTime, 0.015);
      if (open !== speaking) {
        speaking = open;
        if (label.dataset.state === "on") setState("on");
      }
    }, 50);
    gatedTrack = destination.stream.getAudioTracks()[0];
  }

  async function publishMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const error = new Error("Microphone API is unavailable");
      error.name = "NotAllowedError";
      throw error;
    }
    if (!rawStream || !rawStream.getAudioTracks().some((track) => track.readyState === "live")) {
      releaseMic();
      const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } };
      try {
        rawStream = await navigator.mediaDevices.getUserMedia({ audio: prefs.micId ? { ...audio, deviceId: { exact: prefs.micId } } : audio, video: false });
      } catch (error) {
        // The chosen microphone was unplugged: fall back to the default one.
        if (!prefs.micId || (error.name !== "OverconstrainedError" && error.name !== "NotFoundError")) throw error;
        rawStream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
      }
    }
    ensureGate();
    if (audioContext.state === "suspended") await withTimeout(audioContext.resume(), UNLOCK_TIMEOUT_MS);
    if (audioContext.state !== "running") {
      const error = new Error("Microphone audio is suspended");
      error.name = "NotAllowedError";
      throw error;
    }
    const source = window.LivekitClient.Track.Source.Microphone;
    const publications = room.localParticipant.audioTrackPublications;
    let published = false;
    if (publications) {
      for (const publication of publications.values()) {
        if (publication.track && publication.track.mediaStreamTrack === gatedTrack) published = true;
      }
    }
    if (!published) {
      await room.localParticipant.publishTrack(gatedTrack, { source, dtx: true, red: true });
    }
    gatedTrack.enabled = mayTalk();
  }

  function scheduleRefresh(expiresAt) {
    clearTimeout(refreshTimer);
    const expires = Date.parse(expiresAt || "");
    const delay = Number.isFinite(expires) ? Math.max(15000, expires - Date.now() - 5 * 60 * 1000) : 20 * 60 * 1000;
    refreshTimer = setTimeout(() => { enqueue(() => refreshSession()); }, delay);
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { pollGains(); }, GAIN_POLL_MS);
  }

  async function pollGains() {
    if (leaving || !room) return;
    try {
      const result = await requestGains();
      if (!result.ok) {
        silenceAll();
        const code = result.body && result.body.code;
        if (code === "NOT_ON_SERVER" || code === "SNAPSHOT_STALE" || code === "SNAPSHOT_UNAVAILABLE" || result.status === 401 || result.status === 404) {
          await disconnectRoom();
          const failure = failureState(result);
          await showFailure(failure.state, failure.detail);
        }
        return;
      }
      latest = parseGains(result.body);
      setSlowNotice(result.body.positionsSlow === true);
      applyVolumes();
    } catch {
      silenceAll();
    }
  }

  function bindRoom(nextRoom) {
    const events = window.LivekitClient.RoomEvent;
    nextRoom.on(events.ParticipantConnected, (participant) => {
      try { if (typeof participant.setVolume === "function") participant.setVolume(0); } catch { /* ignore */ }
    });
    nextRoom.on(events.TrackSubscribed, (track, publication, participant) => {
      try { if (typeof track.setVolume === "function") track.setVolume(0); } catch { /* ignore */ }
      try { attachRemoteAudio(track, participant); } catch { /* a failed attach must not stop the room */ }
      applyVolumes();
    });
    if (events.ActiveSpeakersChanged) nextRoom.on(events.ActiveSpeakersChanged, () => { applyVolumes(); });
    nextRoom.on(events.TrackUnsubscribed, (track) => {
      try { detachRemoteAudio(track); } catch { /* already detached */ }
    });
    nextRoom.on(events.Disconnected, () => {
      removeAllRemoteAudio();
      if (leaving || refreshing || connectFailed) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => { enqueue(() => refreshSession()); }, 2000);
    });
    nextRoom.on(events.AudioPlaybackStatusChanged, () => {
      if (!nextRoom.canPlaybackAudio && !leaving) {
        enableButton.hidden = false;
        enableButton.textContent = "Enable sound";
      } else if (nextRoom.canPlaybackAudio && (label.dataset.state === "on" || label.dataset.state === "muted")) {
        setState(label.dataset.state);
      }
    });
  }

  async function connectSession() {
    if (!window.LivekitClient || !window.LivekitClient.Room) {
      setState("offline", "Voice could not load. Refresh this page.");
      return;
    }
    if (!room) {
      room = new window.LivekitClient.Room();
      bindRoom(room);
    }
    connectFailed = false;
    if (room.state !== "connected") await room.connect(session.url, session.token);
    try { await withTimeout(room.startAudio(), UNLOCK_TIMEOUT_MS); } catch { /* a later click calls startAudio */ }
    await publishMic();
    micAttempts = 0;
    reportDevices();
    if (!muted) setState("on");
    else setState("muted");
    scheduleRefresh(session.expiresAt);
    startPolling();
    await pollGains();
  }

  async function refreshSession() {
    if (leaving) return;
    const result = await requestToken();
    if (!result.ok) {
      connectFailed = true;
      await disconnectRoom();
      const failure = failureState(result);
      await showFailure(failure.state, failure.detail);
      return;
    }
    rememberSession(result.body);
    if (!room || !window.LivekitClient) {
      setState("connecting");
      await connectSession();
      return;
    }
    refreshing = true;
    try {
      connectFailed = false;
      if (room.state === "connected") await room.disconnect();
      await room.connect(session.url, session.token);
      await publishMic();
    } catch (error) {
      connectFailed = true;
      await reportJoinError(error);
      return;
    } finally {
      refreshing = false;
    }
    scheduleRefresh(session.expiresAt);
    applyVolumes();
    if (!muted) setState("on");
  }

  function safeErrorName(error) {
    const name = error && error.name;
    return typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "Error";
  }

  function mediaProblem(error) {
    const name = error && error.name;
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") return "blocked";
    if (name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError" || name === "AbortError") return "mic";
    return "";
  }

  async function reportJoinError(error) {
    if (error && error.name === "AudioLockedError") {
      // The browser wants a click before audio can start. This is not a
      // microphone denial, so it must not use up the soft mic retry.
      await showFailure("connecting", "Click Enable microphone to start. The microphone then stays on while this tab is open.");
      return;
    }
    const kind = mediaProblem(error);
    const name = safeErrorName(error);
    if (kind === "blocked") {
      micAttempts += 1;
      await showFailure(micAttempts > 1 ? "blocked" : "connecting", "Click Enable microphone to start. The microphone then stays on while this tab is open.");
      return;
    }
    if (kind === "mic") {
      await showFailure("mic", `The microphone could not be opened (${name}). Another app may be using it.`);
      return;
    }
    await showFailure("livekit", `The voice room did not connect (${name}). The snapshot check had already allowed a token.`);
  }

  function micPublished() {
    if (!gatedTrack || gatedTrack.readyState !== "live") return false;
    const publications = room && room.localParticipant && room.localParticipant.audioTrackPublications;
    if (!publications) return false;
    for (const publication of publications.values()) {
      if (publication.track && publication.track.mediaStreamTrack === gatedTrack) return true;
    }
    return false;
  }

  async function startVoice() {
    if (leaving) return;
    if (room && room.canPlaybackAudio === false && typeof room.startAudio === "function") {
      try { await withTimeout(room.startAudio(), UNLOCK_TIMEOUT_MS); } catch { /* the button can be pressed again */ }
    }
    // Only a fully started session (mic published, audio running, gains
    // polling) can skip the connect path. Anything less, such as an
    // auto-start or token refresh that stalled on audio unlock, reconnects.
    if (session && room && room.state === "connected" && pollTimer && micPublished()) {
      if (audioContext && audioContext.state === "suspended") {
        try { await withTimeout(audioContext.resume(), UNLOCK_TIMEOUT_MS); } catch { /* checked below */ }
      }
      if (audioContext && audioContext.state === "running") {
        setState(muted ? "muted" : "on");
        return;
      }
    }
    setState("connecting");
    const result = session ? { ok: true, body: session } : await requestToken();
    if (!result.ok) {
      const failure = failureState(result);
      await showFailure(failure.state, failure.detail);
      return;
    }
    rememberSession(result.body);
    try {
      await connectSession();
    } catch (error) {
      connectFailed = true;
      await reportJoinError(error);
    }
  }

  // Unlock audio inside the click itself: a queued task may run after the
  // browser has stopped counting the click as a user gesture.
  function unlockAudioNow() {
    try {
      if (room && typeof room.startAudio === "function") Promise.resolve(room.startAudio()).catch(() => {});
    } catch { /* ignore */ }
    try {
      if (audioContext && audioContext.state === "suspended") audioContext.resume().catch(() => {});
    } catch { /* ignore */ }
  }

  enableButton.addEventListener("click", () => {
    unlockAudioNow();
    enqueue(() => startVoice());
  });
  muteButton.addEventListener("click", () => {
    setMuted(!muted);
  });

  if (modeSelect) {
    if (host) modeSelect.disabled = true;
    modeSelect.value = pushToTalk ? "push" : "open";
    modeSelect.addEventListener("change", () => { setPushToTalk(modeSelect.value === "push"); });
  }
  if (talkButton) {
    talkButton.addEventListener("pointerdown", (event) => {
      if (event.button) return;
      event.preventDefault();
      // Keep the hold when a finger slides off the button.
      try { talkButton.setPointerCapture(event.pointerId); } catch { /* not supported */ }
      setTalking(true);
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
      talkButton.addEventListener(name, () => { setTalking(false); });
    }
    talkButton.addEventListener("contextmenu", (event) => { event.preventDefault(); });
  }
  const isTalkKey = (event) => event.code === TALK_KEY
    || (event.target === talkButton && (event.code === "Space" || event.code === "Enter"));
  document.addEventListener("keydown", (event) => {
    if (!pushToTalk || !isTalkKey(event) || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName || "") && event.target.type !== "range") return;
    event.preventDefault();
    if (!event.repeat) setTalking(true);
  });
  document.addEventListener("keyup", (event) => { if (isTalkKey(event)) setTalking(false); });
  // Never leave the microphone sending when the page loses the key or finger.
  window.addEventListener("blur", () => { setTalking(false); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) setTalking(false); });

  if (host) {
    host.onCommand((command) => {
      if (command && typeof command === "object" && command.type === "config") {
        prefs.micId = typeof command.micId === "string" ? command.micId : "";
        prefs.speakerId = typeof command.speakerId === "string" ? command.speakerId : "";
        prefs.volume = Number.isFinite(command.volume) ? Math.min(1, Math.max(0, command.volume)) : 1;
        for (const element of remoteAudio) {
          if (typeof element.setSinkId === "function") element.setSinkId(prefs.speakerId || "default").catch(() => {});
        }
        applyVolumes();
        return;
      }
      if (command === "toggle-mute") setMuted(!muted);
      else if (command === "mute") setMuted(true);
      else if (command === "unmute") setMuted(false);
    });
    // Mic and incoming levels for the dashboard meters, about ten times a second.
    setInterval(() => {
      let incoming = 0;
      if (room && room.remoteParticipants) {
        for (const participant of room.remoteParticipants.values()) {
          const row = latest.get(participant.identity);
          if (row && row.audible && row.gain > 0) incoming = Math.max(incoming, (Number(participant.audioLevel) || 0) * row.gain);
        }
      }
      // Speech RMS sits around 0.02-0.25; scale it so normal talking fills most of the bar.
      try { host.reportLevels({ mic: Math.min(1, micLevel * 4), incoming: Math.min(1, incoming) }); } catch { /* closing */ }
    }, 100);
  }
  window.addEventListener("pagehide", () => {
    leaving = true;
    clearTimers();
    releaseMic();
    removeAllRemoteAudio();
    if (room) room.disconnect();
  });

  enqueue(async () => {
    setState("checking");
    try {
      const result = await requestToken();
      if (!result.ok) {
        const failure = failureState(result);
        await showFailure(failure.state, failure.detail);
        return;
      }
      rememberSession(result.body);
      await startVoice();
    } catch {
      setState("offline");
    }
  });
}());
