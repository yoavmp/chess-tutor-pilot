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
const chapterPicker = document.getElementById("chapter-picker");
const chapterPicker1Btn = document.getElementById("chapter-picker-1");
const chapterPicker2Btn = document.getElementById("chapter-picker-2");
const chapterPicker3Btn = document.getElementById("chapter-picker-3");
const chapterPicker4Btn = document.getElementById("chapter-picker-4");
const lessonHeaderTitle = document.getElementById("lesson-header-title");
const finishedMessage = document.getElementById("finished-message");

// WP13: which chapter title names what, shared by the header and the
// finished-screen text -- same two labels the Mac course's own
// select.html uses.
const CHAPTER_TITLES = {
  chapter1: "קורס שח-מט למתחילים -- פרק 1",
  chapter2: "קורס שח-מט למתחילים -- פרק 2",
  chapter3: "קורס שח-מט למתחילים -- פרק 3",
  chapter4: "קורס שח-מט למתחילים -- פרק 4",
};
const CHAPTER_FINISHED_MESSAGES = {
  chapter1: "סיימתם את פרק 1 של קורס שח-מט למתחילים. תודה שהשתתפתם בגרסת הניסיון.",
  chapter2: "סיימתם את פרק 2 של קורס שח-מט למתחילים. תודה שהשתתפתם בגרסת הניסיון.",
  chapter3: "סיימתם את פרק 3 של קורס שח-מט למתחילים. תודה שהשתתפתם בגרסת הניסיון.",
  chapter4: "סיימתם את פרק 4 של קורס שח-מט למתחילים. תודה שהשתתפתם בגרסת הניסיון.",
};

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

function showFinished(chapter) {
  gate.hidden = true;
  chapterPicker.hidden = true;
  lessonShell.hidden = true;
  finishedMessage.textContent = CHAPTER_FINISHED_MESSAGES[chapter];
  finishedShell.hidden = false;
}

async function enterChapter(curriculumData, chapter) {
  runner.init(curriculumData, chapter);
  if (runner.isFinished()) {
    showFinished(chapter);
    return;
  }
  gate.hidden = true;
  chapterPicker.hidden = true;
  lessonHeaderTitle.textContent = CHAPTER_TITLES[chapter];
  lessonShell.hidden = false;
  // A fresh import() per chapter switch would re-run curriculum.js's
  // own top-level IIFE against stale module state from a previous
  // chapter in the same tab -- reload instead, exactly like every
  // in-lesson state change already does (advanceOrShowError, resets).
  await import("./curriculum.js");
}

// WP13: an ordinary, learner-facing chapter picker -- shown once the
// content is decrypted, unless an in-progress Chapter 1 session
// already exists in this tab (its own sessionStorage key), in which
// case that session resumes directly, preserving "Chapter 1 remains
// reachable via the existing public URL" for anyone already mid-lesson.
let pendingCurriculumData = null;

function showChapterPicker(curriculumData) {
  pendingCurriculumData = curriculumData;
  gate.hidden = true;
  chapterPicker.hidden = false;
}

async function startLesson(curriculumData) {
  // WP14 item 10: a tester-menu jump into the *other* chapter must
  // survive a refresh -- this marker (set on every init()) says which
  // chapter was active most recently, so it's consulted before the
  // original chapter1-then-chapter2-progress heuristic below, which
  // would otherwise always prefer chapter 1 once both have progress.
  const last = runner.lastActiveChapter();
  if (last === "chapter1" && runner.hasChapter1Progress()) {
    await enterChapter(curriculumData, "chapter1");
    return;
  }
  if (last === "chapter2" && runner.hasChapter2Progress()) {
    await enterChapter(curriculumData, "chapter2");
    return;
  }
  if (last === "chapter3" && runner.hasChapter3Progress()) {
    await enterChapter(curriculumData, "chapter3");
    return;
  }
  if (last === "chapter4" && runner.hasChapter4Progress()) {
    await enterChapter(curriculumData, "chapter4");
    return;
  }
  if (runner.hasChapter1Progress()) {
    await enterChapter(curriculumData, "chapter1");
    return;
  }
  if (runner.hasChapter2Progress()) {
    await enterChapter(curriculumData, "chapter2");
    return;
  }
  if (runner.hasChapter3Progress()) {
    await enterChapter(curriculumData, "chapter3");
    return;
  }
  if (runner.hasChapter4Progress()) {
    await enterChapter(curriculumData, "chapter4");
    return;
  }
  showChapterPicker(curriculumData);
}

chapterPicker1Btn.addEventListener("click", function () {
  enterChapter(pendingCurriculumData, "chapter1");
});
chapterPicker2Btn.addEventListener("click", function () {
  enterChapter(pendingCurriculumData, "chapter2");
});
chapterPicker3Btn.addEventListener("click", function () {
  enterChapter(pendingCurriculumData, "chapter3");
});
chapterPicker4Btn.addEventListener("click", function () {
  enterChapter(pendingCurriculumData, "chapter4");
});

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
