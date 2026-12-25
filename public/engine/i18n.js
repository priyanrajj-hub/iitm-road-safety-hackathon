// Multilingual prompt templates for CrashBeacon (English, Hindi, Tamil).
// Used by both browser Web Speech API and alert previews.

export const LANGUAGES = {
  en: {
    code: 'en-IN',
    label: 'English',
    breakerWarning: (distM, recKmh, unmarked) =>
      `${unmarked ? 'Unmarked speed breaker' : 'Speed breaker'} in ${Math.round(distM / 10) * 10} meters. Slow to ${recKmh}.`,
    crashDetected: () => 'Severe crash detected. Tap I am OK within 10 seconds to cancel emergency alert.',
    sosSent: (flags) =>
      `Emergency SOS sent${flags.length ? ` with flags: ${flags.join(', ')}` : ''}. Stay calm, help is being notified.`,
    cancelled: () => 'Alert cancelled. Monitoring resumed.',
    ui: {
      imOk: 'I AM OK — CANCEL SOS',
      fireBtn: 'FIRE / SMOKE',
      trappedBtn: 'TRAPPED INSIDE',
      medicalBtn: 'SEVERE BLEEDING',
      multiBtn: '2+ OCCUPANTS',
    },
  },
  hi: {
    code: 'hi-IN',
    label: 'हिन्दी (Hindi)',
    breakerWarning: (distM, recKmh, unmarked) =>
      `आगे ${Math.round(distM / 10) * 10} मीटर पर ${unmarked ? 'बिना निशान वाला स्पीड ब्रेकर' : 'स्पीड ब्रेकर'} है। गति ${recKmh} करें।`,
    crashDetected: () => 'गंभीर दुर्घटना की आशंका। अलर्ट रद्द करने के लिए 10 सेकंड में बटन दबाएं।',
    sosSent: (flags) =>
      `आपातकालीन संदेश भेज दिया गया है${flags.length ? ` (${flags.join(', ')})` : ''}।`,
    cancelled: () => 'अलर्ट रद्द किया गया।',
    ui: {
      imOk: 'मैं ठीक हूँ — रद्द करें',
      fireBtn: 'आग / धुआं',
      trappedBtn: 'अंदर फंसे हैं',
      medicalBtn: 'गंभीर चोट',
      multiBtn: '2+ यात्री',
    },
  },
  ta: {
    code: 'ta-IN',
    label: 'தமிழ் (Tamil)',
    breakerWarning: (distM, recKmh, unmarked) =>
      `முன்னால் ${Math.round(distM / 10) * 10} மீட்டரில் ${unmarked ? 'குறிப்பில்லாத வேகத்தடை' : 'வேகத்தடை'} உள்ளது. வேகத்தை ${recKmh} ஆக குறைக்கவும்.`,
    crashDetected: () => 'கடுமையான விபத்து கண்டறியப்பட்டது. ரத்து செய்ய 10 வினாடிகளில் அழுத்தவும்.',
    sosSent: (flags) =>
      `அவசர எச்சரிக்கை அனுப்பப்பட்டது${flags.length ? ` (${flags.join(', ')})` : ''}.`,
    cancelled: () => 'எச்சரிக்கை ரத்து செய்யப்பட்டது.',
    ui: {
      imOk: 'நான் நலமாக உள்ளேன் — ரத்து',
      fireBtn: 'தீ / புகை',
      trappedBtn: 'உள்ளே சிக்கியுள்ளனர்',
      medicalBtn: 'கடுமையான காயம்',
      multiBtn: '2+ பயணிகள்',
    },
  },
};

export function getLanguagePack(langKey = 'en') {
  return LANGUAGES[langKey] || LANGUAGES.en;
}
