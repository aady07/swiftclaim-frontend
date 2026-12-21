import SpeechRecognition, { useSpeechRecognition } from 'react-speech-recognition';
import { getLanguageLocale, getLanguageTtsVoice, usesBackendSTT } from '../utils/languageUtils';

// ---------------------------------------------------------------------------
// Text-to-speech playback pipeline (shared by every hook instance)
//
// To keep latency low, a reply is split into sentence-sized chunks. All chunks are requested
// in parallel and played back in order, so the first sentence starts as soon as it is ready
// instead of waiting for the whole reply. Recent audio is cached, and a new reply (or muting)
// stops whatever is currently playing so voices never overlap.
// ---------------------------------------------------------------------------
const TTS_URL = 'https://uat-api.miraista.com/api/speech/tts';
const TTS_CACHE_LIMIT = 40;
const FIRST_CHUNK_TARGET = 80;  // keep the first chunk short so audio starts quickly
const CHUNK_TARGET = 260;       // later chunks can be longer for smoother prosody
const SENTENCE_TERMINATORS = '.!?…।';
const ttsCache = new Map();     // key -> Promise<objectUrl | null>
let playbackToken = 0;
let currentPlayback = null;     // { audio, finish }

const hasSpeakableContent = (s) => /[\p{L}\p{N}]/u.test(s);

// Split on sentence terminators that are followed by whitespace (so "98.5%" or "v1.2" stay intact)
// and on line breaks.
const splitIntoSentences = (text) => {
  const sentences = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') {
      if (current.trim()) sentences.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
    const next = text[i + 1];
    if (SENTENCE_TERMINATORS.includes(ch) && (next === undefined || /\s/.test(next))) {
      sentences.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) sentences.push(current.trim());
  return sentences;
};

// Break a very long sentence at commas so a single run-on sentence doesn't delay playback.
const splitLongSentence = (sentence) => {
  if (sentence.length <= CHUNK_TARGET) return [sentence];
  const parts = [];
  let current = '';
  sentence.split(/(?:,\s+)/).forEach((piece, idx, arr) => {
    const withComma = idx < arr.length - 1 ? `${piece},` : piece;
    if (current && (current.length + withComma.length + 1) > CHUNK_TARGET) {
      parts.push(current);
      current = withComma;
    } else {
      current = current ? `${current} ${withComma}` : withComma;
    }
  });
  if (current) parts.push(current);
  return parts;
};

export const splitTextForSpeech = (text) => {
  if (!text || typeof text !== 'string') return [];
  const pieces = splitIntoSentences(text)
    .flatMap(splitLongSentence)
    .filter(hasSpeakableContent);

  const chunks = [];
  let current = '';
  pieces.forEach((piece) => {
    const target = chunks.length === 0 ? FIRST_CHUNK_TARGET : CHUNK_TARGET;
    if (current && (current.length + piece.length + 1) > target) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current} ${piece}` : piece;
    }
  });
  if (current) chunks.push(current);
  return chunks;
};

const fetchSpeechAudioUrl = (text, locale, voice) => {
  const key = `${locale}|${voice || ''}|${text}`;
  if (ttsCache.has(key)) {
    const cached = ttsCache.get(key);
    ttsCache.delete(key);
    ttsCache.set(key, cached); // refresh LRU position
    return cached;
  }

  const formData = new FormData();
  formData.append('text', text);
  formData.append('language', locale);
  if (voice) formData.append('voice', voice);
  console.log('[TTS] Sending request to /speech/tts', { url: TTS_URL, payload: { text, language: locale, voice } });

  const request = fetch(TTS_URL, { method: 'POST', body: formData })
    .then((response) => {
      if (!response.ok) throw new Error(`TTS API error: ${response.status}`);
      return response.blob();
    })
    .then((blob) => (blob && blob.size ? URL.createObjectURL(blob) : null))
    .catch((err) => {
      console.error('TTS error:', err);
      ttsCache.delete(key); // don't cache failures
      return null;
    });

  ttsCache.set(key, request);
  while (ttsCache.size > TTS_CACHE_LIMIT) {
    const oldestKey = ttsCache.keys().next().value;
    const oldest = ttsCache.get(oldestKey);
    ttsCache.delete(oldestKey);
    oldest.then((url) => url && URL.revokeObjectURL(url));
  }
  return request;
};

export const stopSpeaking = () => {
  playbackToken += 1;
  if (currentPlayback) {
    const { audio, finish } = currentPlayback;
    currentPlayback = null;
    try {
      audio.pause();
    } catch (err) {
      // ignore
    }
    finish();
  }
};

const playAudioUrl = (url, token) => new Promise((resolve) => {
  if (token !== playbackToken) {
    resolve();
    return;
  }
  const audio = new window.Audio(url);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (currentPlayback && currentPlayback.audio === audio) currentPlayback = null;
    resolve();
  };
  currentPlayback = { audio, finish };
  audio.onended = finish;
  audio.onerror = finish;
  const playPromise = audio.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch((err) => {
      console.warn('[TTS] Audio playback was blocked or failed:', err);
      finish();
    });
  }
});

const playSpeechChunks = async (chunks, locale, voice) => {
  stopSpeaking(); // a new reply replaces anything still playing
  const token = playbackToken;
  const audioUrls = chunks.map((chunk) => fetchSpeechAudioUrl(chunk, locale, voice));
  for (let i = 0; i < audioUrls.length; i++) {
    const url = await audioUrls[i];
    if (token !== playbackToken) return; // interrupted (new reply or muted)
    if (url) await playAudioUrl(url, token);
  }
};

// Browser SpeechRecognition state (for Hindi and English)
let isProcessing = false;
let recognitionTimeout = null;
let speechBuffer = '';
let lastSpeechTime = 0;
const MIN_SPEECH_DURATION = 500; // Minimum duration in ms to consider as valid speech
let isSending = false; // Flag to prevent multiple sends
let finalTranscriptBuffer = ''; // Buffer for final transcript

// Audio recording for backend STT (Telugu, Vietnamese)
let isRecording = false;
let mediaRecorder = null;
let audioChunks = [];
let audioStream = null;
let recordingStartTime = 0;

export const useSpeechService = (language) => {
  const { transcript, listening, resetTranscript, browserSupportsSpeechRecognition } = useSpeechRecognition();
  const t = (englishText, hindiText, teluguText = englishText, vietnameseText = englishText) => {
    if (language === "vi") return vietnameseText;
    if (language === "hi") return hindiText;
    if (language === "te") return teluguText;
    return englishText;
  };

  // Backend STT (Telugu, Vietnamese) or browser SpeechRecognition (Hindi/English)
  const useBackendSTT = usesBackendSTT(language);

  const speak = async (text, isMuted) => {
    if (isMuted) return;
    try {
      const chunks = splitTextForSpeech(text);
      if (!chunks.length) return;
      await playSpeechChunks(chunks, getLanguageLocale(language), getLanguageTtsVoice(language));
    } catch (err) {
      console.error('TTS error:', err);
    }
  };

  const getSupportedMimeType = () => {
    if (typeof window === 'undefined' || !window.MediaRecorder) {
      return null;
    }

    const preferredTypes = [
      'audio/mpeg',
      'audio/webm;codecs=opus',
      'audio/ogg;codecs=opus',
      'audio/webm',
      'audio/ogg'
    ];

    return preferredTypes.find(type => window.MediaRecorder.isTypeSupported(type)) || null;
  };

  const getExtensionFromMime = (mimeType = '') => {
    if (!mimeType) return 'webm';
    const cleaned = mimeType.split(';')[0];
    const parts = cleaned.split('/');
    return parts[1] || 'webm';
  };

  const mixToMono = (audioBuffer) => {
    if (audioBuffer.numberOfChannels === 1) {
      return audioBuffer.getChannelData(0);
    }
    const length = audioBuffer.length;
    const result = new Float32Array(length);
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
      const channelData = audioBuffer.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        result[i] += channelData[i] / audioBuffer.numberOfChannels;
      }
    }
    return result;
  };

  const resampleToTargetRate = (samples, originalRate, targetRate) => {
    if (originalRate === targetRate) {
      return samples;
    }
    const sampleRateRatio = originalRate / targetRate;
    const newLength = Math.round(samples.length / sampleRateRatio);
    const resampledSamples = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const sampleIndex = i * sampleRateRatio;
      const before = Math.floor(sampleIndex);
      const after = Math.min(Math.ceil(sampleIndex), samples.length - 1);
      const atPoint = sampleIndex - before;
      const sample =
        samples[before] + (samples[after] - samples[before]) * atPoint;
      resampledSamples[i] = sample;
    }
    return resampledSamples;
  };

  const encodeWavFromSamples = (samples, sampleRate) => {
    const bytesPerSample = 2;
    const blockAlign = bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataLength = samples.length * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(buffer);

    let offset = 0;
    const writeString = (string) => {
      for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
      }
      offset += string.length;
    };
    const writeUint32 = (value) => {
      view.setUint32(offset, value, true);
      offset += 4;
    };
    const writeUint16 = (value) => {
      view.setUint16(offset, value, true);
      offset += 2;
    };

    writeString('RIFF');
    writeUint32(36 + dataLength);
    writeString('WAVE');
    writeString('fmt ');
    writeUint32(16);
    writeUint16(1);
    writeUint16(1); // mono
    writeUint32(sampleRate);
    writeUint32(byteRate);
    writeUint16(blockAlign);
    writeUint16(bytesPerSample * 8);
    writeString('data');
    writeUint32(dataLength);

    for (let i = 0; i < samples.length; i++, offset += 2) {
      let sample = Math.max(-1, Math.min(1, samples[i]));
      sample = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
      view.setInt16(offset, sample, true);
    }

    return buffer;
  };

  const convertRecordingToUploadBlob = async (audioBlob) => {
    const mimeType = audioBlob.type || '';

    if (mimeType.includes('mpeg') || mimeType.includes('mp3')) {
      return { blob: audioBlob, extension: 'mp3' };
    }

    try {
      const arrayBuffer = await audioBlob.arrayBuffer();
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const audioContext = new AudioContext();
      const decoded = await audioContext.decodeAudioData(arrayBuffer);
      const targetSampleRate = 16000;
      const monoSamples = mixToMono(decoded);
      const resampledSamples = resampleToTargetRate(
        monoSamples,
        decoded.sampleRate,
        targetSampleRate
      );
      const wavBuffer = encodeWavFromSamples(resampledSamples, targetSampleRate);
      if (audioContext.close) {
        await audioContext.close();
      }
      const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
      return { blob: wavBlob, extension: 'wav' };
    } catch (error) {
      console.error('[Voice] Failed to convert recording to WAV, falling back to original blob', error);
      return { blob: audioBlob, extension: getExtensionFromMime(mimeType) };
    }
  };

  const transcribeAudioWithBackend = async (audioBlob, extension) => {
    try {
      console.log('[Voice] Sending audio to backend STT', {
        language: getLanguageLocale(language),
        audioSize: audioBlob.size,
        extension
      });
      const formData = new FormData();
      formData.append('file', audioBlob, `audio.${extension || 'wav'}`);
      formData.append('language', getLanguageLocale(language));
      const response = await fetch('https://uat-api.miraista.com/api/speech/stt', {
        method: 'POST',
        body: formData
      });
      if (!response.ok) {
        throw new Error(`STT API error: ${response.status}`);
      }
      const text = await response.text();
      console.log('[Voice] Backend STT transcript received', { text });
      return text.trim();
    } catch (err) {
      console.error('[Voice] Backend STT error:', err);
      return '';
    }
  };

  const cleanupRecording = () => {
    if (mediaRecorder) {
      mediaRecorder.ondataavailable = null;
      mediaRecorder.onerror = null;
      mediaRecorder.onstop = null;
      mediaRecorder = null;
    }
    if (audioStream) {
      audioStream.getTracks().forEach(track => track.stop());
      audioStream = null;
    }
    audioChunks = [];
  };

  const startListening = async (setIsListening) => {
    console.log('[Voice] startListening requested', { language, useBackendSTT });

    // Route to backend STT (Telugu, Vietnamese)
    if (useBackendSTT) {
      if (isRecording) {
        console.log('[Voice] startListening aborted: already recording');
        return;
      }
      
      try {
        audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        console.log('[Voice] Microphone access granted for recording (Backend STT)');
      } catch (error) {
        console.error('[Voice] Microphone access error:', error);
        alert(t(
          "Microphone access is required for voice input.",
          "वॉइस इनपुट के लिए माइक्रोफोन एक्सेस आवश्यक है।",
          "వాయిస్ ఇన్‌పుట్ కోసం మైక్రోఫోన్ యాక్సెస్ అవసరం.",
          "Cần cấp quyền truy cập micrô để nhập bằng giọng nói."
        ));
        return;
      }
      
      try {
        const mimeType = getSupportedMimeType();
        audioChunks = [];
        mediaRecorder = mimeType
          ? new MediaRecorder(audioStream, { mimeType })
          : new MediaRecorder(audioStream);

        mediaRecorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            audioChunks.push(event.data);
          }
        };

        mediaRecorder.onerror = (event) => {
          console.error('[Voice] MediaRecorder error:', event.error);
          alert(t(
            "There was an error while recording. Please try again.",
            "रिकॉर्डिंग में त्रुटि हुई। कृपया पुनः प्रयास करें।",
            "రికార్డింగ్‌లో లోపం వచ్చింది. దయచేసి మరోసారి ప్రయత్నించండి.",
            "Đã xảy ra lỗi khi ghi âm. Vui lòng thử lại."
          ));
          cleanupRecording();
          setIsListening(false);
          isRecording = false;
        };

        mediaRecorder.start();
        isRecording = true;
        recordingStartTime = Date.now();
        setIsListening(true);
        console.log('[Voice] Recording started (Backend STT)', { mimeType: mediaRecorder.mimeType });
      } catch (error) {
        console.error('[Voice] Failed to start MediaRecorder:', error);
        alert(t(
          "Unable to start recording. Please try again.",
          "रिकॉर्डिंग शुरू नहीं हो सकी। कृपया पुनः प्रयास करें।",
          "రికార్డింగ్‌ను ప్రారంభించలేకపోయాం. దయచేసి మరోసారి ప్రయత్నించండి.",
          "Không thể bắt đầu ghi âm. Vui lòng thử lại."
        ));
        cleanupRecording();
        setIsListening(false);
        isRecording = false;
      }
      return;
    }

    // Browser SpeechRecognition for Hindi and English
    if (isProcessing || isSending) {
      console.log('[Voice] startListening aborted: busy state');
      return;
    }
    
    if (!browserSupportsSpeechRecognition) {
      console.warn('[Voice] Speech recognition not supported in browser');
      alert(t(
        "Your browser does not support speech recognition.",
        "आपका ब्राउज़र स्पीच रिकग्निशन का समर्थन नहीं करता है।",
        "మీ బ్రౌజర్ స్పీచ్ గుర్తింపును మద్దతు ఇవ్వదు.",
        "Trình duyệt của bạn không hỗ trợ nhận dạng giọng nói."
      ));
      return;
    }
    
    speechBuffer = '';
    finalTranscriptBuffer = '';
    lastSpeechTime = Date.now();
    
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then(() => {
        console.log('[Voice] Microphone access granted (Browser SpeechRecognition)');
        if (recognitionTimeout) {
          clearTimeout(recognitionTimeout);
          recognitionTimeout = null;
        }
        
        try {
          SpeechRecognition.stopListening();
        } catch (error) {
          console.error('Error stopping existing recognition:', error);
        }
        
        resetTranscript();
        setIsListening(true);
        isProcessing = true;
        
        try {
          const recognitionLang = language === "hi"
            ? "hi-IN"
            : "en-IN";
          console.log('[Voice] Starting SpeechRecognition', { recognitionLang });
          SpeechRecognition.startListening({ 
            continuous: true,
            interimResults: true,
            language: recognitionLang
          });
          console.log('[Voice] SpeechRecognition started successfully');
        } catch (error) {
          console.error('Error starting SpeechRecognition:', error);
          setIsListening(false);
          isProcessing = false;
          alert(t(
            "Error starting speech recognition. Please try again.",
            "स्पीच रिकग्निशन शुरू करने में त्रुटि। कृपया पुनः प्रयास करें।",
            "స్పీచ్ గుర్తింపును ప్రారంభించడంలో లోపం. దయచేసి మరోసారి ప్రయత్నించండి.",
            "Không thể khởi động nhận dạng giọng nói. Vui lòng thử lại."
          ));
        }
      })
      .catch(error => {
        console.error('Microphone access error:', error);
        isProcessing = false;
        alert(t(
          "Microphone access is required for voice input.",
          "वॉइस इनपुट के लिए माइक्रोफोन एक्सेस आवश्यक है।",
          "వాయిస్ ఇన్‌పుట్ కోసం మైక్రోఫోన్ యాక్సెస్ అవసరం.",
          "Cần cấp quyền truy cập micrô để nhập bằng giọng nói."
        ));
      });
  };

  const stopListening = async (setIsListening, setInput, setProcessingState) => {
    console.log('[Voice] stopListening requested', { language, useBackendSTT, isRecording, isProcessing });

    // Handle backend STT (Telugu, Vietnamese)
    if (useBackendSTT) {
      if (!isRecording || !mediaRecorder) {
        console.log('[Voice] stopListening aborted: no active recording');
        setProcessingState?.(false);
        return;
      }
      
      setIsListening(false);
      isRecording = false;
      setProcessingState?.(true);

      return new Promise((resolve) => {
        mediaRecorder.onstop = async () => {
          try {
            const recordingDuration = Date.now() - recordingStartTime;
            console.log('[Voice] Recording stopped (Backend STT)', {
              chunks: audioChunks.length,
              duration: recordingDuration
            });

            if (!audioChunks.length) {
              console.warn('[Voice] No audio captured during recording');
              cleanupRecording();
              setProcessingState?.(false);
              resolve();
              return;
            }

            const rawBlob = new Blob(audioChunks, {
              type: mediaRecorder.mimeType || 'audio/webm'
            });
            const { blob: uploadBlob, extension } = await convertRecordingToUploadBlob(rawBlob);
            cleanupRecording();

            if (!uploadBlob || !uploadBlob.size) {
              console.warn('[Voice] Processed audio blob is empty');
              setProcessingState?.(false);
              resolve();
              return;
            }
      
            const transcript = await transcribeAudioWithBackend(uploadBlob, extension);

            if (transcript) {
              setInput(transcript);
            } else {
              alert(t(
                "Sorry, I couldn't understand that. Please try again.",
                "क्षमा करें, मैं उसे समझ नहीं सका। कृपया पुनः प्रयास करें।",
                "క్షమించండి, నేను వినలేకపోయాను. దయచేసి మరోసారి ప్రయత్నించండి.",
                "Xin lỗi, tôi chưa nghe rõ. Bạn vui lòng nói lại nhé."
              ));
            }
          } catch (error) {
            console.error('[Voice] Error processing recorded audio:', error);
            alert(t(
              "There was an error processing your recording. Please try again.",
              "आपकी रिकॉर्डिंग को संसाधित करने में त्रुटि हुई। कृपया पुनः प्रयास करें।",
              "మీ రికార్డింగ్‌ను ప్రాసెస్ చేయడంలో లోపం వచ్చింది. దయచేసి మరోసారి ప్రయత్నించండి.",
              "Đã xảy ra lỗi khi xử lý bản ghi âm của bạn. Vui lòng thử lại."
            ));
            cleanupRecording();
          } finally {
            setProcessingState?.(false);
            resolve();
          }
        };

        try {
          mediaRecorder.stop();
        } catch (error) {
          console.error('[Voice] Error stopping MediaRecorder:', error);
          cleanupRecording();
          setProcessingState?.(false);
          resolve();
        }
      });
    }

    // Handle browser SpeechRecognition for Hindi and English
    if (!isProcessing || isSending) {
      console.log('[Voice] stopListening aborted: not processing or sending');
      return;
    }
    
    setIsListening(false);
    isProcessing = false;
    setProcessingState?.(false);
    
    try {
      SpeechRecognition.stopListening();
    } catch (error) {
      console.error('Error stopping SpeechRecognition:', error);
    }
    
    // Check if the speech duration is long enough
    const speechDuration = Date.now() - lastSpeechTime;
    console.log('[Voice] Speech duration (Browser SpeechRecognition)', { speechDuration });
    if (speechDuration < MIN_SPEECH_DURATION) {
      console.log('[Voice] Speech duration below threshold, ignoring transcript');
      return;
    }
    
    // Use the final transcript buffer
    const finalTranscript = finalTranscriptBuffer || transcript;
    console.log('[Voice] Final transcript obtained (Browser SpeechRecognition)', { finalTranscript });
    
    if (finalTranscript && finalTranscript.trim()) {
      // Set the input instead of directly sending
      setInput(finalTranscript.trim());
      finalTranscriptBuffer = ''; // Clear the buffer after setting input
    }
  };

  // Update the final transcript buffer when we get a complete phrase (for browser SpeechRecognition)
  if (!useBackendSTT && transcript && !listening) {
    console.log('[Voice] Updating final transcript buffer', { transcript });
    finalTranscriptBuffer = transcript;
  }

  return {
    transcript: useBackendSTT ? '' : transcript,
    listening: useBackendSTT ? isRecording : listening,
    resetTranscript: useBackendSTT ? () => {} : resetTranscript,
    browserSupportsSpeechRecognition: useBackendSTT ? true : browserSupportsSpeechRecognition,
    speak,
    startListening,
    stopListening
  };
}; 