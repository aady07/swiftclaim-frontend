import React from 'react';
import { SUPPORTED_LANGUAGES } from '../../utils/languageUtils';

const GlobeIcon = () => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    <path d="M2 12h20" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </svg>
);

const ArrowIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14" />
    <path d="M13 6l6 6-6 6" />
  </svg>
);

const MicIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="22" />
  </svg>
);

const LanguagePicker = ({ selectedLanguage, onSelectLanguage }) => {
  const languages = Object.entries(SUPPORTED_LANGUAGES).map(([code, config]) => ({
    code,
    nativeName: config.nativeName || config.label,
    englishName: config.englishName || config.label,
    badge: config.badge || code.toUpperCase(),
    greeting: config.greeting || '',
  }));

  return (
    <div className="language-picker">
      <div className="language-picker-header">
        <div className="language-picker-icon">
          <GlobeIcon />
        </div>
        <h4 className="language-picker-title">Choose your language</h4>
        <p className="language-picker-subtitle">
          भाषा चुनें · భాషను ఎంచుకోండి · Chọn ngôn ngữ
        </p>
      </div>

      <div className="language-grid" role="radiogroup" aria-label="Choose your language">
        {languages.map((lang, index) => (
          <button
            key={lang.code}
            type="button"
            role="radio"
            aria-checked={selectedLanguage === lang.code}
            lang={lang.code}
            className="language-card"
            style={{ animationDelay: `${index * 60}ms` }}
            onClick={() => onSelectLanguage(lang.code)}
          >
            <span className="language-card-badge">{lang.badge}</span>
            <span className="language-card-text">
              <span className="language-card-native">{lang.nativeName}</span>
              <span className="language-card-meta">
                {lang.englishName !== lang.nativeName ? lang.englishName : lang.greeting}
              </span>
            </span>
            <span className="language-card-arrow">
              <ArrowIcon />
            </span>
          </button>
        ))}
      </div>

      <p className="language-picker-hint">
        <MicIcon /> Chat by text or voice in any language
      </p>
    </div>
  );
};

export default LanguagePicker;
