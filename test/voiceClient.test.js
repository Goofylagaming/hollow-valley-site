"use strict";
// Runs the real voice page script against a small fake page and voice room.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../public/assets/voice.js"), "utf8");
const page = fs.readFileSync(path.join(__dirname, "../public/voice.html"), "utf8");
const NEAR = "76561198000000001";
const FAR = "76561198000000002";

function element(tag = "div") {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(), dataset: {}, attributes: {}, children: [], hidden: false, textContent: "", value: "", parent: null, isConnected: true,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    fire(type, event = {}) { for (const fn of listeners[type] || []) fn({ target: this, preventDefault() {}, ...event }); },
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
    setPointerCapture() {}, pause() {},
  };
}

function participant(identity) {
  return { identity, isSpeaking: false, audioLevel: 0, volume: null, audioTrackPublications: new Map(), setVolume(v) { this.volume = v; } };
}

async function open({ mode = null, host = null } = {}) {
  const ids = {};
  for (const match of page.matchAll(/id="(voice-[a-z-]+)"/g)) ids[match[1]] = element(match[1] === "voice-mode" ? "select" : "div");
  const document = Object.assign(element("document"), { hidden: false, body: element("body"), getElementById: (id) => ids[id] || null, createElement: element });
  const store = new Map(mode ? [["hv-voice-mode", mode]] : []);
  const intervals = [];
  const clock = { now: 1_000_000 };
  const gains = { list: [] };
  const sent = { enabled: true, readyState: "live", stop() { this.readyState = "ended"; } };
  const gate = { value: null, setTargetAtTime(v) { this.value = v; } };
  const mic = { level: 0 };
  const remotes = new Map([[NEAR, participant(NEAR)], [FAR, participant(FAR)]]);
  class Room {
    constructor() {
      this.state = "disconnected"; this.canPlaybackAudio = true; this.remoteParticipants = remotes;
      this.localParticipant = { audioTrackPublications: new Map(), publishTrack: async (track) => { this.localParticipant.audioTrackPublications.set("mic", { track: { mediaStreamTrack: track } }); } };
    }
    on() {} async connect() { this.state = "connected"; } async disconnect() { this.state = "disconnected"; } async startAudio() {}
  }
  class AudioContext {
    constructor() { this.state = "running"; this.currentTime = 0; }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { getFloatTimeDomainData(samples) { samples.fill(mic.level); } }; }
    createGain() { return { gain: gate, connect() {} }; }
    createMediaStreamDestination() { return { stream: { getAudioTracks: () => [sent] } }; }
    async close() { this.state = "closed"; } async resume() {}
  }
  const window = Object.assign(element("window"), {
    hvCompanion: host, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    LivekitClient: { Room, RoomEvent: { ParticipantConnected: "a", TrackSubscribed: "b", TrackUnsubscribed: "c", Disconnected: "d", AudioPlaybackStatusChanged: "e" }, Track: { Source: { Microphone: "mic" } } },
  });
  const raw = { readyState: "live", stop() {} };
  vm.runInNewContext(source, {
    window, document, AudioContext, performance: { now: () => clock.now }, Date: Object.assign(class extends Date {}, { now: () => clock.now }),
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [raw], getAudioTracks: () => [raw] }) } },
    setTimeout: () => 0, clearTimeout() {}, clearInterval() {},
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    fetch: async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith("token") ? { url: "wss://voice.test", token: "t" } : { gains: gains.list }) }),
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 20; i += 1) await settle();
  const tick = async (ms) => { for (const timer of intervals.filter((t) => t.ms === ms)) timer.fn(); for (let i = 0; i < 5; i += 1) await settle(); };
  return { ids, document, window, store, sent, gate, mic, gains, clock, remotes, gateTick: () => tick(50), poll: () => tick(1000) };
}

test("open mic stays the default and still waits for speech", async () => {
  const p = await open();
  assert.equal(p.ids["voice-status-label"].textContent, "Mic on");
  assert.equal(p.ids["voice-talk"].hidden, true);
  await p.gateTick();
  assert.equal(p.gate.value, 0);
  p.mic.level = 0.5;
  await p.gateTick();
  assert.equal(p.gate.value, 1);
  p.document.fire("keydown", { code: "KeyV" });
  assert.equal(p.ids["voice-status-label"].textContent, "Mic on");
});

test("push to talk sends nothing until the button is held", async () => {
  const p = await open({ mode: "push" });
  p.mic.level = 0.5;
  await p.gateTick();
  assert.equal(p.sent.enabled, false);
  assert.equal(p.gate.value, 0);
  assert.equal(p.ids["voice-status-label"].textContent, "Push to talk");
  assert.equal(p.ids["voice-talk"].hidden, false);
  p.ids["voice-talk"].fire("pointerdown", { button: 0, pointerId: 1 });
  await p.gateTick();
  assert.equal(p.sent.enabled, true);
  assert.equal(p.gate.value, 1);
  p.ids["voice-talk"].fire("pointerup");
  await p.gateTick();
  assert.equal(p.sent.enabled, false);
  assert.equal(p.gate.value, 0);
});

test("the talk key stops when released, when the page loses focus or is hidden, and never beats mute", async () => {
  const p = await open({ mode: "push" });
  const press = () => p.document.fire("keydown", { code: "KeyV" });
  press();
  assert.equal(p.sent.enabled, true);
  p.document.fire("keyup", { code: "KeyV" });
  assert.equal(p.sent.enabled, false);
  press();
  p.window.fire("blur");
  assert.equal(p.sent.enabled, false);
  press();
  p.document.hidden = true;
  p.document.fire("visibilitychange");
  assert.equal(p.sent.enabled, false);
  press();
  p.ids["voice-mute"].fire("click");
  assert.equal(p.sent.enabled, false);
  press();
  assert.equal(p.sent.enabled, false);
});

test("the microphone choice is remembered and applies at once", async () => {
  const p = await open();
  p.ids["voice-mode"].value = "push";
  p.ids["voice-mode"].fire("change");
  assert.equal(p.sent.enabled, false);
  assert.equal(p.store.get("hv-voice-mode"), "push");
  p.ids["voice-mode"].value = "open";
  p.ids["voice-mode"].fire("change");
  assert.equal(p.sent.enabled, true);
});

test("the Windows app keeps open mic, because it has its own hold-to-talk", async () => {
  const host = { voiceHost: true, reportState() {}, reportLevels() {}, onCommand() {} };
  const p = await open({ mode: "push", host });
  assert.equal(p.sent.enabled, true);
  assert.equal(p.ids["voice-talk"].hidden, true);
  assert.equal(p.ids["voice-mode"].disabled, true);
});

test("a voice is listed by number only after it is heard, and its volume scales distance", async () => {
  const p = await open();
  const list = p.ids["voice-heard-list"];
  p.gains.list = [{ identity: NEAR, gain: 0.8, audible: true }, { identity: FAR, gain: 0, audible: false }];
  p.remotes.get(FAR).isSpeaking = true;
  await p.poll();
  assert.equal(list.children.length, 0, "someone near but silent, or talking out of range, is not listed");
  p.remotes.get(NEAR).isSpeaking = true;
  await p.poll();
  assert.equal(list.children.length, 1);
  const [name, slider, note] = list.children[0].children;
  assert.equal(name.textContent, "Voice 1");
  assert.equal(note.textContent, "Talking");
  assert.doesNotMatch(JSON.stringify([name.textContent, slider.id, name.htmlFor]), /7656/);
  assert.equal(p.remotes.get(NEAR).volume, 0.8);
  slider.value = "50";
  slider.fire("input");
  assert.equal(p.remotes.get(NEAR).volume, 0.4);
  slider.value = "0";
  slider.fire("input");
  assert.equal(p.remotes.get(NEAR).volume, 0);
  assert.match(p.ids["voice-nearby"].textContent, /^1 player nearby/, "a silenced player can still hear you");
});

test("walking away does not remove a voice early, and its volume is kept for next time", async () => {
  const p = await open();
  const list = p.ids["voice-heard-list"];
  p.gains.list = [{ identity: NEAR, gain: 1, audible: true }];
  p.remotes.get(NEAR).isSpeaking = true;
  await p.poll();
  list.children[0].children[1].value = "25";
  list.children[0].children[1].fire("input");
  p.gains.list = [];
  p.remotes.get(NEAR).isSpeaking = false;
  p.clock.now += 30_000;
  await p.poll();
  assert.equal(list.children.length, 1);
  p.clock.now += 31_000;
  await p.poll();
  assert.equal(list.children.length, 0);
  assert.equal(p.ids["voice-heard"].hidden, true);
  p.gains.list = [{ identity: NEAR, gain: 1, audible: true }];
  p.remotes.get(NEAR).isSpeaking = true;
  await p.poll();
  assert.equal(list.children[0].children[0].textContent, "Voice 1");
  assert.equal(p.remotes.get(NEAR).volume, 0.25);
});
