// Language configuration for the chatbot.
//  - locale:    sent to the backend for chat / TTS / STT
//  - ttsVoice:  optional exact Google TTS voice name. Only set where we want a specific premium voice;
//               languages without it keep the backend's default voice (unchanged behaviour).
//  - sttMode:   "backend" => record audio and transcribe via /api/speech/stt (Google Cloud STT);
//               otherwise the browser's SpeechRecognition is used.
export const SUPPORTED_LANGUAGES = {
  en: {
    locale: "en-IN",
    label: "English",
    nativeName: "English",
    englishName: "English",
    badge: "EN",
    greeting: "Hello",
    voice: "Achird",
  },
  hi: {
    locale: "hi-IN",
    label: "हिन्दी (Hindi)",
    nativeName: "हिन्दी",
    englishName: "Hindi",
    badge: "हि",
    greeting: "नमस्ते",
    voice: "Achird",
  },
  te: {
    locale: "te-IN",
    label: "తెలుగు (Telugu)",
    nativeName: "తెలుగు",
    englishName: "Telugu",
    badge: "తె",
    greeting: "నమస్కారం",
    voice: "Achird",
    sttMode: "backend",
  },
  vi: {
    locale: "vi-VN",
    label: "Tiếng Việt (Vietnamese)",
    nativeName: "Tiếng Việt",
    englishName: "Vietnamese",
    badge: "VI",
    greeting: "Xin chào",
    voice: "Achird",
    // Google Chirp 3 HD — most natural, human-like female Vietnamese voice.
    ttsVoice: "vi-VN-Chirp3-HD-Aoede",
    sttMode: "backend",
  },
};

export const DEFAULT_LANGUAGE = "en";

export const getLanguageLocale = (language) =>
  SUPPORTED_LANGUAGES[language]?.locale ?? SUPPORTED_LANGUAGES[DEFAULT_LANGUAGE].locale;

export const getLanguageVoice = (language) =>
  SUPPORTED_LANGUAGES[language]?.voice ?? SUPPORTED_LANGUAGES[DEFAULT_LANGUAGE].voice;

export const getLanguageLabel = (language) =>
  SUPPORTED_LANGUAGES[language]?.label ?? SUPPORTED_LANGUAGES[DEFAULT_LANGUAGE].label;

/** Exact TTS voice name for the language, or null to let the backend choose its default. */
export const getLanguageTtsVoice = (language) => SUPPORTED_LANGUAGES[language]?.ttsVoice ?? null;

/** True when voice input for this language should be transcribed by the backend (Google Cloud STT). */
export const usesBackendSTT = (language) => SUPPORTED_LANGUAGES[language]?.sttMode === "backend";
