// Entry point for the static pilot: a client-side password gate (PBKDF2
// + AES-GCM over Web Crypto -- the AES-GCM auth tag check doubles as the
// password check, so there is no separate "is this the right password"
// comparison anywhere) guarding an encrypted bundle of the Session 1
// course content (data/content.enc.json, built by build/encrypt.mjs from
// a source file that is never published -- see that script's header).
//
// Decrypted content and lesson progress both live only in this browser's
// sessionStorage: nothing is sent anywhere, and everything is gone once
// the tab closes. See js/curriculum_runner.js for the state machine and
// js/local_api.js for why no fetch() here ever leaves the origin.
import * as runner from "./curriculum_runner.js";
import "./board.js";

const CONTENT_CACHE_KEY = "chessTutorPilotContent";

const gate = document.getElementById("pilot-gate");
const form = document.getElementById("pilot-gate-form");
const passwordInput = document.getElementById("password");
const errorEl = document.getElementById("password-error");
const lessonShell = document.getElementById("lesson-shell");
const finishedShell = document.getElementById("finished-shell");

function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function decryptBundle(password, bundle) {
  const salt = fromBase64(bundle.salt);
  const iv = fromBase64(bundle.iv);
  const ciphertext = fromBase64(bundle.ciphertext);
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: bundle.iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  // A wrong password derives a different key; AES-GCM's own auth-tag
  // verification then fails inside decrypt() -- that failure *is* the
  // password check, not a separate comparison against anything stored.
  const plaintextBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintextBuf));
}

function showFinished() {
  gate.hidden = true;
  lessonShell.hidden = true;
  finishedShell.hidden = false;
}

async function startLesson(curriculumData) {
  runner.init(curriculumData);
  if (runner.isFinished()) {
    showFinished();
    return;
  }
  gate.hidden = true;
  lessonShell.hidden = false;
  await import("./curriculum.js");
}

async function boot() {
  let cached = null;
  try {
    const raw = sessionStorage.getItem(CONTENT_CACHE_KEY);
    if (raw) cached = JSON.parse(raw);
  } catch {
    // Private browsing / storage blocked: falls through to the
    // password gate every time, same as a fresh tab.
  }
  if (cached) {
    await startLesson(cached);
    return;
  }
  gate.hidden = false;
}

form.addEventListener("submit", async function (event) {
  event.preventDefault();
  errorEl.hidden = true;
  const submitBtn = form.querySelector("button[type=submit]");
  submitBtn.disabled = true;
  const password = passwordInput.value;

  try {
    const res = await fetch(new URL("../data/content.enc.json", import.meta.url));
    const bundle = await res.json();
    const data = await decryptBundle(password, bundle);
    try {
      sessionStorage.setItem(CONTENT_CACHE_KEY, JSON.stringify(data));
    } catch {
      // Storage blocked: the lesson still runs for this one page view,
      // it just re-asks for the password after any reload.
    }
    await startLesson(data);
  } catch (err) {
    errorEl.textContent = "סיסמה שגויה, או שהתוכן לא נטען כראוי. נסו שוב.";
    errorEl.hidden = false;
    submitBtn.disabled = false;
    passwordInput.focus();
  }
});

boot();
